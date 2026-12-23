import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import json

from fastapi import WebSocket
from pycrdt import Doc
from sqlalchemy.orm import Session

from app.deps import verify_case_access
from app.models import CollabState, User


@dataclass
class ActivePeer:
    websocket: WebSocket
    user_id: str
    user_name: str
    case_id: str
    doc_id: str
    branch_id: str


class CollabRoomManager:
    """Manages per-(doc_id, branch_id) Yjs/pycrdt rooms with DB persistence & instant revocation."""

    def __init__(self) -> None:
        self.rooms: dict[tuple[str, str], list[ActivePeer]] = {}

    def _load_or_init_doc(self, db: Session, branch_id: str) -> tuple[Doc, list[str]]:
        ydoc = Doc()
        state = db.get(CollabState, branch_id)
        if state and state.yjs_state:
            ydoc.apply_update(state.yjs_state)
            mutations = json.loads(state.applied_mutations_json or "[]")
            return ydoc, mutations
        return ydoc, []

    def _save_doc_state(
        self, db: Session, branch_id: str, ydoc: Doc, mutations: list[str]
    ) -> None:
        raw = ydoc.get_update()
        trimmed = mutations[-500:]
        state = db.get(CollabState, branch_id)
        if state:
            state.yjs_state = raw
            state.applied_mutations_json = json.dumps(trimmed)
        else:
            db.add(
                CollabState(
                    branch_id=branch_id,
                    yjs_state=raw,
                    applied_mutations_json=json.dumps(trimmed),
                )
            )
        db.commit()

    def get_online_peers(self, doc_id: str, branch_id: str) -> list[dict[str, str]]:
        peers = self.rooms.get((doc_id, branch_id), [])
        seen: dict[str, str] = {}
        for p in peers:
            seen[p.user_id] = p.user_name
        return [{"user_id": uid, "name": name} for uid, name in seen.items()]

    async def connect(
        self,
        websocket: WebSocket,
        db: Session,
        user: User,
        case_id: str,
        doc_id: str,
        branch_id: str,
    ) -> ActivePeer:
        await websocket.accept()
        peer = ActivePeer(
            websocket=websocket,
            user_id=user.id,
            user_name=user.name,
            case_id=case_id,
            doc_id=doc_id,
            branch_id=branch_id,
        )
        key = (doc_id, branch_id)
        self.rooms.setdefault(key, []).append(peer)

        ydoc, _ = self._load_or_init_doc(db, branch_id)
        full_update = ydoc.get_update()
        await websocket.send_json(
            {
                "type": "sync_init",
                "update": base64.b64encode(full_update).decode("ascii") if full_update else "",
                "peers": self.get_online_peers(doc_id, branch_id),
            }
        )
        await self.broadcast_presence(doc_id, branch_id)
        return peer

    async def disconnect(self, peer: ActivePeer) -> None:
        key = (peer.doc_id, peer.branch_id)
        if key in self.rooms:
            self.rooms[key] = [p for p in self.rooms[key] if p.websocket != peer.websocket]
            if not self.rooms[key]:
                del self.rooms[key]
        await self.broadcast_presence(peer.doc_id, peer.branch_id)

    async def broadcast_presence(self, doc_id: str, branch_id: str) -> None:
        key = (doc_id, branch_id)
        peers = list(self.rooms.get(key, []))
        online = self.get_online_peers(doc_id, branch_id)
        for p in peers:
            try:
                await p.websocket.send_json({"type": "presence", "peers": online})
            except Exception:
                pass

    async def handle_update(
        self,
        peer: ActivePeer,
        db: Session,
        update_b64: str,
        client_mutation_id: str | None,
        sent_at_ms: int | None = None,
    ) -> bool:
        """Apply a Yjs update after re-checking DB permissions and idempotency.

        Returns False if the user's access was revoked (caller should close socket).
        """
        user = db.get(User, peer.user_id)
        if not user or not user.is_active:
            await peer.websocket.send_json(
                {
                    "type": "access_revoked",
                    "detail": "Access removed — your unsent offline edits were not saved.",
                }
            )
            return False

        try:
            verify_case_access(db, user, peer.case_id, "edit")
        except Exception:
            await peer.websocket.send_json(
                {
                    "type": "access_revoked",
                    "detail": "Access removed — your unsent offline edits were not saved.",
                }
            )
            return False

        ydoc, mutations = self._load_or_init_doc(db, peer.branch_id)
        if client_mutation_id and client_mutation_id in mutations:
            await peer.websocket.send_json(
                {
                    "type": "ack",
                    "client_mutation_id": client_mutation_id,
                    "deduplicated": True,
                    "saved_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            return True

        update_bytes = base64.b64decode(update_b64)
        ydoc.apply_update(update_bytes)
        if client_mutation_id:
            mutations.append(client_mutation_id)
        self._save_doc_state(db, peer.branch_id, ydoc, mutations)

        await peer.websocket.send_json(
            {
                "type": "ack",
                "client_mutation_id": client_mutation_id,
                "deduplicated": False,
                "saved_at": datetime.now(timezone.utc).isoformat(),
            }
        )

        # Broadcast to other peers on the same document & branch
        key = (peer.doc_id, peer.branch_id)
        for other in list(self.rooms.get(key, [])):
            if other.websocket != peer.websocket:
                try:
                    await other.websocket.send_json(
                        {
                            "type": "yjs_update",
                            "update": update_b64,
                            "sender_id": peer.user_id,
                            "sender_name": peer.user_name,
                            "sent_at_ms": sent_at_ms,
                        }
                    )
                except Exception:
                    pass
        return True

    async def broadcast_awareness(
        self,
        peer: ActivePeer,
        payload: dict,
    ) -> None:
        """Relay live cursor position & typing state in-memory (no DB write for <5ms latency)."""
        key = (peer.doc_id, peer.branch_id)
        for other in list(self.rooms.get(key, [])):
            if other.websocket != peer.websocket:
                try:
                    await other.websocket.send_json(
                        {
                            "type": "awareness",
                            "user_id": peer.user_id,
                            "user_name": peer.user_name,
                            "from": payload.get("from"),
                            "to": payload.get("to"),
                            "is_typing": bool(payload.get("is_typing", False)),
                            "sent_at_ms": payload.get("sent_at_ms"),
                        }
                    )
                except Exception:
                    pass

    async def revoke_user_case_connections(self, case_id: str, user_id: str) -> None:
        """Immediately disconnect open WebSockets when a member is removed or downgraded."""
        for key, peers in list(self.rooms.items()):
            for peer in list(peers):
                if peer.case_id == case_id and peer.user_id == user_id:
                    try:
                        await peer.websocket.send_json(
                            {
                                "type": "access_revoked",
                                "detail": "Access removed — your unsent edits were not saved.",
                            }
                        )
                        await peer.websocket.close(code=1008)
                    except Exception:
                        pass
                    await self.disconnect(peer)


collab_manager = CollabRoomManager()

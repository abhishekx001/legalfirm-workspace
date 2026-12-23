from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
import jwt

from app.database import SessionLocal
from app.deps import verify_case_access
from app.models import Branch, Document, User
from app.services.collab_manager import collab_manager
from app.services.security import decode_access_token

router = APIRouter(tags=["collab"])


@router.websocket("/ws/collab/{doc_id}/{branch_id}")
async def collab_websocket(
    websocket: WebSocket,
    doc_id: str,
    branch_id: str,
    token: str = Query(...),
):
    db = SessionLocal()
    peer = None
    try:
        try:
            payload = decode_access_token(token)
            user_id = payload.get("sub")
        except jwt.PyJWTError:
            await websocket.close(code=1008)
            return

        user = db.get(User, user_id) if user_id else None
        doc = db.get(Document, doc_id)
        branch = db.get(Branch, branch_id)
        if not user or not user.is_active or not doc or not branch or branch.document_id != doc_id:
            await websocket.close(code=1008)
            return

        try:
            verify_case_access(db, user, doc.case_id, "read")
        except Exception:
            await websocket.accept()
            await websocket.send_json(
                {
                    "type": "access_revoked",
                    "detail": "Access removed — your unsent offline edits were not saved.",
                }
            )
            await websocket.close(code=1008)
            return

        peer = await collab_manager.connect(websocket, db, user, doc.case_id, doc_id, branch_id)

        while True:
            msg = await websocket.receive_json()
            mtype = msg.get("type")
            if mtype == "ping":
                await websocket.send_json({"type": "pong"})
            elif mtype == "awareness":
                await collab_manager.broadcast_awareness(peer, msg)
            elif mtype == "yjs_update":
                # Refresh DB session state so recent revocations are immediately visible
                db.expire_all()
                ok = await collab_manager.handle_update(
                    peer,
                    db,
                    msg.get("update", ""),
                    msg.get("client_mutation_id"),
                    msg.get("sent_at_ms"),
                )
                if not ok:
                    await websocket.close(code=1008)
                    break
    except WebSocketDisconnect:
        pass
    finally:
        if peer is not None:
            await collab_manager.disconnect(peer)
        db.close()

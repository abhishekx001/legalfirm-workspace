"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000";

export interface PeerInfo {
  user_id: string;
  name: string;
}

export interface RemoteCursor {
  user_id: string;
  user_name: string;
  from: number;
  to: number;
  is_typing: boolean;
  color: string;
  updatedAt: number;
}

export type SyncStatus = "saved" | "saving" | "offline" | "revoked";

const CURSOR_COLORS = ["#e11d48", "#059669", "#d97706", "#7c3aed", "#334155"];

function pickColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function useYjsCollab(
  docId: string,
  branchId: string | null,
  token: string | null,
  versionId?: string | null
) {
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [remoteCursors, setRemoteCursors] = useState<Record<string, RemoteCursor>>({});
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const [isOfflineSimulated, setIsOfflineSimulated] = useState(false);
  const [revokedDetail, setRevokedDetail] = useState<string | null>(null);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [readyForSeed, setReadyForSeed] = useState(false);
  const [offlineChanges, setOfflineChanges] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const idbRef = useRef<IndexeddbPersistence | null>(null);
  const syncedRef = useRef(false);
  const offlineRef = useRef(false);
  offlineRef.current = isOfflineSimulated;
  const lastAwarenessSentRef = useRef<number>(0);
  const cursorListenerRef = useRef<((cursors: Record<string, RemoteCursor>) => void) | null>(null);
  const remoteCursorsRef = useRef<Record<string, RemoteCursor>>({});

  const connectWs = useCallback(
    (doc: Y.Doc) => {
      if (!token || !branchId || offlineRef.current || revokedDetail) return;

      const ws = new WebSocket(
        `${WS_URL}/ws/collab/${docId}/${branchId}?token=${encodeURIComponent(token)}`
      );
      wsRef.current = ws;

      ws.onmessage = async (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "sync_init") {
          if (msg.update) {
            await idbRef.current?.whenSynced;
            Y.applyUpdate(doc, fromBase64(msg.update), "remote");
          } else {
            // Server CollabState is empty (new branch, post-merge, or post-restore):
            // wait for IndexedDB to finish loading, then clear it so editor seeds the latest DB version.
            if (idbRef.current) {
              await idbRef.current.whenSynced;
              await idbRef.current.clearData();
            }
            const frag = doc.getXmlFragment("default");
            if (frag.length > 0) {
              doc.transact(() => {
                frag.delete(0, frag.length);
              }, "remote");
            }
          }
          setPeers(msg.peers || []);
          setSyncStatus("saved");
          setOfflineChanges(0);
          syncedRef.current = true;
          setReadyForSeed(true);

          if (msg.update) {
            const fullState = Y.encodeStateAsUpdate(doc);
            if (fullState.byteLength > 2) {
              ws.send(
                JSON.stringify({
                  type: "yjs_update",
                  update: toBase64(fullState),
                  client_mutation_id: crypto.randomUUID(),
                  sent_at_ms: Date.now(),
                })
              );
            }
          }
        } else if (msg.type === "presence") {
          const onlinePeers: PeerInfo[] = msg.peers || [];
          setPeers(onlinePeers);
          const onlineIds = new Set(onlinePeers.map((p) => p.user_id));
          setRemoteCursors((prev) => {
            const next: Record<string, RemoteCursor> = {};
            for (const [uid, cur] of Object.entries(prev)) {
              if (onlineIds.has(uid)) next[uid] = cur;
            }
            return next;
          });
        } else if (msg.type === "awareness") {
          if (typeof msg.from === "number") {
            const updated: RemoteCursor = {
              user_id: msg.user_id,
              user_name: msg.user_name,
              from: msg.from,
              to: typeof msg.to === "number" ? msg.to : msg.from,
              is_typing: Boolean(msg.is_typing),
              color: pickColor(msg.user_id),
              updatedAt: Date.now(),
            };
            remoteCursorsRef.current = { ...remoteCursorsRef.current, [msg.user_id]: updated };
            cursorListenerRef.current?.(remoteCursorsRef.current);
            setRemoteCursors(remoteCursorsRef.current);
          }
        } else if (msg.type === "yjs_update") {
          if (msg.sent_at_ms) {
            setLastLatencyMs(Math.max(1, Date.now() - Number(msg.sent_at_ms)));
          }
          if (msg.update) {
            Y.applyUpdate(doc, fromBase64(msg.update), "remote");
          }
        } else if (msg.type === "ack") {
          setSyncStatus("saved");
        } else if (msg.type === "access_revoked") {
          setRevokedDetail(msg.detail || "Access removed — your unsent edits were not saved.");
          setSyncStatus("revoked");
          ws.close();
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        setSyncStatus((prev) => (prev === "revoked" ? "revoked" : "offline"));
      };
    },
    [docId, branchId, token, revokedDetail]
  );

  useEffect(() => {
    if (!branchId || !token) return;
    const doc = new Y.Doc();
    setYdoc(doc);
    syncedRef.current = false;
    setReadyForSeed(false);

    const idb = new IndexeddbPersistence(`vaidh-${docId}-${branchId}-${versionId || "v"}`, doc);
    idbRef.current = idb;

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote" || !syncedRef.current) return;
      const ws = wsRef.current;
      if (offlineRef.current || !ws || ws.readyState !== WebSocket.OPEN) {
        setOfflineChanges((c) => c + 1);
        setSyncStatus((prev) => (prev === "revoked" ? "revoked" : "offline"));
        return;
      }
      setSyncStatus("saving");
      ws.send(
        JSON.stringify({
          type: "yjs_update",
          update: toBase64(update),
          client_mutation_id: crypto.randomUUID(),
          sent_at_ms: Date.now(),
        })
      );
    };

    doc.on("update", onUpdate);
    connectWs(doc);

    return () => {
      doc.off("update", onUpdate);
      wsRef.current?.close();
      wsRef.current = null;
      idbRef.current = null;
      idb.destroy();
      doc.destroy();
    };
  }, [docId, branchId, token, versionId, connectWs]);

  const sendAwareness = useCallback((from: number, to: number, isTyping: boolean) => {
    const ws = wsRef.current;
    if (offlineRef.current || !ws || ws.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (!isTyping && now - lastAwarenessSentRef.current < 16) return;
    lastAwarenessSentRef.current = now;
    ws.send(
      JSON.stringify({
        type: "awareness",
        from,
        to,
        is_typing: isTyping,
        sent_at_ms: now,
      })
    );
  }, []);

  const registerCursorListener = useCallback(
    (fn: ((cursors: Record<string, RemoteCursor>) => void) | null) => {
      cursorListenerRef.current = fn;
    },
    []
  );

  function toggleOffline() {
    if (!ydoc) return;
    if (!isOfflineSimulated) {
      setIsOfflineSimulated(true);
      offlineRef.current = true;
      wsRef.current?.close();
      setSyncStatus("offline");
    } else {
      setIsOfflineSimulated(false);
      offlineRef.current = false;
      connectWs(ydoc);
    }
  }

  return {
    ydoc,
    peers,
    remoteCursors,
    sendAwareness,
    registerCursorListener,
    syncStatus,
    offlineChanges,
    isOfflineSimulated,
    toggleOffline,
    revokedDetail,
    lastLatencyMs,
    readyForSeed,
  };
}

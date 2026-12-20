"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000";

export interface PeerInfo {
  user_id: string;
  name: string;
}

export type SyncStatus = "saved" | "saving" | "offline" | "revoked";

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
  token: string | null
) {
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("offline");
  const [isOfflineSimulated, setIsOfflineSimulated] = useState(false);
  const [revokedDetail, setRevokedDetail] = useState<string | null>(null);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [readyForSeed, setReadyForSeed] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const offlineRef = useRef(false);
  offlineRef.current = isOfflineSimulated;

  const connectWs = useCallback(
    (doc: Y.Doc) => {
      if (!token || !branchId || offlineRef.current || revokedDetail) return;

      const ws = new WebSocket(
        `${WS_URL}/ws/collab/${docId}/${branchId}?token=${encodeURIComponent(token)}`
      );
      wsRef.current = ws;

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === "sync_init") {
          if (msg.update) {
            Y.applyUpdate(doc, fromBase64(msg.update), "remote");
          }
          setPeers(msg.peers || []);
          setSyncStatus("saved");
          setReadyForSeed(true);

          // Flush any offline edits accumulated while disconnected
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
        } else if (msg.type === "presence") {
          setPeers(msg.peers || []);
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
    setReadyForSeed(false);

    const idb = new IndexeddbPersistence(`vaidh-${docId}-${branchId}`, doc);

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      const ws = wsRef.current;
      if (offlineRef.current || !ws || ws.readyState !== WebSocket.OPEN) {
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
      idb.destroy();
      doc.destroy();
    };
  }, [docId, branchId, token, connectWs]);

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
    syncStatus,
    isOfflineSimulated,
    toggleOffline,
    revokedDetail,
    lastLatencyMs,
    readyForSeed,
  };
}

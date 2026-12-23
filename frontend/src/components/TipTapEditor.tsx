"use client";

import React, { useEffect, useRef } from "react";
import { Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { PeerInfo, RemoteCursor, SyncStatus } from "../lib/useYjsCollab";
import { Badge, Button } from "./ui";

const ParaIdExtension = Extension.create({
  name: "paraId",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "listItem"],
        attributes: {
          paraId: {
            default: null,
            parseHTML: (element) => element.getAttribute("data-para-id"),
            renderHTML: (attributes) => {
              if (!attributes.paraId) return {};
              return { "data-para-id": attributes.paraId };
            },
          },
        },
      },
    ];
  },
});

const remoteCursorPluginKey = new PluginKey("remoteCursors");

const RemoteCursorExtension = Extension.create({
  name: "remoteCursors",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: remoteCursorPluginKey,
        state: {
          init: () => ({} as Record<string, RemoteCursor>),
          apply(tr, prev) {
            const meta = tr.getMeta(remoteCursorPluginKey);
            return meta !== undefined ? meta : prev;
          },
        },
        props: {
          decorations(state) {
            const cursors: Record<string, RemoteCursor> =
              remoteCursorPluginKey.getState(state) || {};
            const decos: Decoration[] = [];
            const maxPos = state.doc.content.size;

            for (const cur of Object.values(cursors)) {
              const pos = Math.max(1, Math.min(cur.from, maxPos));
              const endPos = Math.max(pos, Math.min(cur.to, maxPos));

              if (endPos > pos) {
                decos.push(
                  Decoration.inline(pos, endPos, {
                    style: `background-color: ${cur.color}22; border-bottom: 2px solid ${cur.color};`,
                  })
                );
              }

              decos.push(
                Decoration.widget(
                  pos,
                  () => {
                    const wrap = document.createElement("span");
                    wrap.className = "relative inline-block w-0 align-baseline select-none";
                    wrap.contentEditable = "false";

                    const caret = document.createElement("span");
                    caret.style.cssText = `position:absolute;left:-1px;top:-1.05em;height:1.25em;width:2px;background:${cur.color};pointer-events:none;`;

                    const flag = document.createElement("span");
                    flag.textContent = cur.is_typing
                      ? `${cur.user_name} (typing...)`
                      : cur.user_name;
                    flag.style.cssText = `position:absolute;left:-1px;top:-2.35em;background:${cur.color};color:#fff;font-size:10px;line-height:1.2;padding:1px 6px;border-radius:4px;white-space:nowrap;font-family:var(--font-ui);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,0.2);pointer-events:none;z-index:20;`;

                    wrap.appendChild(caret);
                    wrap.appendChild(flag);
                    return wrap;
                  },
                  { side: 1 }
                )
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

interface TipTapEditorProps {
  ydoc: Y.Doc | null;
  readyForSeed: boolean;
  contentJson: Record<string, unknown>;
  editable: boolean;
  peers: PeerInfo[];
  remoteCursors: Record<string, RemoteCursor>;
  onRegisterCursorListener?: (fn: ((cursors: Record<string, RemoteCursor>) => void) | null) => void;
  onSendAwareness: (from: number, to: number, isTyping: boolean) => void;
  syncStatus: SyncStatus;
  isOfflineSimulated: boolean;
  onToggleOffline: () => void;
  revokedDetail: string | null;
  lastLatencyMs: number | null;
  onSaveVersion: (json: Record<string, unknown>, note: string) => Promise<void>;
  onSelectParagraph: (paraId: string | null, text: string) => void;
}

export default function TipTapEditor({
  ydoc,
  readyForSeed,
  contentJson,
  editable,
  peers,
  remoteCursors,
  onRegisterCursorListener,
  onSendAwareness,
  syncStatus,
  isOfflineSimulated,
  onToggleOffline,
  revokedDetail,
  lastLatencyMs,
  onSaveVersion,
  onSelectParagraph,
}: TipTapEditorProps) {
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: editable && !revokedDetail,
      extensions: ydoc
        ? [
            StarterKit.configure({ history: false }),
            ParaIdExtension,
            RemoteCursorExtension,
            Collaboration.configure({ document: ydoc }),
          ]
        : [StarterKit, ParaIdExtension],
      content: ydoc ? undefined : contentJson,
      onUpdate: ({ editor: ed }) => {
        const { from, to } = ed.state.selection;
        onSendAwareness(from, to, true);
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          const sel = ed.state.selection;
          onSendAwareness(sel.from, sel.to, false);
        }, 900);
      },
      onSelectionUpdate: ({ editor: ed }) => {
        const { $from, from, to } = ed.state.selection;
        onSendAwareness(from, to, false);
        let paraId: string | null = null;
        let text = "";
        for (let d = $from.depth; d >= 1; d--) {
          const node = $from.node(d);
          if (node.attrs?.paraId) {
            paraId = node.attrs.paraId;
            text = node.textContent;
            break;
          }
        }
        onSelectParagraph(paraId, text);
      },
    },
    [ydoc]
  );

  useEffect(() => {
    if (editor) {
      editor.setEditable(editable && !revokedDetail);
    }
  }, [editor, editable, revokedDetail]);

  useEffect(() => {
    if (!editor || !ydoc || !readyForSeed || !contentJson) return;
    const frag = ydoc.getXmlFragment("default");
    if (frag.length === 0) {
      editor.commands.setContent(contentJson, false);
    }
  }, [editor, ydoc, readyForSeed, contentJson]);

  // Push remote cursors into ProseMirror Decoration plugin immediately (bypassing React render delay)
  useEffect(() => {
    if (!editor) return;
    if (onRegisterCursorListener) {
      onRegisterCursorListener((cursors) => {
        if (!editor.isDestroyed) {
          editor.view.dispatch(editor.state.tr.setMeta(remoteCursorPluginKey, cursors));
        }
      });
      return () => onRegisterCursorListener(null);
    }
  }, [editor, onRegisterCursorListener]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const tr = editor.state.tr.setMeta(remoteCursorPluginKey, remoteCursors);
    editor.view.dispatch(tr);
  }, [editor, remoteCursors]);

  function moveCurrentParagraph(direction: -1 | 1) {
    if (!editor) return;
    const { state, view } = editor;
    const { $from } = state.selection;
    if ($from.depth < 1) return;
    const index = $from.index(0);
    const parent = state.doc;
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= parent.childCount) return;

    const nodes = [];
    for (let i = 0; i < parent.childCount; i++) {
      nodes.push(parent.child(i));
    }
    const [moved] = nodes.splice(index, 1);
    nodes.splice(targetIndex, 0, moved);

    const tr = state.tr.replaceWith(0, parent.content.size, nodes);
    view.dispatch(tr);
    editor.commands.focus();
  }

  if (!editor) {
    return (
      <div className="p-6 bg-white rounded-lg border border-slate-200 space-y-3">
        <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
        <div className="h-3 w-full bg-slate-100 rounded animate-pulse" />
        <div className="h-3 w-5/6 bg-slate-100 rounded animate-pulse" />
      </div>
    );
  }

  const typingNames = Object.values(remoteCursors)
    .filter((c) => c.is_typing)
    .map((c) => c.user_name);

  const statusMeta: Record<SyncStatus, { label: string; tone: "green" | "blue" | "amber" | "red" }> = {
    saved: { label: "Saved", tone: "green" },
    saving: { label: "Saving...", tone: "blue" },
    offline: { label: "Offline (local buffer)", tone: "amber" },
    revoked: { label: "Access Removed", tone: "red" },
  };

  const toolBtn = (active: boolean) =>
    `px-2.5 py-1 text-xs font-medium rounded-md border focus:outline-none focus:ring-2 focus:ring-slate-400/25 transition ${
      active
        ? "bg-[#1c1c1d] text-white border-[#1c1c1d]"
        : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
    }`;

  return (
    <div className="flex flex-col h-full bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
      {/* Presence & Sync Bar */}
      <div className="px-4 py-2 border-b border-slate-200 bg-slate-100/80 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-500 font-medium">Online:</span>
          {peers.map((p) => (
            <span
              key={p.user_id}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 font-medium"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {p.name}
            </span>
          ))}
          {peers.length === 0 && <span className="text-slate-400">Disconnected</span>}
          {typingNames.length > 0 && (
            <span className="text-[11px] italic text-slate-600 ml-1">
              • {typingNames.join(", ")} typing...
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {lastLatencyMs !== null && (
            <span className="text-[11px] text-slate-500 tabular-nums">
              Sync: {lastLatencyMs} ms
            </span>
          )}
          <Badge tone={statusMeta[syncStatus].tone}>{statusMeta[syncStatus].label}</Badge>
          <button
            type="button"
            onClick={onToggleOffline}
            className={`px-2.5 py-1 text-xs rounded-lg border font-medium focus:outline-none focus:ring-2 focus:ring-slate-400/25 transition ${
              isOfflineSimulated
                ? "bg-amber-600 text-white border-amber-600 hover:bg-amber-700"
                : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
            }`}
          >
            {isOfflineSimulated ? "Go Online" : "Go Offline"}
          </button>
        </div>
      </div>

      {/* Formatting Toolbar */}
      <div className="px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            className={toolBtn(editor.isActive("heading", { level: 1 }))}
          >
            H1
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            className={toolBtn(editor.isActive("heading", { level: 2 }))}
          >
            H2
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={toolBtn(editor.isActive("bold"))}
          >
            B
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={toolBtn(editor.isActive("italic"))}
          >
            I
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            className={toolBtn(editor.isActive("bulletList"))}
          >
            • List
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            className={toolBtn(editor.isActive("orderedList"))}
          >
            1. List
          </button>
          <span className="mx-1 text-slate-300">|</span>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => moveCurrentParagraph(-1)}
            className={toolBtn(false)}
          >
            Move ↑
          </button>
          <button
            type="button"
            disabled={!editable || !!revokedDetail}
            onClick={() => moveCurrentParagraph(1)}
            className={toolBtn(false)}
          >
            Move ↓
          </button>
        </div>

        {editable && !revokedDetail && (
          <Button
            type="button"
            variant="primary"
            onClick={() => onSaveVersion(editor.getJSON(), "Saved snapshot")}
          >
            Save Version
          </Button>
        )}
      </div>

      {revokedDetail && (
        <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 text-xs font-medium text-red-800">
          {revokedDetail}
        </div>
      )}

      {!editable && !revokedDetail && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-800">
          Read-only view: Your role (e.g., Invited Reviewer) can comment and review, but cannot edit document text.
        </div>
      )}

      {/* Document Body */}
      <div className="flex-1 overflow-y-auto p-8 bg-white doc-serif">
        <EditorContent
          editor={editor}
          className="min-h-[450px] max-w-3xl mx-auto text-[15px] leading-relaxed text-slate-900 focus:outline-none [&_.ProseMirror]:outline-none [&_.ProseMirror_h1]:text-xl [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:mb-3 [&_.ProseMirror_h2]:text-lg [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:mt-5 [&_.ProseMirror_h2]:mb-2 [&_.ProseMirror_p]:mb-3 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6"
        />
      </div>
    </div>
  );
}

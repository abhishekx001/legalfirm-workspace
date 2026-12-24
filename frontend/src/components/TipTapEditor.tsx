"use client";

import React, { useEffect, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Save,
  WifiOff,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import * as Y from "yjs";
import { PeerInfo, RemoteCursor, SyncStatus } from "../lib/useYjsCollab";
import { Button, Dialog, Input, Tooltip } from "./ui";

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
  revokedDetail: string | null;
  onSaveVersion: (json: Record<string, unknown>, note: string) => Promise<void>;
  onSelectParagraph: (paraId: string | null, text: string) => void;
}

export default function TipTapEditor({
  ydoc,
  readyForSeed,
  contentJson,
  editable,
  remoteCursors,
  onRegisterCursorListener,
  onSendAwareness,
  syncStatus,
  isOfflineSimulated,
  revokedDetail,
  onSaveVersion,
  onSelectParagraph,
}: TipTapEditorProps) {
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [changeNote, setChangeNote] = useState("");
  const [savingVersion, setSavingVersion] = useState(false);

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

  // Ctrl+S opens Save Version dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && editable && !revokedDetail) {
        e.preventDefault();
        setSaveDialogOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, revokedDetail]);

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

  async function submitSaveVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!editor) return;
    setSavingVersion(true);
    try {
      await onSaveVersion(editor.getJSON(), changeNote.trim() || "Saved version");
      setChangeNote("");
      setSaveDialogOpen(false);
    } finally {
      setSavingVersion(false);
    }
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

  const iconBtn = (active: boolean) =>
    `p-1.5 rounded-md border transition focus:outline-none focus:ring-2 focus:ring-slate-400/20 ${
      active
        ? "bg-[#1c1c1d] text-white border-[#1c1c1d]"
        : "bg-white text-slate-600 border-transparent hover:bg-slate-100 hover:text-slate-900"
    }`;

  return (
    <div className="flex flex-col h-full bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
      {/* Toolbar */}
      <div className="px-4 py-2 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Tooltip text="Heading 1">
            <button
              type="button"
              aria-label="Heading 1"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
              className={iconBtn(editor.isActive("heading", { level: 1 }))}
            >
              <Heading1 className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text="Heading 2">
            <button
              type="button"
              aria-label="Heading 2"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
              className={iconBtn(editor.isActive("heading", { level: 2 }))}
            >
              <Heading2 className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text="Bold">
            <button
              type="button"
              aria-label="Bold"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleBold().run()}
              className={iconBtn(editor.isActive("bold"))}
            >
              <Bold className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text="Italic">
            <button
              type="button"
              aria-label="Italic"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleItalic().run()}
              className={iconBtn(editor.isActive("italic"))}
            >
              <Italic className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text="Bullet list">
            <button
              type="button"
              aria-label="Bullet list"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
              className={iconBtn(editor.isActive("bulletList"))}
            >
              <List className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text="Numbered list">
            <button
              type="button"
              aria-label="Numbered list"
              disabled={!editable || !!revokedDetail}
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
              className={iconBtn(editor.isActive("orderedList"))}
            >
              <ListOrdered className="w-4 h-4" />
            </button>
          </Tooltip>

          <span className="mx-1.5 h-4 w-px bg-slate-200" />

          <Tooltip text="Move selected clause up (preserves comments)">
            <button
              type="button"
              disabled={!editable || !!revokedDetail}
              onClick={() => moveCurrentParagraph(-1)}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <ArrowUp className="w-3.5 h-3.5" /> Move clause up
            </button>
          </Tooltip>
          <Tooltip text="Move selected clause down (preserves comments)">
            <button
              type="button"
              disabled={!editable || !!revokedDetail}
              onClick={() => moveCurrentParagraph(1)}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <ArrowDown className="w-3.5 h-3.5" /> Move clause down
            </button>
          </Tooltip>
        </div>

        {editable && !revokedDetail && (
          <Tooltip text="Autosave keeps your draft safe; saving a version creates a permanent history entry.">
            <Button
              type="button"
              variant="primary"
              onClick={() => setSaveDialogOpen(true)}
            >
              <Save className="w-3.5 h-3.5" />
              Save version
            </Button>
          </Tooltip>
        )}
      </div>

      {/* Offline & Access-Removed Banners */}
      {(isOfflineSimulated || syncStatus === "offline") && !revokedDetail && (
        <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900">
          <WifiOff className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            You&apos;re offline. Your edits are kept in this tab and will sync when you reconnect.
          </span>
        </div>
      )}

      {revokedDetail && (
        <div className="px-4 py-3 bg-red-50 border-b border-red-200 flex flex-wrap items-center justify-between gap-2 text-xs text-red-800">
          <div className="flex items-center gap-2 font-medium">
            <ShieldAlert className="w-4 h-4 shrink-0 text-red-600" />
            <span>Your unsent edits were NOT saved because your access was removed.</span>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              navigator.clipboard.writeText(editor.getText());
              toast.success("Copied your local text to clipboard");
            }}
          >
            <Copy className="w-3.5 h-3.5" /> Copy my text
          </Button>
        </div>
      )}

      {!editable && !revokedDetail && (
        <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 text-xs text-slate-600">
          Read-only mode: Your role can review and comment, but cannot edit document text.
        </div>
      )}

      {/* Document Body */}
      <div className="flex-1 overflow-y-auto p-8 bg-white doc-serif">
        <EditorContent
          editor={editor}
          className="min-h-[450px] max-w-3xl mx-auto text-[15px] leading-relaxed text-slate-900 focus:outline-none [&_.ProseMirror]:outline-none [&_.ProseMirror_h1]:text-xl [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:mb-3 [&_.ProseMirror_h2]:text-lg [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:mt-5 [&_.ProseMirror_h2]:mb-2 [&_.ProseMirror_p]:mb-3 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6"
        />
      </div>

      {/* Save Version Dialog */}
      <Dialog
        open={saveDialogOpen}
        onClose={() => setSaveDialogOpen(false)}
        title="Save Permanent Version"
        description="Autosave keeps your draft safe; saving a version creates an immutable entry in version history."
      >
        <form onSubmit={submitSaveVersion} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Change note</label>
            <Input
              autoFocus
              type="text"
              placeholder="e.g. Updated liability cap to INR 4,000,000"
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
              className="w-full"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setSaveDialogOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={savingVersion}>
              {savingVersion ? "Saving..." : "Save version"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

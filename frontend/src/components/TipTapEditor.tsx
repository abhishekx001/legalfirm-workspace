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
  Italic,
  List,
  ListOrdered,
  MessageSquarePlus,
  Save,
  ShieldAlert,
  Sparkles,
  WifiOff,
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
  canComment?: boolean;
  peers: PeerInfo[];
  remoteCursors: Record<string, RemoteCursor>;
  onRegisterCursorListener?: (fn: ((cursors: Record<string, RemoteCursor>) => void) | null) => void;
  onSendAwareness: (from: number, to: number, isTyping: boolean) => void;
  syncStatus: SyncStatus;
  isOfflineSimulated: boolean;
  revokedDetail: string | null;
  onSaveVersion: (json: Record<string, unknown>, note: string) => Promise<void>;
  onSelectParagraph: (paraId: string | null, text: string) => void;
  branchName?: string;
  versionNumber?: number;
  onOpenCommentsTab?: () => void;
  onOpenAiTab?: () => void;
}

export default function TipTapEditor({
  ydoc,
  readyForSeed,
  contentJson,
  editable,
  canComment = true,
  remoteCursors,
  onRegisterCursorListener,
  onSendAwareness,
  syncStatus,
  isOfflineSimulated,
  revokedDetail,
  onSaveVersion,
  onSelectParagraph,
  branchName = "main",
  versionNumber = 1,
  onOpenCommentsTab,
  onOpenAiTab,
}: TipTapEditorProps) {
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [changeNote, setChangeNote] = useState("");
  const [savingVersion, setSavingVersion] = useState(false);
  const [wordCount, setWordCount] = useState(0);

  const canEditDoc = editable && !revokedDetail;
  const editDisabledReason = revokedDetail
    ? "Your access was removed"
    : !editable
    ? "Reviewers can comment but not edit"
    : "";

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: canEditDoc,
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
        const text = ed.getText().trim();
        setWordCount(text ? text.split(/\s+/).length : 0);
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
    if (!editor) return;
    const text = editor.getText().trim();
    setWordCount(text ? text.split(/\s+/).length : 0);
  }, [editor, contentJson]);

  // Ctrl+S opens Save Version dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && canEditDoc) {
        e.preventDefault();
        setSaveDialogOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEditDoc]);

  useEffect(() => {
    if (editor) {
      editor.setEditable(canEditDoc);
    }
  }, [editor, canEditDoc]);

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
      <div className="p-6 bg-white rounded-lg border border-slate-200 space-y-3 h-full">
        <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
        <div className="h-3 w-full bg-slate-100 rounded animate-pulse" />
        <div className="h-3 w-5/6 bg-slate-100 rounded animate-pulse" />
      </div>
    );
  }

  const currentStyleValue = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
    ? "h2"
    : "p";

  const iconBtn = (active: boolean, disabled = false) =>
    `p-1.5 rounded-md border transition duration-150 focus:outline-none focus:ring-2 focus:ring-slate-400/30 ${
      disabled
        ? "opacity-40 cursor-not-allowed text-slate-400 border-transparent"
        : active
        ? "bg-[#1c1c1d] text-white border-[#1c1c1d]"
        : "bg-transparent text-slate-600 border-transparent hover:bg-slate-100 hover:text-slate-900"
    }`;

  return (
    <div className="flex flex-col h-full bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
      {/* Word-Style Toolbar */}
      <div className="px-3 py-2 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Tooltip text={canEditDoc ? "Text style" : editDisabledReason}>
            <select
              aria-label="Text style"
              disabled={!canEditDoc}
              value={currentStyleValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "h1") editor.chain().focus().toggleHeading({ level: 1 }).run();
                else if (v === "h2") editor.chain().focus().toggleHeading({ level: 2 }).run();
                else editor.chain().focus().setParagraph().run();
              }}
              className="px-2 py-1 text-xs rounded-md border border-slate-200 bg-white text-slate-800 disabled:opacity-45 focus:outline-none focus:ring-2 focus:ring-slate-400/30"
            >
              <option value="p">Normal</option>
              <option value="h1">Heading 1</option>
              <option value="h2">Heading 2</option>
            </select>
          </Tooltip>

          <span className="mx-1 h-4 w-px bg-slate-200" />

          <Tooltip text={canEditDoc ? "Bold (Ctrl+B)" : editDisabledReason}>
            <button
              type="button"
              aria-label="Bold"
              disabled={!canEditDoc}
              onClick={() => editor.chain().focus().toggleBold().run()}
              className={iconBtn(editor.isActive("bold"), !canEditDoc)}
            >
              <Bold className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text={canEditDoc ? "Italic (Ctrl+I)" : editDisabledReason}>
            <button
              type="button"
              aria-label="Italic"
              disabled={!canEditDoc}
              onClick={() => editor.chain().focus().toggleItalic().run()}
              className={iconBtn(editor.isActive("italic"), !canEditDoc)}
            >
              <Italic className="w-4 h-4" />
            </button>
          </Tooltip>

          <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-[#3a3a3a]" />

          <Tooltip text={canEditDoc ? "Bullet list" : editDisabledReason}>
            <button
              type="button"
              aria-label="Bullet list"
              disabled={!canEditDoc}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
              className={iconBtn(editor.isActive("bulletList"), !canEditDoc)}
            >
              <List className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text={canEditDoc ? "Numbered list" : editDisabledReason}>
            <button
              type="button"
              aria-label="Numbered list"
              disabled={!canEditDoc}
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
              className={iconBtn(editor.isActive("orderedList"), !canEditDoc)}
            >
              <ListOrdered className="w-4 h-4" />
            </button>
          </Tooltip>

          <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-[#3a3a3a]" />

          <Tooltip text={canEditDoc ? "Move clause up" : editDisabledReason}>
            <button
              type="button"
              aria-label="Move clause up"
              disabled={!canEditDoc}
              onClick={() => moveCurrentParagraph(-1)}
              className={iconBtn(false, !canEditDoc)}
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip text={canEditDoc ? "Move clause down" : editDisabledReason}>
            <button
              type="button"
              aria-label="Move clause down"
              disabled={!canEditDoc}
              onClick={() => moveCurrentParagraph(1)}
              className={iconBtn(false, !canEditDoc)}
            >
              <ArrowDown className="w-4 h-4" />
            </button>
          </Tooltip>

          <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-[#3a3a3a]" />

          {onOpenCommentsTab && (
            <Tooltip text={canComment ? "Add comment" : "Your role cannot add comments"}>
              <button
                type="button"
                aria-label="Add comment"
                disabled={!canComment}
                onClick={onOpenCommentsTab}
                className={iconBtn(false, !canComment)}
              >
                <MessageSquarePlus className="w-4 h-4" />
              </button>
            </Tooltip>
          )}
          {onOpenAiTab && (
            <Tooltip text={canEditDoc ? "Rewrite with AI" : editDisabledReason}>
              <button
                type="button"
                aria-label="Rewrite with AI"
                disabled={!canEditDoc}
                onClick={onOpenAiTab}
                className={iconBtn(false, !canEditDoc)}
              >
                <Sparkles className="w-4 h-4" />
              </button>
            </Tooltip>
          )}
        </div>

        <Tooltip
          text={
            canEditDoc
              ? "Autosave keeps your draft safe; saving a version creates a permanent history entry (Ctrl+S)"
              : editDisabledReason
          }
        >
          <Button
            type="button"
            variant="primary"
            disabled={!canEditDoc}
            onClick={() => setSaveDialogOpen(true)}
          >
            <Save className="w-3.5 h-3.5" />
            Save version
          </Button>
        </Tooltip>
      </div>

      {/* Offline & Access-Removed Banners */}
      {(isOfflineSimulated || syncStatus === "offline") && !revokedDetail && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900">
          <WifiOff className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            You&apos;re offline. Your edits are kept in this tab and will sync when you reconnect.
          </span>
        </div>
      )}

      {revokedDetail && (
        <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 flex flex-wrap items-center justify-between gap-2 text-xs text-red-800">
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
        <div className="px-4 py-1.5 bg-slate-100 border-b border-slate-200 text-xs text-slate-600">
          Read-only mode: Reviewers can comment, but cannot edit document text.
        </div>
      )}

      {/* Document Canvas */}
      <div className="flex-1 overflow-y-auto bg-slate-100 p-5 sm:p-8">
        <div className="max-w-[780px] mx-auto bg-white rounded-lg border border-slate-200/90 shadow-xs px-8 sm:px-14 py-9 sm:py-12 doc-serif">
          <EditorContent
            editor={editor}
            className="min-h-[500px] text-[15px] leading-[1.7] text-slate-900 focus:outline-none [&_.ProseMirror]:outline-none [&_.ProseMirror_h1]:text-2xl [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:mb-3 [&_.ProseMirror_h2]:text-lg [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:mt-6 [&_.ProseMirror_h2]:mb-2 [&_.ProseMirror_p]:mb-3.5 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6"
          />
        </div>
      </div>

      {/* Bottom Status Bar */}
      <div className="px-4 py-1.5 bg-white border-t border-slate-200 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
        <span>{wordCount} words</span>
        <span className="text-slate-300">•</span>
        <span>Branch: {branchName}</span>
        <span className="text-slate-300">•</span>
        <span>Version: v{versionNumber}</span>
        <span className="text-slate-300">•</span>
        <span
          className={
            syncStatus === "saved"
              ? "text-emerald-700 font-medium"
              : syncStatus === "saving"
              ? "text-amber-700 font-medium"
              : "text-red-700 font-medium"
          }
        >
          {syncStatus === "saved"
            ? "All changes saved"
            : syncStatus === "saving"
            ? "Saving..."
            : syncStatus === "revoked"
            ? "Access removed"
            : "Offline"}
        </span>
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
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Change note
            </label>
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

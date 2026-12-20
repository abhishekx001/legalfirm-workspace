"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import TipTapEditor from "../../../components/TipTapEditor";
import { Badge, Button, Card, Input } from "../../../components/ui";
import { apiFetch, CaseOverview, DocumentItem, fetchAuthorizedBlob } from "../../../lib/api";
import { useYjsCollab } from "../../../lib/useYjsCollab";

interface EditorState {
  document: {
    id: string;
    case_id: string;
    title: string;
    original_filename: string;
    source_revision: number;
    is_archived: boolean;
  };
  branches: { id: string; name: string; head_version_id: string | null }[];
  active_branch: { id: string; name: string; head_version_id: string | null };
  active_version: {
    id: string;
    version_number: number;
    content_json: Record<string, unknown>;
    author_name: string;
    change_note: string;
    created_at: string;
  };
  versions: {
    id: string;
    version_number: number;
    author_name: string;
    change_note: string;
    created_at: string;
  }[];
  comments: {
    id: string;
    paragraph_id: string;
    quote_text: string;
    body: string;
    status: "open" | "resolved";
    location_status: "anchored" | "unresolved";
    author_name: string;
    created_at: string;
  }[];
}

interface ReviewFindingItem {
  id: string;
  field_name: string;
  source_label: string;
  extracted_value: string;
  source_document_id: string;
  source_version_id: string | null;
  source_quote: string;
  source_availability: string;
  review_status: string;
  lawyer_correction: string | null;
  corrected_by_name: string | null;
}

function DocumentEditorInner() {
  const params = useParams<{ docId: string }>();
  const docId = params.docId;

  const [token, setToken] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [caseOverview, setCaseOverview] = useState<CaseOverview | null>(null);
  const [findings, setFindings] = useState<ReviewFindingItem[]>([]);

  const [rightTab, setRightTab] = useState<"source" | "comments" | "review">("source");
  const [sourceDocId, setSourceDocId] = useState<string>("SRC-TERMS-v1");
  const [sourcePreview, setSourcePreview] = useState<{ blobUrl: string | null; text: string | null } | null>(null);

  const [selectedParaId, setSelectedParaId] = useState<string | null>(null);
  const [selectedParaText, setSelectedParaText] = useState<string>("");
  const [commentBody, setCommentBody] = useState("");
  const [correctionDrafts, setCorrectionDrafts] = useState<Record<string, string>>({});

  const [error, setError] = useState<string | null>(null);

  const collab = useYjsCollab(
    docId,
    editorState?.active_branch.id ?? null,
    token
  );

  const loadAll = useCallback(
    async (authToken: string, versionId?: string) => {
      const qs = versionId ? `?version_id=${encodeURIComponent(versionId)}` : "";
      const ed = await apiFetch<EditorState>(`/api/documents/${docId}/editor${qs}`, authToken);
      setEditorState(ed);

      const [ov, rev] = await Promise.all([
        apiFetch<CaseOverview>(`/api/cases/${ed.document.case_id}`, authToken),
        apiFetch<{ findings: ReviewFindingItem[] }>(`/api/cases/${ed.document.case_id}/review-table`, authToken),
      ]);
      setCaseOverview(ov);
      setFindings(rev.findings);

      if (ov.documents.length > 0 && !ov.documents.some((d) => d.id === sourceDocId)) {
        const fallback = ov.documents.find((d) => d.id !== docId) || ov.documents[0];
        setSourceDocId(fallback.id);
      }
    },
    [docId, sourceDocId]
  );

  useEffect(() => {
    const saved = window.sessionStorage.getItem("vaidh_token");
    if (!saved) {
      setError("Please sign in on the main dashboard first.");
      return;
    }
    setToken(saved);
    loadAll(saved).catch((e) => setError(e.message));
  }, [loadAll]);

  useEffect(() => {
    if (!token || !caseOverview || !sourceDocId) return;
    const targetDoc = caseOverview.documents.find((d) => d.id === sourceDocId);
    if (!targetDoc) return;

    let cancelled = false;
    (async () => {
      try {
        if (targetDoc.mime_type === "application/pdf") {
          const blob = await fetchAuthorizedBlob(`/api/documents/${targetDoc.id}/preview`, token);
          if (!cancelled) {
            setSourcePreview({ blobUrl: URL.createObjectURL(blob), text: null });
          }
        } else {
          const meta = await apiFetch<{ extracted_text: string }>(`/api/documents/${targetDoc.id}`, token);
          if (!cancelled) {
            setSourcePreview({ blobUrl: null, text: meta.extracted_text });
          }
        }
      } catch (e: unknown) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load source");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [token, caseOverview, sourceDocId]);

  async function handleSaveVersion(json: Record<string, unknown>, note: string) {
    if (!token || !editorState) return;
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}/versions`, token, {
        method: "POST",
        body: JSON.stringify({
          branch_id: editorState.active_branch.id,
          content_json: json,
          change_note: note,
          client_mutation_id: crypto.randomUUID(),
        }),
      });
      await loadAll(token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Save failed");
    }
  }

  async function handleExportDocx() {
    if (!token || !editorState) return;
    try {
      const blob = await fetchAuthorizedBlob(
        `/api/documents/${docId}/export-docx?branch_id=${editorState.active_branch.id}`,
        token
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `exported_${editorState.document.original_filename}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Export failed");
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !editorState || !selectedParaId || !commentBody.trim()) return;
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}/comments`, token, {
        method: "POST",
        body: JSON.stringify({
          branch_id: editorState.active_branch.id,
          version_id: editorState.active_version.id,
          paragraph_id: selectedParaId,
          quote_text: selectedParaText.slice(0, 140),
          body: commentBody.trim(),
        }),
      });
      setCommentBody("");
      await loadAll(token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Comment failed");
    }
  }

  async function handleToggleComment(commentId: string, nextStatus: "open" | "resolved") {
    if (!token) return;
    await apiFetch(`/api/comments/${commentId}`, token, {
      method: "PATCH",
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadAll(token);
  }

  async function handleSaveCorrection(findingId: string) {
    if (!token) return;
    const val = correctionDrafts[findingId];
    if (!val?.trim()) return;
    await apiFetch(`/api/review-findings/${findingId}`, token, {
      method: "PATCH",
      body: JSON.stringify({ lawyer_correction: val.trim() }),
    });
    await loadAll(token);
  }

  if (error && !editorState) {
    return (
      <main className="min-h-screen bg-slate-50 p-8 flex items-center justify-center">
        <Card className="p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm text-red-700">{error}</p>
          <Link
            href="/"
            className="inline-block px-4 py-2 text-xs font-medium bg-indigo-900 text-white rounded-lg"
          >
            Back to Workspace
          </Link>
        </Card>
      </main>
    );
  }

  if (!editorState) {
    return (
      <div className="min-h-screen bg-slate-50 p-8 space-y-4">
        <div className="h-10 w-64 bg-slate-200 rounded-lg animate-pulse" />
        <div className="h-[500px] bg-white rounded-lg border border-slate-200 animate-pulse" />
      </div>
    );
  }

  const canEdit = caseOverview?.case.permissions.includes("edit") ?? false;
  const canComment = caseOverview?.case.permissions.includes("comment") ?? false;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="h-14 bg-indigo-950 text-white px-6 flex items-center justify-between border-b border-indigo-900 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            className="px-2.5 py-1 text-xs font-medium rounded-lg bg-indigo-900 hover:bg-indigo-800 border border-indigo-700/60 transition"
          >
            ← Dashboard
          </Link>
          <span className="font-semibold text-sm truncate">{editorState.document.title}</span>
          <span className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-indigo-900 text-indigo-200 border border-indigo-700">
            Branch: {editorState.active_branch.name} • v{editorState.active_version.version_number}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            value={editorState.active_version.id}
            onChange={(e) => token && loadAll(token, e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-indigo-900 border border-indigo-700 rounded-lg text-indigo-100 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          >
            {editorState.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version_number} — {v.change_note} ({v.author_name})
              </option>
            ))}
          </select>
          <Button variant="secondary" onClick={handleExportDocx}>
            Export DOCX
          </Button>
        </div>
      </header>

      {error && (
        <div className="mx-6 mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Split Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 p-6 min-h-0">
        {/* Left: Collaborative Editor */}
        <div className="lg:col-span-7 min-h-[620px]">
          <TipTapEditor
            ydoc={collab.ydoc}
            readyForSeed={collab.readyForSeed}
            contentJson={editorState.active_version.content_json}
            editable={canEdit}
            peers={collab.peers}
            syncStatus={collab.syncStatus}
            isOfflineSimulated={collab.isOfflineSimulated}
            onToggleOffline={collab.toggleOffline}
            revokedDetail={collab.revokedDetail}
            lastLatencyMs={collab.lastLatencyMs}
            onSaveVersion={handleSaveVersion}
            onSelectParagraph={(pid, txt) => {
              setSelectedParaId(pid);
              setSelectedParaText(txt);
            }}
          />
        </div>

        {/* Right: Source / Comments / Review Table */}
        <Card className="lg:col-span-5 flex flex-col overflow-hidden min-h-[620px]">
          <div className="flex border-b border-slate-200 bg-slate-50">
            {(
              [
                { id: "source", label: "Side-by-Side Source" },
                { id: "comments", label: `Comments (${editorState.comments.length})` },
                { id: "review", label: "Review Table" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                onClick={() => setRightTab(t.id)}
                className={`flex-1 py-3 text-xs font-semibold border-b-2 transition ${
                  rightTab === t.id
                    ? "border-indigo-900 text-indigo-900 bg-white"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {rightTab === "source" && (
              <div className="space-y-3 h-full flex flex-col">
                <select
                  value={sourceDocId}
                  onChange={(e) => setSourceDocId(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  {caseOverview?.documents.map((d: DocumentItem) => (
                    <option key={d.id} value={d.id}>
                      {d.title} {d.is_archived ? "(Older version)" : ""}
                    </option>
                  ))}
                </select>
                <div className="flex-1 border border-slate-200 rounded-lg overflow-hidden bg-slate-100 p-3 flex flex-col gap-2">
                  {sourcePreview?.blobUrl ? (
                    <>
                      <div className="flex items-center justify-between px-2.5 py-1.5 bg-white rounded-md border border-slate-200 text-[11px] text-slate-600">
                        <span>PDF Source View</span>
                        <a
                          href={sourcePreview.blobUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-indigo-700 font-medium hover:underline"
                        >
                          Pop out ↗
                        </a>
                      </div>
                      <iframe
                        src={`${sourcePreview.blobUrl}#toolbar=0&navpanes=0&view=FitH`}
                        className="w-full h-[500px] border border-slate-200 rounded-md bg-white shadow-xs"
                      />
                    </>
                  ) : (
                    <div className="bg-white rounded-md border border-slate-200 p-4 h-full overflow-y-auto">
                      <pre className="whitespace-pre-wrap text-xs text-slate-800 doc-serif leading-relaxed">
                        {sourcePreview?.text || "Select a source document to view."}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            )}

            {rightTab === "comments" && (
              <div className="space-y-4">
                {canComment && (
                  <form
                    onSubmit={handleAddComment}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
                  >
                    <div className="text-[11px] text-slate-500">
                      {selectedParaId
                        ? `Commenting on: "${selectedParaText.slice(0, 60)}..."`
                        : "Click inside any paragraph in the editor to attach a comment."}
                    </div>
                    <textarea
                      rows={2}
                      placeholder="Write your legal review comment..."
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!selectedParaId || !commentBody.trim()}
                    >
                      Add Comment
                    </Button>
                  </form>
                )}

                <div className="space-y-2.5">
                  {editorState.comments.map((c) => (
                    <div
                      key={c.id}
                      className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                        c.location_status === "unresolved"
                          ? "bg-amber-50/70 border-amber-300"
                          : "bg-white border-slate-200"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{c.author_name}</span>
                          <Badge tone={c.status === "resolved" ? "green" : "blue"}>
                            {c.status}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {c.location_status === "unresolved" && (
                            <Badge tone="amber">Unresolved location</Badge>
                          )}
                          <Button
                            variant="secondary"
                            onClick={() =>
                              handleToggleComment(c.id, c.status === "open" ? "resolved" : "open")
                            }
                          >
                            {c.status === "open" ? "Resolve" : "Reopen"}
                          </Button>
                        </div>
                      </div>
                      {c.quote_text && (
                        <div className="text-[11px] italic text-slate-500 border-l-2 border-slate-300 pl-2">
                          “{c.quote_text}”
                        </div>
                      )}
                      <p className="text-slate-800">{c.body}</p>
                    </div>
                  ))}
                  {editorState.comments.length === 0 && (
                    <p className="text-xs text-slate-400 text-center py-6">No comments yet.</p>
                  )}
                </div>
              </div>
            )}

            {rightTab === "review" && (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Values extracted from original sources. Missing notice periods appear as{" "}
                  <strong>Unknown</strong>. Lawyer corrections do not replace partner approval.
                </p>
                {findings.map((f) => (
                  <div
                    key={f.id}
                    className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold uppercase tracking-wide text-slate-700">
                        {f.field_name.replace("_", " ")}
                      </span>
                      <Badge tone={f.source_availability === "Available" ? "green" : "amber"}>
                        {f.source_availability}
                      </Badge>
                    </div>

                    <div className="text-sm font-bold text-slate-900">{f.extracted_value}</div>

                    <button
                      type="button"
                      onClick={() => {
                        setSourceDocId(f.source_document_id);
                        setRightTab("source");
                      }}
                      className="text-left text-[11px] text-indigo-800 hover:underline block"
                    >
                      Source: {f.source_label} — “{f.source_quote}”
                    </button>

                    {f.lawyer_correction && (
                      <div className="p-2 rounded-lg bg-blue-50 border border-blue-200 text-[11px] text-blue-900">
                        <strong>Lawyer correction ({f.corrected_by_name}):</strong>{" "}
                        {f.lawyer_correction} <em>(Not partner approval)</em>
                      </div>
                    )}

                    {canComment && (
                      <div className="flex gap-1.5 pt-1">
                        <Input
                          type="text"
                          placeholder="Enter correction (e.g. INR 4,000,000)"
                          value={correctionDrafts[f.id] ?? ""}
                          onChange={(e) =>
                            setCorrectionDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))
                          }
                          className="flex-1 text-xs"
                        />
                        <Button
                          type="button"
                          variant="primary"
                          onClick={() => handleSaveCorrection(f.id)}
                        >
                          Save
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function DocumentEditorPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 p-8 text-sm text-slate-500">
          Loading editor...
        </div>
      }
    >
      <DocumentEditorInner />
    </Suspense>
  );
}

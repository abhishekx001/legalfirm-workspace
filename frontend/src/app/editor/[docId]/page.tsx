"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import TipTapEditor from "../../../components/TipTapEditor";
import { Badge, Button, Card, Input } from "../../../components/ui";
import { apiFetch, CaseOverview, DocumentItem, fetchAuthorizedBlob, UserInfo } from "../../../lib/api";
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

interface MergeConflictItem {
  id: string;
  paragraph_id: string;
  base_text: string;
  source_text: string;
  target_text: string;
  chosen_side: string | null;
  chosen_text: string | null;
  resolution_reason: string | null;
  open_comments: { id: string; author: string; body: string }[];
}

interface MergeRequestDetail {
  id: string;
  source_branch_name: string;
  target_branch_name: string;
  base_version_id: string;
  status: string;
  review_note: string;
  is_stale: boolean;
  approved_by_name: string | null;
  conflicts: MergeConflictItem[];
  approval_history: {
    id: string;
    approved_by_name: string;
    status: string;
    note: string;
    combined_hash: string;
    created_at: string;
  }[];
}

interface MergeRequestSummary {
  id: string;
  source_branch_name: string;
  target_branch_name: string;
  status: string;
  created_at: string;
}

interface CaseContextItem {
  id: string;
  source_name: string;
  content: string;
  allow_ai_send: boolean;
}

interface AIRequestItem {
  id: string;
  branch_id: string;
  input_version_id: string;
  paragraph_id: string;
  selected_text: string;
  instruction: string;
  attempt_number: number;
  attempt_token: string;
  status: string;
  progress: number;
  proposed_text: string | null;
  source_refs: string[];
  error_message: string | null;
  feedback: string | null;
}

function DocumentEditorInner() {
  const params = useParams<{ docId: string }>();
  const docId = params.docId;

  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserInfo | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [caseOverview, setCaseOverview] = useState<CaseOverview | null>(null);
  const [findings, setFindings] = useState<ReviewFindingItem[]>([]);

  const [rightTab, setRightTab] = useState<"source" | "comments" | "review" | "merge" | "ai">("source");
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [newBranchName, setNewBranchName] = useState("");
  const [mergeList, setMergeList] = useState<MergeRequestSummary[]>([]);
  const [selectedMrId, setSelectedMrId] = useState<string | null>(null);
  const [mrDetail, setMrDetail] = useState<MergeRequestDetail | null>(null);
  const [srcBranchId, setSrcBranchId] = useState("");
  const [tgtBranchId, setTgtBranchId] = useState("");
  const [conflictReasons, setConflictReasons] = useState<Record<string, string>>({});
  const [reviewNote, setReviewNote] = useState("");
  const [mergeMsg, setMergeMsg] = useState<string | null>(null);

  const [aiRequests, setAiRequests] = useState<AIRequestItem[]>([]);
  const [aiContext, setAiContext] = useState<CaseContextItem[]>([]);
  const [aiInstruction, setAiInstruction] = useState("Make this clause clearer without changing amounts.");
  const [aiMode, setAiMode] = useState<"normal" | "delayed" | "fail">("normal");
  const [aiFeedback, setAiFeedback] = useState<Record<string, string>>({});
  const [newCtxSource, setNewCtxSource] = useState("");
  const [newCtxContent, setNewCtxContent] = useState("");
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  const [aiSubTab, setAiSubTab] = useState<"rewrite" | "context">("rewrite");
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
    token,
    editorState?.active_version.id ?? null
  );

  const loadAll = useCallback(
    async (authToken: string, branchId?: string | null, versionId?: string) => {
      const paramsList: string[] = [];
      if (branchId) paramsList.push(`branch_id=${encodeURIComponent(branchId)}`);
      if (versionId) paramsList.push(`version_id=${encodeURIComponent(versionId)}`);
      const qs = paramsList.length ? `?${paramsList.join("&")}` : "";
      const ed = await apiFetch<EditorState>(`/api/documents/${docId}/editor${qs}`, authToken);
      setEditorState(ed);
      setSelectedBranchId(ed.active_branch.id);

      const [ov, rev, mrs, aiReqs, aiCtx] = await Promise.all([
        apiFetch<CaseOverview>(`/api/cases/${ed.document.case_id}`, authToken),
        apiFetch<{ findings: ReviewFindingItem[] }>(`/api/cases/${ed.document.case_id}/review-table`, authToken),
        apiFetch<{ merge_requests: MergeRequestSummary[] }>(`/api/documents/${docId}/merge-requests`, authToken),
        apiFetch<{ requests: AIRequestItem[] }>(`/api/documents/${docId}/ai-requests`, authToken),
        apiFetch<{ items: CaseContextItem[] }>(`/api/cases/${ed.document.case_id}/ai-context`, authToken),
      ]);
      setCaseOverview(ov);
      setFindings(rev.findings);
      setMergeList(mrs.merge_requests);
      setAiRequests(aiReqs.requests);
      setAiContext(aiCtx.items);

      if (ed.branches.length >= 2) {
        setSrcBranchId((prev) => {
          if (prev && ed.branches.some((b) => b.id === prev)) return prev;
          return ed.branches[ed.branches.length - 1].id;
        });
        setTgtBranchId((prev) => {
          if (prev && ed.branches.some((b) => b.id === prev)) return prev;
          return ed.branches[0].id;
        });
      }

      if (ov.documents.length > 0 && !ov.documents.some((d) => d.id === sourceDocId)) {
        const fallback = ov.documents.find((d) => d.id !== docId) || ov.documents[0];
        setSourceDocId(fallback.id);
      }
    },
    [docId, sourceDocId]
  );

  const loadMrDetail = useCallback(async (authToken: string, mrId: string) => {
    try {
      const det = await apiFetch<MergeRequestDetail>(`/api/merge-requests/${mrId}`, authToken);
      setMrDetail(det);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not load merge request");
    }
  }, []);

  useEffect(() => {
    const saved = window.sessionStorage.getItem("vaidh_token");
    const savedUser = window.sessionStorage.getItem("vaidh_user");
    if (savedUser) {
      setCurrentUser(JSON.parse(savedUser));
    }
    if (!saved) {
      setError("Please sign in on the main dashboard first.");
      return;
    }
    setToken(saved);
    loadAll(saved).catch((e) => setError(e.message));
  }, [loadAll]);

  useEffect(() => {
    if (currentUser && editorState) {
      document.title = `${currentUser.name} (${currentUser.email}) — ${editorState.document.title}`;
    } else if (currentUser) {
      document.title = `${currentUser.name} (${currentUser.email}) — Vaidh`;
    }
  }, [currentUser, editorState]);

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
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Save failed");
    }
  }

  async function handleCreateBranch(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !editorState || !newBranchName.trim()) return;
    setError(null);
    try {
      const br = await apiFetch<{ id: string }>(`/api/documents/${docId}/branches`, token, {
        method: "POST",
        body: JSON.stringify({
          name: newBranchName.trim(),
          from_version_id: editorState.active_version.id,
        }),
      });
      setNewBranchName("");
      await loadAll(token, br.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not create branch");
    }
  }

  async function handleDeleteBranch(branchId: string) {
    if (!token || !editorState) return;
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}/branches/${branchId}`, token, {
        method: "DELETE",
      });
      setMergeMsg("Branch deleted.");
      await loadAll(token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not delete branch");
    }
  }

  async function handleRestoreVersion() {
    if (!token || !editorState) return;
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}/branches/${editorState.active_branch.id}/restore`, token, {
        method: "POST",
        body: JSON.stringify({ version_id: editorState.active_version.id }),
      });
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Restore failed");
    }
  }

  async function handleCreateMr(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !srcBranchId || !tgtBranchId) return;
    setError(null);
    setMergeMsg(null);
    try {
      const res = await apiFetch<{ id: string }>(`/api/documents/${docId}/merge-requests`, token, {
        method: "POST",
        body: JSON.stringify({ source_branch_id: srcBranchId, target_branch_id: tgtBranchId }),
      });
      await loadAll(token, selectedBranchId);
      setSelectedMrId(res.id);
      await loadMrDetail(token, res.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not create merge request");
    }
  }

  async function handleResolveConflict(conflictId: string, side: "source" | "target") {
    if (!token || !selectedMrId) return;
    const reason = conflictReasons[conflictId]?.trim() || `Selected ${side} wording`;
    setError(null);
    await apiFetch(`/api/merge-requests/${selectedMrId}/conflicts/${conflictId}/resolve`, token, {
      method: "POST",
      body: JSON.stringify({ chosen_side: side, resolution_reason: reason }),
    });
    await loadMrDetail(token, selectedMrId);
  }

  async function handleMrAction(action: "approve" | "merge" | "refresh-preview" | "request-changes") {
    if (!token || !selectedMrId) return;
    setError(null);
    setMergeMsg(null);
    try {
      const body =
        action === "approve" || action === "request-changes"
          ? JSON.stringify({ note: reviewNote, client_mutation_id: crypto.randomUUID() })
          : action === "merge"
          ? JSON.stringify({ client_mutation_id: crypto.randomUUID() })
          : undefined;
      await apiFetch(`/api/merge-requests/${selectedMrId}/${action}`, token, {
        method: "POST",
        body,
      });
      setMergeMsg(`Action '${action}' succeeded.`);
      await loadMrDetail(token, selectedMrId);
      await loadAll(token, selectedBranchId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : `Action ${action} failed`);
      await loadMrDetail(token, selectedMrId);
    }
  }

  async function handleAskAI(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !editorState || !selectedParaId || !selectedParaText.trim()) return;
    setError(null);
    setAiMsg(null);
    try {
      await apiFetch(`/api/documents/${docId}/ai-requests`, token, {
        method: "POST",
        body: JSON.stringify({
          branch_id: editorState.active_branch.id,
          paragraph_id: selectedParaId,
          selected_text: selectedParaText,
          instruction: aiInstruction,
          simulate_mode: aiMode,
        }),
      });
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "AI request failed");
    }
  }

  async function handleAIAction(
    req: AIRequestItem,
    action: "deliver" | "cancel" | "retry" | "accept" | "reject" | "undo"
  ) {
    if (!token || !editorState) return;
    setError(null);
    setAiMsg(null);
    try {
      const body =
        action === "deliver"
          ? JSON.stringify({ attempt_token: req.attempt_token })
          : action === "accept" || action === "reject"
          ? JSON.stringify({ feedback: aiFeedback[req.id] || "" })
          : undefined;
      const res = await apiFetch<{ delivered?: boolean; reason?: string }>(
        `/api/ai-requests/${req.id}/${action}`,
        token,
        { method: "POST", body }
      );
      if (action === "deliver" && res.delivered === false && res.reason) {
        setAiMsg(res.reason);
      } else {
        setAiMsg(`AI action '${action}' completed.`);
      }
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : `AI ${action} failed`);
      await loadAll(token, editorState.active_branch.id);
    }
  }

  async function handleAddContext(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !editorState || !newCtxSource.trim() || !newCtxContent.trim()) return;
    await apiFetch(`/api/cases/${editorState.document.case_id}/ai-context`, token, {
      method: "POST",
      body: JSON.stringify({ source_name: newCtxSource, content: newCtxContent, allow_ai_send: true }),
    });
    setNewCtxSource("");
    setNewCtxContent("");
    await loadAll(token, editorState.active_branch.id);
  }

  async function handleToggleContext(item: CaseContextItem) {
    if (!token || !editorState) return;
    await apiFetch(`/api/ai-context/${item.id}`, token, {
      method: "PATCH",
      body: JSON.stringify({ allow_ai_send: !item.allow_ai_send }),
    });
    await loadAll(token, editorState.active_branch.id);
  }

  async function handleDeleteContext(itemId: string) {
    if (!token || !editorState) return;
    await apiFetch(`/api/ai-context/${itemId}`, token, { method: "DELETE" });
    await loadAll(token, editorState.active_branch.id);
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
  const canApprove = caseOverview?.case.permissions.includes("approve") ?? false;
  const canBranch = caseOverview?.case.permissions.includes("branch") ?? false;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="h-14 bg-[#1c1c1d] text-white px-6 flex items-center justify-between border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            className="px-2.5 py-1 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 transition"
          >
            ← Dashboard
          </Link>
          <span className="font-semibold text-sm truncate">{editorState.document.title}</span>
          <select
            value={editorState.active_branch.id}
            onChange={(e) => token && loadAll(token, e.target.value)}
            className="px-2 py-1 text-xs bg-slate-800 border border-slate-700 rounded-lg text-slate-100"
            title="Switch branch"
          >
            {editorState.branches.map((b) => (
              <option key={b.id} value={b.id}>
                Branch: {b.name}
              </option>
            ))}
          </select>
          <span className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-slate-800 text-slate-200 border border-slate-700">
            v{editorState.active_version.version_number}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {currentUser && (
            <div className="hidden lg:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs">
              <span className="font-semibold text-white">{currentUser.name}</span>
              <span className="text-slate-400">({currentUser.email})</span>
            </div>
          )}
          <select
            value={editorState.active_version.id}
            onChange={(e) => token && loadAll(token, editorState.active_branch.id, e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-slate-800 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-500"
          >
            {editorState.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version_number} — {v.change_note} ({v.author_name})
              </option>
            ))}
          </select>
          {canEdit && (
            <Button variant="secondary" onClick={handleRestoreVersion}>
              Restore
            </Button>
          )}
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
            remoteCursors={collab.remoteCursors}
            onRegisterCursorListener={collab.registerCursorListener}
            onSendAwareness={collab.sendAwareness}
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

        {/* Right: Source / Comments / Review / Branches / AI */}
        <Card className="lg:col-span-5 flex flex-col overflow-hidden min-h-[620px]">
          <div className="p-2 border-b border-slate-200 bg-slate-100/80 flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: "source", label: "Source" },
                { id: "comments", label: `Comments (${editorState.comments.length})` },
                { id: "review", label: "Review" },
                { id: "merge", label: `Branches (${mergeList.length})` },
                { id: "ai", label: `AI (${aiRequests.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setRightTab(t.id);
                  if (t.id === "merge" && token) {
                    loadAll(token, selectedBranchId);
                  }
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition ${
                  rightTab === t.id
                    ? "bg-[#1c1c1d] text-white shadow-xs"
                    : "text-slate-600 hover:bg-white hover:text-slate-900"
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

            {rightTab === "ai" && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAiSubTab("rewrite")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "rewrite"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    AI Rewrite ({aiRequests.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab("context")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "context"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Case Context ({aiContext.length})
                  </button>
                </div>

                {aiMsg && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                    {aiMsg}
                  </div>
                )}

                {aiSubTab === "rewrite" && (
                  <>
                    {canEdit && (
                      <form onSubmit={handleAskAI} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                        <div className="font-semibold text-slate-800">Selected-Text AI Rewrite</div>
                        <div className="text-[11px] text-slate-500 bg-white p-2 rounded border border-slate-200">
                          {selectedParaId
                            ? `"${selectedParaText.slice(0, 110)}${selectedParaText.length > 110 ? "..." : ""}"`
                            : "Click inside any paragraph in the left editor first."}
                        </div>
                        <Input
                          type="text"
                          value={aiInstruction}
                          onChange={(e) => setAiInstruction(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-2">
                          <select
                            value={aiMode}
                            onChange={(e) => setAiMode(e.target.value as "normal" | "delayed" | "fail")}
                            className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                          >
                            <option value="normal">Normal Demo Reply</option>
                            <option value="delayed">Simulate Delayed Reply</option>
                            <option value="fail">Simulate Failure</option>
                          </select>
                          <Button
                            type="submit"
                            variant="primary"
                            disabled={!selectedParaId || !selectedParaText.trim()}
                            className="flex-1"
                          >
                            Ask AI Rewrite
                          </Button>
                        </div>
                      </form>
                    )}

                    <div className="space-y-2.5">
                      {aiRequests.map((req) => (
                        <div key={req.id} className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              Attempt #{req.attempt_number} • {req.progress}%
                            </span>
                            <Badge
                              tone={
                                req.status === "completed"
                                  ? "green"
                                  : req.status === "waiting_for_review"
                                  ? "blue"
                                  : req.status === "failed" || req.status === "stale"
                                  ? "red"
                                  : "amber"
                              }
                            >
                              {req.status}
                            </Badge>
                          </div>

                          <div className="text-[11px] text-slate-500">
                            Sources: {req.source_refs.join(", ")}
                          </div>

                          <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px]">
                            <strong>Old:</strong> {req.selected_text}
                          </div>
                          {req.proposed_text && (
                            <div className="p-2 rounded bg-emerald-50/70 border border-emerald-200 text-[11px]">
                              <strong>Proposed:</strong> {req.proposed_text}
                            </div>
                          )}
                          {req.error_message && (
                            <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                              {req.error_message}
                            </div>
                          )}

                          {canEdit && (
                            <div className="space-y-1.5 pt-1">
                              {req.status === "waiting_for_review" && (
                                <Input
                                  type="text"
                                  placeholder="Optional feedback..."
                                  value={aiFeedback[req.id] ?? ""}
                                  onChange={(e) =>
                                    setAiFeedback((prev) => ({ ...prev, [req.id]: e.target.value }))
                                  }
                                  className="w-full text-xs"
                                />
                              )}
                              <div className="flex flex-wrap gap-1.5">
                                {req.status === "running" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "deliver")}>
                                      Deliver Reply
                                    </Button>
                                    <Button variant="secondary" onClick={() => handleAIAction(req, "cancel")}>
                                      Cancel
                                    </Button>
                                  </>
                                )}
                                {(req.status === "failed" || req.status === "cancelled" || req.status === "running") && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "retry")}>
                                    Retry
                                  </Button>
                                )}
                                {req.status === "waiting_for_review" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "accept")}>
                                      Accept
                                    </Button>
                                    <Button variant="danger" onClick={() => handleAIAction(req, "reject")}>
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {req.status === "completed" && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "undo")}>
                                    Undo AI Change
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {aiRequests.length === 0 && (
                        <p className="text-center text-slate-400 py-6">
                          No AI rewrite requests yet. Click a paragraph and ask AI above.
                        </p>
                      )}
                    </div>
                  </>
                )}

                {aiSubTab === "context" && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-slate-500">
                      Case-specific instructions sent to the AI service. Toggling or deleting context invalidates pending proposals.
                    </p>
                    {aiContext.map((ctx) => (
                      <div key={ctx.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ctx.source_name}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleContext(ctx)}
                              className={`px-2 py-0.5 text-[10px] rounded-full border font-medium ${
                                ctx.allow_ai_send
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-red-50 text-red-700 border-red-200"
                              }`}
                            >
                              {ctx.allow_ai_send ? "AI Allowed" : "AI Blocked"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteContext(ctx.id)}
                              className="text-[11px] text-red-600 hover:underline"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600">{ctx.content}</p>
                      </div>
                    ))}
                    {canEdit && (
                      <form onSubmit={handleAddContext} className="p-3 rounded-lg border border-slate-200 bg-white space-y-2">
                        <div className="font-semibold text-slate-800">Add Case Context</div>
                        <Input
                          type="text"
                          placeholder="Source (e.g. Client call 22 June)"
                          value={newCtxSource}
                          onChange={(e) => setNewCtxSource(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-1.5">
                          <Input
                            type="text"
                            placeholder="Case instruction..."
                            value={newCtxContent}
                            onChange={(e) => setNewCtxContent(e.target.value)}
                            className="flex-1 text-xs"
                          />
                          <Button type="submit" variant="primary">Add</Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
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

            {rightTab === "ai" && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAiSubTab("rewrite")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "rewrite"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    AI Rewrite ({aiRequests.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab("context")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "context"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Case Context ({aiContext.length})
                  </button>
                </div>

                {aiMsg && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                    {aiMsg}
                  </div>
                )}

                {aiSubTab === "rewrite" && (
                  <>
                    {canEdit && (
                      <form onSubmit={handleAskAI} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                        <div className="font-semibold text-slate-800">Selected-Text AI Rewrite</div>
                        <div className="text-[11px] text-slate-500 bg-white p-2 rounded border border-slate-200">
                          {selectedParaId
                            ? `"${selectedParaText.slice(0, 110)}${selectedParaText.length > 110 ? "..." : ""}"`
                            : "Click inside any paragraph in the left editor first."}
                        </div>
                        <Input
                          type="text"
                          value={aiInstruction}
                          onChange={(e) => setAiInstruction(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-2">
                          <select
                            value={aiMode}
                            onChange={(e) => setAiMode(e.target.value as "normal" | "delayed" | "fail")}
                            className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                          >
                            <option value="normal">Normal Demo Reply</option>
                            <option value="delayed">Simulate Delayed Reply</option>
                            <option value="fail">Simulate Failure</option>
                          </select>
                          <Button
                            type="submit"
                            variant="primary"
                            disabled={!selectedParaId || !selectedParaText.trim()}
                            className="flex-1"
                          >
                            Ask AI Rewrite
                          </Button>
                        </div>
                      </form>
                    )}

                    <div className="space-y-2.5">
                      {aiRequests.map((req) => (
                        <div key={req.id} className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              Attempt #{req.attempt_number} • {req.progress}%
                            </span>
                            <Badge
                              tone={
                                req.status === "completed"
                                  ? "green"
                                  : req.status === "waiting_for_review"
                                  ? "blue"
                                  : req.status === "failed" || req.status === "stale"
                                  ? "red"
                                  : "amber"
                              }
                            >
                              {req.status}
                            </Badge>
                          </div>

                          <div className="text-[11px] text-slate-500">
                            Sources: {req.source_refs.join(", ")}
                          </div>

                          <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px]">
                            <strong>Old:</strong> {req.selected_text}
                          </div>
                          {req.proposed_text && (
                            <div className="p-2 rounded bg-emerald-50/70 border border-emerald-200 text-[11px]">
                              <strong>Proposed:</strong> {req.proposed_text}
                            </div>
                          )}
                          {req.error_message && (
                            <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                              {req.error_message}
                            </div>
                          )}

                          {canEdit && (
                            <div className="space-y-1.5 pt-1">
                              {req.status === "waiting_for_review" && (
                                <Input
                                  type="text"
                                  placeholder="Optional feedback..."
                                  value={aiFeedback[req.id] ?? ""}
                                  onChange={(e) =>
                                    setAiFeedback((prev) => ({ ...prev, [req.id]: e.target.value }))
                                  }
                                  className="w-full text-xs"
                                />
                              )}
                              <div className="flex flex-wrap gap-1.5">
                                {req.status === "running" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "deliver")}>
                                      Deliver Reply
                                    </Button>
                                    <Button variant="secondary" onClick={() => handleAIAction(req, "cancel")}>
                                      Cancel
                                    </Button>
                                  </>
                                )}
                                {(req.status === "failed" || req.status === "cancelled" || req.status === "running") && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "retry")}>
                                    Retry
                                  </Button>
                                )}
                                {req.status === "waiting_for_review" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "accept")}>
                                      Accept
                                    </Button>
                                    <Button variant="danger" onClick={() => handleAIAction(req, "reject")}>
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {req.status === "completed" && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "undo")}>
                                    Undo AI Change
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {aiRequests.length === 0 && (
                        <p className="text-center text-slate-400 py-6">
                          No AI rewrite requests yet. Click a paragraph and ask AI above.
                        </p>
                      )}
                    </div>
                  </>
                )}

                {aiSubTab === "context" && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-slate-500">
                      Case-specific instructions sent to the AI service. Toggling or deleting context invalidates pending proposals.
                    </p>
                    {aiContext.map((ctx) => (
                      <div key={ctx.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ctx.source_name}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleContext(ctx)}
                              className={`px-2 py-0.5 text-[10px] rounded-full border font-medium ${
                                ctx.allow_ai_send
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-red-50 text-red-700 border-red-200"
                              }`}
                            >
                              {ctx.allow_ai_send ? "AI Allowed" : "AI Blocked"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteContext(ctx.id)}
                              className="text-[11px] text-red-600 hover:underline"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600">{ctx.content}</p>
                      </div>
                    ))}
                    {canEdit && (
                      <form onSubmit={handleAddContext} className="p-3 rounded-lg border border-slate-200 bg-white space-y-2">
                        <div className="font-semibold text-slate-800">Add Case Context</div>
                        <Input
                          type="text"
                          placeholder="Source (e.g. Client call 22 June)"
                          value={newCtxSource}
                          onChange={(e) => setNewCtxSource(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-1.5">
                          <Input
                            type="text"
                            placeholder="Case instruction..."
                            value={newCtxContent}
                            onChange={(e) => setNewCtxContent(e.target.value)}
                            className="flex-1 text-xs"
                          />
                          <Button type="submit" variant="primary">Add</Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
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
                      className="text-left text-[11px] text-slate-700 font-medium hover:underline block"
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

            {rightTab === "ai" && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAiSubTab("rewrite")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "rewrite"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    AI Rewrite ({aiRequests.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab("context")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "context"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Case Context ({aiContext.length})
                  </button>
                </div>

                {aiMsg && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                    {aiMsg}
                  </div>
                )}

                {aiSubTab === "rewrite" && (
                  <>
                    {canEdit && (
                      <form onSubmit={handleAskAI} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                        <div className="font-semibold text-slate-800">Selected-Text AI Rewrite</div>
                        <div className="text-[11px] text-slate-500 bg-white p-2 rounded border border-slate-200">
                          {selectedParaId
                            ? `"${selectedParaText.slice(0, 110)}${selectedParaText.length > 110 ? "..." : ""}"`
                            : "Click inside any paragraph in the left editor first."}
                        </div>
                        <Input
                          type="text"
                          value={aiInstruction}
                          onChange={(e) => setAiInstruction(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-2">
                          <select
                            value={aiMode}
                            onChange={(e) => setAiMode(e.target.value as "normal" | "delayed" | "fail")}
                            className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                          >
                            <option value="normal">Normal Demo Reply</option>
                            <option value="delayed">Simulate Delayed Reply</option>
                            <option value="fail">Simulate Failure</option>
                          </select>
                          <Button
                            type="submit"
                            variant="primary"
                            disabled={!selectedParaId || !selectedParaText.trim()}
                            className="flex-1"
                          >
                            Ask AI Rewrite
                          </Button>
                        </div>
                      </form>
                    )}

                    <div className="space-y-2.5">
                      {aiRequests.map((req) => (
                        <div key={req.id} className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              Attempt #{req.attempt_number} • {req.progress}%
                            </span>
                            <Badge
                              tone={
                                req.status === "completed"
                                  ? "green"
                                  : req.status === "waiting_for_review"
                                  ? "blue"
                                  : req.status === "failed" || req.status === "stale"
                                  ? "red"
                                  : "amber"
                              }
                            >
                              {req.status}
                            </Badge>
                          </div>

                          <div className="text-[11px] text-slate-500">
                            Sources: {req.source_refs.join(", ")}
                          </div>

                          <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px]">
                            <strong>Old:</strong> {req.selected_text}
                          </div>
                          {req.proposed_text && (
                            <div className="p-2 rounded bg-emerald-50/70 border border-emerald-200 text-[11px]">
                              <strong>Proposed:</strong> {req.proposed_text}
                            </div>
                          )}
                          {req.error_message && (
                            <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                              {req.error_message}
                            </div>
                          )}

                          {canEdit && (
                            <div className="space-y-1.5 pt-1">
                              {req.status === "waiting_for_review" && (
                                <Input
                                  type="text"
                                  placeholder="Optional feedback..."
                                  value={aiFeedback[req.id] ?? ""}
                                  onChange={(e) =>
                                    setAiFeedback((prev) => ({ ...prev, [req.id]: e.target.value }))
                                  }
                                  className="w-full text-xs"
                                />
                              )}
                              <div className="flex flex-wrap gap-1.5">
                                {req.status === "running" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "deliver")}>
                                      Deliver Reply
                                    </Button>
                                    <Button variant="secondary" onClick={() => handleAIAction(req, "cancel")}>
                                      Cancel
                                    </Button>
                                  </>
                                )}
                                {(req.status === "failed" || req.status === "cancelled" || req.status === "running") && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "retry")}>
                                    Retry
                                  </Button>
                                )}
                                {req.status === "waiting_for_review" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "accept")}>
                                      Accept
                                    </Button>
                                    <Button variant="danger" onClick={() => handleAIAction(req, "reject")}>
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {req.status === "completed" && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "undo")}>
                                    Undo AI Change
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {aiRequests.length === 0 && (
                        <p className="text-center text-slate-400 py-6">
                          No AI rewrite requests yet. Click a paragraph and ask AI above.
                        </p>
                      )}
                    </div>
                  </>
                )}

                {aiSubTab === "context" && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-slate-500">
                      Case-specific instructions sent to the AI service. Toggling or deleting context invalidates pending proposals.
                    </p>
                    {aiContext.map((ctx) => (
                      <div key={ctx.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ctx.source_name}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleContext(ctx)}
                              className={`px-2 py-0.5 text-[10px] rounded-full border font-medium ${
                                ctx.allow_ai_send
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-red-50 text-red-700 border-red-200"
                              }`}
                            >
                              {ctx.allow_ai_send ? "AI Allowed" : "AI Blocked"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteContext(ctx.id)}
                              className="text-[11px] text-red-600 hover:underline"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600">{ctx.content}</p>
                      </div>
                    ))}
                    {canEdit && (
                      <form onSubmit={handleAddContext} className="p-3 rounded-lg border border-slate-200 bg-white space-y-2">
                        <div className="font-semibold text-slate-800">Add Case Context</div>
                        <Input
                          type="text"
                          placeholder="Source (e.g. Client call 22 June)"
                          value={newCtxSource}
                          onChange={(e) => setNewCtxSource(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-1.5">
                          <Input
                            type="text"
                            placeholder="Case instruction..."
                            value={newCtxContent}
                            onChange={(e) => setNewCtxContent(e.target.value)}
                            className="flex-1 text-xs"
                          />
                          <Button type="submit" variant="primary">Add</Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            {rightTab === "merge" && (
              <div className="space-y-4 text-xs">
                {mergeMsg && (
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800">
                    {mergeMsg}
                  </div>
                )}

                {canBranch && (
                  <form onSubmit={handleCreateBranch} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                    <div className="font-semibold text-slate-800">Create New Branch (from v{editorState.active_version.version_number})</div>
                    <div className="flex gap-2">
                      <Input
                        type="text"
                        placeholder="e.g. arjun-payment-terms"
                        value={newBranchName}
                        onChange={(e) => setNewBranchName(e.target.value)}
                        className="flex-1 text-xs"
                      />
                      <Button type="submit" variant="primary">+ Branch</Button>
                    </div>
                    {editorState.active_branch.name !== "main" && (
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-[11px] text-slate-500">
                          Active: <strong>{editorState.active_branch.name}</strong>
                        </span>
                        <Button
                          type="button"
                          variant="danger"
                          onClick={() => handleDeleteBranch(editorState.active_branch.id)}
                        >
                          Delete Branch
                        </Button>
                      </div>
                    )}
                  </form>
                )}

                {canBranch && editorState.branches.length >= 2 && (
                  <form onSubmit={handleCreateMr} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">Request Review &amp; Merge Preview</span>
                      <button
                        type="button"
                        onClick={() => token && loadAll(token, selectedBranchId)}
                        className="text-[11px] text-slate-600 hover:underline"
                      >
                        ↻ Refresh Branches
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={srcBranchId}
                        onChange={(e) => setSrcBranchId(e.target.value)}
                        className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        {editorState.branches.map((b) => (
                          <option key={b.id} value={b.id}>From: {b.name}</option>
                        ))}
                      </select>
                      <select
                        value={tgtBranchId}
                        onChange={(e) => setTgtBranchId(e.target.value)}
                        className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        {editorState.branches.map((b) => (
                          <option key={b.id} value={b.id}>Into: {b.name}</option>
                        ))}
                      </select>
                    </div>
                    <Button type="submit" variant="primary" className="w-full">
                      Compare &amp; Create Merge Preview
                    </Button>
                  </form>
                )}

                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">Merge Requests</div>
                  {mergeList.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => {
                        setSelectedMrId(m.id);
                        if (token) loadMrDetail(token, m.id);
                      }}
                      className={`w-full flex items-center justify-between p-2.5 rounded-lg border text-left ${
                        selectedMrId === m.id ? "border-slate-900 bg-slate-50" : "border-slate-200 bg-white"
                      }`}
                    >
                      <span className="font-medium text-slate-900">
                        {m.source_branch_name} → {m.target_branch_name}
                      </span>
                      <Badge
                        tone={
                          m.status === "merged" || m.status === "approved"
                            ? "green"
                            : "amber"
                        }
                      >
                        {m.status}
                      </Badge>
                    </button>
                  ))}
                </div>

                {mrDetail && (
                  <div className="p-3.5 rounded-lg border border-slate-300 bg-white space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        {mrDetail.source_branch_name} → {mrDetail.target_branch_name}
                      </span>
                      <Badge tone={mrDetail.status === "merged" || mrDetail.status === "approved" ? "green" : "amber"}>
                        {mrDetail.status}
                      </Badge>
                    </div>

                    {mrDetail.is_stale && mrDetail.status !== "merged" && (
                      <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 space-y-1.5">
                        <div>A branch changed after this preview. Refresh preview &amp; re-approve.</div>
                        <Button variant="secondary" onClick={() => handleMrAction("refresh-preview")}>
                          Refresh Preview
                        </Button>
                      </div>
                    )}

                    {mrDetail.conflicts.map((c) => (
                      <div key={c.id} className="p-2.5 rounded-lg bg-amber-50/60 border border-amber-200 space-y-2">
                        <div className="font-semibold text-amber-900">Conflict on clause</div>
                        <div className="text-[11px] bg-white p-2 rounded border border-slate-200">
                          <strong>{mrDetail.source_branch_name}:</strong> {c.source_text}
                        </div>
                        <div className="text-[11px] bg-white p-2 rounded border border-slate-200">
                          <strong>{mrDetail.target_branch_name}:</strong> {c.target_text}
                        </div>
                        {c.chosen_side ? (
                          <div className="text-[11px] text-emerald-800 font-medium">
                            Resolved ({c.chosen_side}): {c.resolution_reason}
                          </div>
                        ) : (
                          canEdit && (
                            <div className="space-y-1.5">
                              <Input
                                type="text"
                                placeholder="Reason for resolution..."
                                value={conflictReasons[c.id] ?? ""}
                                onChange={(e) =>
                                  setConflictReasons((prev) => ({ ...prev, [c.id]: e.target.value }))
                                }
                                className="w-full text-xs"
                              />
                              <div className="flex gap-2">
                                <Button variant="secondary" onClick={() => handleResolveConflict(c.id, "source")}>
                                  Keep {mrDetail.source_branch_name}
                                </Button>
                                <Button variant="secondary" onClick={() => handleResolveConflict(c.id, "target")}>
                                  Keep {mrDetail.target_branch_name}
                                </Button>
                              </div>
                            </div>
                          )
                        )}
                      </div>
                    ))}

                    {mrDetail.status !== "merged" && (
                      <div className="space-y-2 pt-2 border-t border-slate-200">
                        <Input
                          type="text"
                          placeholder="Review / approval note..."
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          {canComment && (
                            <Button variant="secondary" onClick={() => handleMrAction("request-changes")}>
                              Request Changes
                            </Button>
                          )}
                          {canApprove && (
                            <>
                              <Button variant="primary" onClick={() => handleMrAction("approve")}>
                                Approve (Partner)
                              </Button>
                              <Button variant="primary" onClick={() => handleMrAction("merge")}>
                                Merge Approved
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    {mrDetail.approval_history.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 space-y-1">
                        <div className="font-semibold text-slate-700">Approval History</div>
                        {mrDetail.approval_history.map((h) => (
                          <div key={h.id} className="flex items-center justify-between text-[11px] text-slate-600">
                            <span>{h.approved_by_name} ({h.combined_hash})</span>
                            <Badge tone={h.status === "approved" ? "green" : "gray"}>{h.status}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {rightTab === "ai" && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAiSubTab("rewrite")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "rewrite"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    AI Rewrite ({aiRequests.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab("context")}
                    className={`flex-1 py-1.5 rounded-md font-medium transition ${
                      aiSubTab === "context"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Case Context ({aiContext.length})
                  </button>
                </div>

                {aiMsg && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                    {aiMsg}
                  </div>
                )}

                {aiSubTab === "rewrite" && (
                  <>
                    {canEdit && (
                      <form onSubmit={handleAskAI} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                        <div className="font-semibold text-slate-800">Selected-Text AI Rewrite</div>
                        <div className="text-[11px] text-slate-500 bg-white p-2 rounded border border-slate-200">
                          {selectedParaId
                            ? `"${selectedParaText.slice(0, 110)}${selectedParaText.length > 110 ? "..." : ""}"`
                            : "Click inside any paragraph in the left editor first."}
                        </div>
                        <Input
                          type="text"
                          value={aiInstruction}
                          onChange={(e) => setAiInstruction(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-2">
                          <select
                            value={aiMode}
                            onChange={(e) => setAiMode(e.target.value as "normal" | "delayed" | "fail")}
                            className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                          >
                            <option value="normal">Normal Demo Reply</option>
                            <option value="delayed">Simulate Delayed Reply</option>
                            <option value="fail">Simulate Failure</option>
                          </select>
                          <Button
                            type="submit"
                            variant="primary"
                            disabled={!selectedParaId || !selectedParaText.trim()}
                            className="flex-1"
                          >
                            Ask AI Rewrite
                          </Button>
                        </div>
                      </form>
                    )}

                    <div className="space-y-2.5">
                      {aiRequests.map((req) => (
                        <div key={req.id} className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              Attempt #{req.attempt_number} • {req.progress}%
                            </span>
                            <Badge
                              tone={
                                req.status === "completed"
                                  ? "green"
                                  : req.status === "waiting_for_review"
                                  ? "blue"
                                  : req.status === "failed" || req.status === "stale"
                                  ? "red"
                                  : "amber"
                              }
                            >
                              {req.status}
                            </Badge>
                          </div>

                          <div className="text-[11px] text-slate-500">
                            Sources: {req.source_refs.join(", ")}
                          </div>

                          <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px]">
                            <strong>Old:</strong> {req.selected_text}
                          </div>
                          {req.proposed_text && (
                            <div className="p-2 rounded bg-emerald-50/70 border border-emerald-200 text-[11px]">
                              <strong>Proposed:</strong> {req.proposed_text}
                            </div>
                          )}
                          {req.error_message && (
                            <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                              {req.error_message}
                            </div>
                          )}

                          {canEdit && (
                            <div className="space-y-1.5 pt-1">
                              {req.status === "waiting_for_review" && (
                                <Input
                                  type="text"
                                  placeholder="Optional feedback..."
                                  value={aiFeedback[req.id] ?? ""}
                                  onChange={(e) =>
                                    setAiFeedback((prev) => ({ ...prev, [req.id]: e.target.value }))
                                  }
                                  className="w-full text-xs"
                                />
                              )}
                              <div className="flex flex-wrap gap-1.5">
                                {req.status === "running" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "deliver")}>
                                      Deliver Reply
                                    </Button>
                                    <Button variant="secondary" onClick={() => handleAIAction(req, "cancel")}>
                                      Cancel
                                    </Button>
                                  </>
                                )}
                                {(req.status === "failed" || req.status === "cancelled" || req.status === "running") && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "retry")}>
                                    Retry
                                  </Button>
                                )}
                                {req.status === "waiting_for_review" && (
                                  <>
                                    <Button variant="primary" onClick={() => handleAIAction(req, "accept")}>
                                      Accept
                                    </Button>
                                    <Button variant="danger" onClick={() => handleAIAction(req, "reject")}>
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {req.status === "completed" && (
                                  <Button variant="secondary" onClick={() => handleAIAction(req, "undo")}>
                                    Undo AI Change
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {aiRequests.length === 0 && (
                        <p className="text-center text-slate-400 py-6">
                          No AI rewrite requests yet. Click a paragraph and ask AI above.
                        </p>
                      )}
                    </div>
                  </>
                )}

                {aiSubTab === "context" && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-slate-500">
                      Case-specific instructions sent to the AI service. Toggling or deleting context invalidates pending proposals.
                    </p>
                    {aiContext.map((ctx) => (
                      <div key={ctx.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ctx.source_name}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleContext(ctx)}
                              className={`px-2 py-0.5 text-[10px] rounded-full border font-medium ${
                                ctx.allow_ai_send
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-red-50 text-red-700 border-red-200"
                              }`}
                            >
                              {ctx.allow_ai_send ? "AI Allowed" : "AI Blocked"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteContext(ctx.id)}
                              className="text-[11px] text-red-600 hover:underline"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600">{ctx.content}</p>
                      </div>
                    ))}
                    {canEdit && (
                      <form onSubmit={handleAddContext} className="p-3 rounded-lg border border-slate-200 bg-white space-y-2">
                        <div className="font-semibold text-slate-800">Add Case Context</div>
                        <Input
                          type="text"
                          placeholder="Source (e.g. Client call 22 June)"
                          value={newCtxSource}
                          onChange={(e) => setNewCtxSource(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex gap-1.5">
                          <Input
                            type="text"
                            placeholder="Case instruction..."
                            value={newCtxContent}
                            onChange={(e) => setNewCtxContent(e.target.value)}
                            className="flex-1 text-xs"
                          />
                          <Button type="submit" variant="primary">Add</Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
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

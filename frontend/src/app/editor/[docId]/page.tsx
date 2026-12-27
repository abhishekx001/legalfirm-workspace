"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Columns,
  GitBranch,
  History,
  Loader2,
  LogOut,
  Maximize2,
  RotateCcw,
  Sparkles,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import TipTapEditor from "../../../components/TipTapEditor";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DiffViewer,
  Drawer,
  DropdownMenu,
  EmptyState,
  Input,
  RoleBadge,
  Skeleton,
  SourceChip,
  StatusPill,
  Stepper,
  Tabs,
  Tooltip,
} from "../../../components/ui";
import { apiFetch, CaseOverview, DocumentItem, fetchAuthorizedBlob, UserInfo } from "../../../lib/api";
import { avatarColor, formatFullTime, getInitials, relativeTime } from "../../../lib/humanize";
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
  branches: { id: string; name: string; base_version_id: string | null; head_version_id: string | null }[];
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
    author_id: string;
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
  corrected_at?: string | null;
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
  source_version_id: string;
  target_version_id: string;
  status: string;
  review_note: string;
  is_stale: boolean;
  approved_by_name: string | null;
  combined_hash: string;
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
  const router = useRouter();
  const docId = params.docId;

  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserInfo | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [caseOverview, setCaseOverview] = useState<CaseOverview | null>(null);
  const [findings, setFindings] = useState<ReviewFindingItem[]>([]);

  const [rightTab, setRightTab] = useState<"source" | "comments" | "review" | "ai" | "merge">("comments");
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [fullView, setFullView] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const [sourceDocId, setSourceDocId] = useState<string>("");
  const [sourcePreview, setSourcePreview] = useState<{ blobUrl: string | null; text: string | null } | null>(null);

  const [selectedParaId, setSelectedParaId] = useState<string | null>(null);
  const [selectedParaText, setSelectedParaText] = useState<string>("");
  const [commentBody, setCommentBody] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const [correctionDrafts, setCorrectionDrafts] = useState<Record<string, string>>({});

  // Branches & Merge
  const [newBranchName, setNewBranchName] = useState("");
  const [mergeList, setMergeList] = useState<MergeRequestSummary[]>([]);
  const [selectedMrId, setSelectedMrId] = useState<string | null>(null);
  const [mrDetail, setMrDetail] = useState<MergeRequestDetail | null>(null);
  const [srcBranchId, setSrcBranchId] = useState("");
  const [tgtBranchId, setTgtBranchId] = useState("");
  const [conflictReasons, setConflictReasons] = useState<Record<string, string>>({});
  const [customConflictText, setCustomConflictText] = useState<Record<string, string>>({});
  const [reviewNote, setReviewNote] = useState("");
  const [busyMrAction, setBusyMrAction] = useState<string | null>(null);

  // AI Assistant
  const [aiSubTab, setAiSubTab] = useState<"rewrite" | "context">("rewrite");
  const [aiRequests, setAiRequests] = useState<AIRequestItem[]>([]);
  const [aiContext, setAiContext] = useState<CaseContextItem[]>([]);
  const [aiInstruction, setAiInstruction] = useState("Make this clause clearer without changing amounts.");
  const [aiMode, setAiMode] = useState<"normal" | "delayed" | "fail">("normal");
  const [aiFeedback, setAiFeedback] = useState<Record<string, string>>({});
  const [newCtxSource, setNewCtxSource] = useState("");
  const [newCtxContent, setNewCtxContent] = useState("");
  const [showEarlierAi, setShowEarlierAi] = useState(false);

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

      if (sourceDocId && ov.documents.length > 0 && !ov.documents.some((d) => d.id === sourceDocId)) {
        setSourceDocId("");
      }
    },
    [docId, sourceDocId]
  );

  const loadMrDetail = useCallback(async (authToken: string, mrId: string) => {
    try {
      const det = await apiFetch<MergeRequestDetail>(`/api/merge-requests/${mrId}`, authToken);
      setMrDetail(det);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not load review");
    }
  }, []);

  useEffect(() => {
    const saved = window.sessionStorage.getItem("vaidh_token");
    const savedUser = window.sessionStorage.getItem("vaidh_user");
    if (savedUser) setCurrentUser(JSON.parse(savedUser));
    if (!saved) {
      setError("Please sign in on the workspace page first.");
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
          if (!cancelled) setSourcePreview({ blobUrl: URL.createObjectURL(blob), text: null });
        } else {
          const meta = await apiFetch<{ extracted_text: string }>(`/api/documents/${targetDoc.id}`, token);
          if (!cancelled) setSourcePreview({ blobUrl: null, text: meta.extracted_text });
        }
      } catch (e: unknown) {
        if (!cancelled) toast.error(e instanceof Error ? e.message : "Could not load source");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [token, caseOverview, sourceDocId]);

  async function handleSaveVersion(json: Record<string, unknown>, note: string) {
    if (!token || !editorState) return;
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
      toast.success("Permanent version saved");
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    }
  }

  async function handleCreateBranch(e: React.FormEvent, fromVersionId?: string) {
    e.preventDefault();
    if (!token || !editorState || !newBranchName.trim()) return;
    try {
      const br = await apiFetch<{ id: string }>(`/api/documents/${docId}/branches`, token, {
        method: "POST",
        body: JSON.stringify({
          name: newBranchName.trim(),
          from_version_id: fromVersionId || editorState.active_version.id,
        }),
      });
      toast.success(`Branch "${newBranchName.trim()}" created`);
      setNewBranchName("");
      setHistoryOpen(false);
      await loadAll(token, br.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not create branch");
    }
  }

  async function handleDeleteBranch(branchId: string) {
    if (!token || !editorState) return;
    try {
      await apiFetch(`/api/documents/${docId}/branches/${branchId}`, token, { method: "DELETE" });
      toast.success("Branch deleted");
      await loadAll(token);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not delete branch");
    }
  }

  async function handleRestoreVersion(targetVersionId?: string) {
    if (!token || !editorState) return;
    try {
      await apiFetch(`/api/documents/${docId}/branches/${editorState.active_branch.id}/restore`, token, {
        method: "POST",
        body: JSON.stringify({ version_id: targetVersionId || editorState.active_version.id }),
      });
      toast.success("Restored as a new version");
      setHistoryOpen(false);
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Restore failed");
    }
  }

  async function handleCreateMr(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !srcBranchId || !tgtBranchId) return;
    try {
      const res = await apiFetch<{ id: string }>(`/api/documents/${docId}/merge-requests`, token, {
        method: "POST",
        body: JSON.stringify({ source_branch_id: srcBranchId, target_branch_id: tgtBranchId }),
      });
      toast.success("Merge preview created");
      await loadAll(token, selectedBranchId);
      setSelectedMrId(res.id);
      await loadMrDetail(token, res.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not create merge request");
    }
  }

  async function handleResolveConflict(
    conflictId: string,
    side: "source" | "target" | "custom"
  ) {
    if (!token || !selectedMrId) return;
    const reason = conflictReasons[conflictId]?.trim();
    if (!reason) {
      toast.error("Please enter a reason for resolving this conflict.");
      return;
    }
    try {
      await apiFetch(`/api/merge-requests/${selectedMrId}/conflicts/${conflictId}/resolve`, token, {
        method: "POST",
        body: JSON.stringify({
          chosen_side: side,
          chosen_text: side === "custom" ? customConflictText[conflictId] || "" : undefined,
          resolution_reason: reason,
        }),
      });
      toast.success("Conflict resolved");
      await loadMrDetail(token, selectedMrId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not resolve conflict");
    }
  }

  async function handleMrAction(action: "approve" | "merge" | "refresh-preview" | "request-changes") {
    if (!token || !selectedMrId) return;
    setBusyMrAction(action);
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
      toast.success(
        action === "merge"
          ? "Merged cleanly into target branch"
          : action === "approve"
          ? "Partner approval recorded"
          : "Review updated"
      );
      await loadMrDetail(token, selectedMrId);
      await loadAll(token, selectedBranchId);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : `Action ${action} failed`;
      toast.error(action === "merge" ? `Merge failed — nothing was saved (${msg})` : msg);
      await loadMrDetail(token, selectedMrId);
    } finally {
      setBusyMrAction(null);
    }
  }

  async function handleAskAI(e: React.FormEvent, overrideText?: string, overrideParaId?: string) {
    e.preventDefault();
    const paraId = overrideParaId || selectedParaId;
    const text = overrideText || selectedParaText;
    if (!token || !editorState || !paraId || !text.trim()) return;
    try {
      await apiFetch(`/api/documents/${docId}/ai-requests`, token, {
        method: "POST",
        body: JSON.stringify({
          branch_id: editorState.active_branch.id,
          paragraph_id: paraId,
          selected_text: text,
          instruction: aiInstruction,
          simulate_mode: aiMode,
        }),
      });
      toast.success("AI rewrite requested");
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "AI request failed");
    }
  }

  async function handleAIAction(
    req: AIRequestItem,
    action: "deliver" | "cancel" | "retry" | "accept" | "reject" | "undo"
  ) {
    if (!token || !editorState) return;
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
        toast.warning(res.reason);
      } else {
        toast.success(`AI ${action} complete`);
      }
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : `AI ${action} failed`);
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
    toast.success("Case context added");
    await loadAll(token, editorState.active_branch.id);
  }

  async function handleToggleContext(item: CaseContextItem) {
    if (!token || !editorState) return;
    await apiFetch(`/api/ai-context/${item.id}`, token, {
      method: "PATCH",
      body: JSON.stringify({ allow_ai_send: !item.allow_ai_send }),
    });
    toast.success(item.allow_ai_send ? "AI access blocked for this item" : "AI access allowed");
    await loadAll(token, editorState.active_branch.id);
  }

  async function handleDeleteContext(itemId: string) {
    if (!token || !editorState) return;
    await apiFetch(`/api/ai-context/${itemId}`, token, { method: "DELETE" });
    toast.success("Context item removed");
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
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !editorState || !selectedParaId || !commentBody.trim()) return;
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
      toast.success("Comment added");
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Comment failed");
    }
  }

  async function handleToggleComment(commentId: string, nextStatus: "open" | "resolved") {
    if (!token || !editorState) return;
    await apiFetch(`/api/comments/${commentId}`, token, {
      method: "PATCH",
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadAll(token, editorState.active_branch.id);
  }

  async function handleEditComment(commentId: string) {
    if (!token || !editorState || !editingCommentBody.trim()) return;
    try {
      await apiFetch(`/api/comments/${commentId}`, token, {
        method: "PATCH",
        body: JSON.stringify({ body: editingCommentBody.trim() }),
      });
      setEditingCommentId(null);
      setEditingCommentBody("");
      toast.success("Comment updated");
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to update comment");
    }
  }

  async function handleDeleteComment(commentId: string) {
    if (!token || !editorState) return;
    try {
      await apiFetch(`/api/comments/${commentId}`, token, {
        method: "DELETE",
      });
      if (editingCommentId === commentId) {
        setEditingCommentId(null);
        setEditingCommentBody("");
      }
      toast.success("Comment deleted");
      await loadAll(token, editorState.active_branch.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to delete comment");
    }
  }

  async function handleSaveCorrection(findingId: string) {
    if (!token || !editorState) return;
    const val = correctionDrafts[findingId];
    if (!val?.trim()) return;
    await apiFetch(`/api/review-findings/${findingId}`, token, {
      method: "PATCH",
      body: JSON.stringify({ lawyer_correction: val.trim() }),
    });
    toast.success("Lawyer correction saved (not partner approval)");
    await loadAll(token, editorState.active_branch.id);
  }

  // Group findings by field_name to detect disagreement accurately
  const fieldDisagreement = useMemo(() => {
    const map: Record<string, boolean> = {};
    const grouped: Record<string, Set<string>> = {};
    for (const f of findings) {
      grouped[f.field_name] = grouped[f.field_name] || new Set();
      grouped[f.field_name].add(f.extracted_value);
    }
    for (const [k, vals] of Object.entries(grouped)) {
      map[k] = vals.size > 1;
    }
    return map;
  }, [findings]);

  // Split AI requests into active/latest vs earlier/superseded
  const { primaryAiReqs, earlierAiReqs } = useMemo(() => {
    const primary: AIRequestItem[] = [];
    const earlier: AIRequestItem[] = [];
    aiRequests.forEach((r, idx) => {
      if (idx < 3 || r.status === "waiting_for_review" || r.status === "running") {
        primary.push(r);
      } else {
        earlier.push(r);
      }
    });
    return { primaryAiReqs: primary, earlierAiReqs: earlier };
  }, [aiRequests]);

  if (error && !editorState) {
    return (
      <main className="min-h-screen bg-slate-50 p-8 flex items-center justify-center">
        <Card className="p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm text-red-700">{error}</p>
          <Link
            href="/"
            className="inline-block px-4 py-2 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg"
          >
            Back to Workspace
          </Link>
        </Card>
      </main>
    );
  }

  if (!editorState) {
    return (
      <div className="min-h-screen bg-slate-50 p-6 space-y-4">
        <Skeleton className="h-12 w-full" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Skeleton className="lg:col-span-7 h-[600px]" />
          <Skeleton className="lg:col-span-5 h-[600px]" />
        </div>
      </div>
    );
  }

  const canEdit = caseOverview?.case.permissions.includes("edit") ?? false;
  const canComment = caseOverview?.case.permissions.includes("comment") ?? false;
  const canApprove = caseOverview?.case.permissions.includes("approve") ?? false;
  const canBranch = caseOverview?.case.permissions.includes("branch") ?? false;

  function handleSignOut() {
    window.sessionStorage.removeItem("vaidh_token");
    window.sessionStorage.removeItem("vaidh_user");
    router.push("/");
  }

  const syncLabel =
    collab.syncStatus === "revoked"
      ? "Access removed"
      : collab.syncStatus === "offline"
      ? `Offline - ${collab.offlineChanges} changes waiting`
      : collab.syncStatus === "saving"
      ? "Saving..."
      : "All changes saved";

  const otherPeers = collab.peers.filter((p) => p.user_id !== currentUser?.id);

  const mergeStepIdx = !mrDetail
    ? 0
    : mrDetail.status === "merged"
    ? 5
    : mrDetail.status === "approved"
    ? 4
    : mrDetail.conflicts.some((c) => !c.chosen_side)
    ? 1
    : 3;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Slim Header */}
      <header className="h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3 shrink-0">
        {/* Left: Back arrow, Doc name, Branch dropdown, Source list right after Branch, Sync pill */}
        <div className="flex items-center gap-2.5 min-w-0">
          <Tooltip text="Back to dashboard">
            <Link
              href="/"
              aria-label="Back to workspace"
              className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </Tooltip>

          <h1 className="font-semibold text-sm text-slate-900 truncate max-w-[180px] sm:max-w-[240px]">
            {editorState.document.title}
          </h1>

          <select
            aria-label="Switch branch"
            value={editorState.active_branch.id}
            onChange={(e) => token && loadAll(token, e.target.value)}
            className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg bg-slate-50 text-slate-800 font-medium"
          >
            {editorState.branches.map((b) => (
              <option key={b.id} value={b.id}>
                Branch: {b.name}
              </option>
            ))}
          </select>

          {/* Source list item right after branch */}
          <select
            aria-label="Open source file"
            value={sourceDocId}
            onChange={(e) => {
              const id = e.target.value;
              setSourceDocId(id);
              if (id) {
                setRightTab("source");
                setFullView(false);
              }
            }}
            className="hidden md:block px-2.5 py-1 text-xs border border-slate-300 rounded-lg bg-slate-50 text-slate-700 max-w-[180px]"
          >
            <option value="">Sources...</option>
            {caseOverview?.documents.map((d: DocumentItem) => (
              <option key={d.id} value={d.id}>
                {d.title} (v{d.source_revision})
              </option>
            ))}
          </select>

          <StatusPill status={collab.syncStatus} label={syncLabel} />
        </div>

        {/* Right: Other online peers, Full/Split toggle, History, Profile (Name + Email + Role), ... menu */}
        <div className="flex items-center gap-2 shrink-0">
          {otherPeers.length > 0 && (
            <div className="hidden sm:flex items-center -space-x-1.5 mr-1">
              {otherPeers.slice(0, 3).map((p) => (
                <Tooltip key={p.user_id} text={`${p.name} (online)`}>
                  <span
                    className={`w-7 h-7 rounded-full border-2 border-white text-white text-[10px] font-semibold flex items-center justify-center ${avatarColor(
                      p.user_id
                    )}`}
                  >
                    {getInitials(p.name)}
                  </span>
                </Tooltip>
              ))}
            </div>
          )}

          <Tooltip text={fullView ? "Split screen view" : "Full-view editor"}>
            <button
              type="button"
              aria-label={fullView ? "Switch to split view" : "Switch to full view"}
              onClick={() => setFullView((v) => !v)}
              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            >
              {fullView ? <Columns className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </Tooltip>

          <Button variant="secondary" onClick={() => setHistoryOpen(true)}>
            <History className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">History</span> ({editorState.versions.length})
          </Button>

          {/* Profile with Name, Email & Role */}
          {currentUser && (
            <div className="relative">
              <button
                type="button"
                aria-label="User profile"
                onClick={() => setProfileMenuOpen((v) => !v)}
                className="flex items-center gap-2 px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
              >
                <span
                  className={`w-6 h-6 rounded-full text-white text-[10px] font-semibold flex items-center justify-center ${avatarColor(
                    currentUser.id
                  )}`}
                >
                  {getInitials(currentUser.name)}
                </span>
                <div className="hidden xl:flex flex-col items-start text-left leading-tight">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-900">
                      {currentUser.name}
                    </span>
                    <RoleBadge role={caseOverview?.case.my_role || currentUser.firm_role} />
                  </div>
                  <span className="text-[10px] text-slate-400">
                    {currentUser.email}
                  </span>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-60 bg-white border border-slate-200 rounded-lg shadow-lg z-50 p-3 space-y-2 text-xs">
                  <div className="pb-2 border-b border-slate-100 space-y-0.5">
                    <div className="font-semibold text-slate-900">
                      {currentUser.name}
                    </div>
                    <div className="text-slate-500">{currentUser.email}</div>
                    <div className="pt-1">
                      <RoleBadge role={caseOverview?.case.my_role || currentUser.firm_role} />
                    </div>
                  </div>
                  <Link
                    href="/"
                    onClick={() => setProfileMenuOpen(false)}
                    className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-slate-700 hover:bg-slate-100"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to dashboard
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-red-600 hover:bg-red-50 text-left"
                  >
                    <LogOut className="w-3.5 h-3.5" /> Sign out
                  </button>
                </div>
              )}
            </div>
          )}

          <DropdownMenu
            items={[
              { label: "Export DOCX", onClick: handleExportDocx },
              {
                label: "Restore this version as new",
                disabled: !canEdit,
                onClick: () => handleRestoreVersion(),
              },
              {
                label: demoOpen ? "Hide Demo tools" : "Demo tools",
                onClick: () => setDemoOpen((v) => !v),
              },
              {
                label: "Delete active branch",
                danger: true,
                disabled: !canBranch || editorState.active_branch.name === "main",
                onClick: () => handleDeleteBranch(editorState.active_branch.id),
              },
            ]}
          />
        </div>
      </header>

      {/* Split / Full-View Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 p-4 min-h-0">
        {/* Left: Collaborative Editor */}
        <div className={fullView ? "lg:col-span-12 h-[calc(100vh-5.5rem)]" : "lg:col-span-7 h-[calc(100vh-5.5rem)]"}>
          <TipTapEditor
            ydoc={collab.ydoc}
            readyForSeed={collab.readyForSeed}
            contentJson={editorState.active_version.content_json}
            editable={canEdit}
            canComment={canComment}
            peers={collab.peers}
            remoteCursors={collab.remoteCursors}
            onRegisterCursorListener={collab.registerCursorListener}
            onSendAwareness={collab.sendAwareness}
            syncStatus={collab.syncStatus}
            isOfflineSimulated={collab.isOfflineSimulated}
            revokedDetail={collab.revokedDetail}
            onSaveVersion={handleSaveVersion}
            onSelectParagraph={(pid, txt) => {
              setSelectedParaId(pid);
              setSelectedParaText(txt);
            }}
            branchName={editorState.active_branch.name}
            versionNumber={editorState.active_version.version_number}
            onOpenCommentsTab={() => {
              setFullView(false);
              setRightTab("comments");
            }}
            onOpenAiTab={() => {
              setFullView(false);
              setRightTab("ai");
            }}
          />
        </div>

        {/* Right Panel (hidden in Full-View mode) */}
        {!fullView && (
        <Card className="lg:col-span-5 flex flex-col overflow-hidden h-[calc(100vh-5.5rem)]">
          <div className="px-3 pt-1 bg-white">
            <Tabs
              value={rightTab}
              onChange={(id) => {
                setRightTab(id as typeof rightTab);
                if (id === "merge" && token) loadAll(token, selectedBranchId);
              }}
              items={[
                { id: "comments", label: "Comments", count: editorState.comments.length },
                { id: "review", label: "Key terms", count: findings.length },
                { id: "ai", label: "AI", count: aiRequests.length },
                { id: "merge", label: "Branches", count: mergeList.length },
                { id: "source", label: "Source" },
              ]}
            />
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {/* SOURCE TAB */}
            {rightTab === "source" && (
              <div className="space-y-3 h-full flex flex-col">
                {!sourceDocId ? (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-500">
                      Select a case file below to view its original content.
                    </p>
                    <div className="space-y-1.5">
                      {caseOverview?.documents.map((d: DocumentItem) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => setSourceDocId(d.id)}
                          className="w-full text-left px-3 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-between gap-2 text-xs transition"
                        >
                          <span className="font-medium text-slate-900 truncate">{d.title}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {d.is_archived && <Badge tone="amber">Older version</Badge>}
                            <Badge tone="gray">v{d.source_revision}</Badge>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 border border-slate-200 rounded-lg overflow-hidden bg-slate-50 p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between px-2.5 py-1.5 bg-white rounded-md border border-slate-200 text-[11px] text-slate-600">
                      <button
                        type="button"
                        onClick={() => setSourceDocId("")}
                        className="text-slate-700 font-medium hover:underline"
                      >
                        ← All sources
                      </button>
                      {sourcePreview?.blobUrl && (
                        <a
                          href={sourcePreview.blobUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-slate-800 font-medium hover:underline"
                        >
                          Pop out ↗
                        </a>
                      )}
                    </div>
                    {sourcePreview?.blobUrl ? (
                      <iframe
                        src={`${sourcePreview.blobUrl}#toolbar=0&navpanes=0&view=FitH`}
                        className="w-full h-[520px] border border-slate-200 rounded-md bg-white"
                      />
                    ) : (
                      <div className="bg-white rounded-md border border-slate-200 p-4 h-full overflow-y-auto">
                        <pre className="whitespace-pre-wrap text-xs text-slate-800 doc-serif leading-relaxed">
                          {sourcePreview?.text || "Loading source..."}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* COMMENTS TAB */}
            {rightTab === "comments" && (
              <div className="space-y-4">
                {canComment && (
                  <form
                    onSubmit={handleAddComment}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
                  >
                    <div className="text-[11px] text-slate-500">
                      {selectedParaId
                        ? `Commenting on: "${selectedParaText.slice(0, 70)}..."`
                        : "Click inside any paragraph in the editor to attach a comment."}
                    </div>
                    <textarea
                      rows={2}
                      placeholder="Write a review comment..."
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={!selectedParaId || !commentBody.trim()}
                    >
                      Add comment
                    </Button>
                  </form>
                )}

                <div className="space-y-2.5">
                  {editorState.comments.map((c) => {
                    const isAuthor = Boolean(currentUser && c.author_id === currentUser.id);
                    const isEditing = editingCommentId === c.id;
                    return (
                      <div
                        key={c.id}
                        className={`p-3 rounded-lg border text-xs space-y-2 ${
                          c.location_status === "unresolved"
                            ? "bg-amber-50/60 border-amber-200"
                            : "bg-white border-slate-200"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{c.author_name}</span>
                            <StatusPill status={c.status} />
                          </div>
                          <div className="flex items-center gap-1.5">
                            {c.location_status === "unresolved" && (
                              <Badge tone="amber">Location unresolved</Badge>
                            )}
                            {isAuthor && canComment && !isEditing && (
                              <>
                                <Button
                                  variant="secondary"
                                  onClick={() => {
                                    setEditingCommentId(c.id);
                                    setEditingCommentBody(c.body);
                                  }}
                                >
                                  Edit
                                </Button>
                                <Button
                                  variant="danger"
                                  onClick={() => handleDeleteComment(c.id)}
                                >
                                  Delete
                                </Button>
                              </>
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
                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900"
                              rows={2}
                              value={editingCommentBody}
                              onChange={(e) => setEditingCommentBody(e.target.value)}
                            />
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setEditingCommentId(null);
                                  setEditingCommentBody("");
                                }}
                              >
                                Cancel
                              </Button>
                              <Button
                                variant="primary"
                                onClick={() => handleEditComment(c.id)}
                                disabled={!editingCommentBody.trim()}
                              >
                                Save
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-slate-800">{c.body}</p>
                        )}
                      </div>
                    );
                  })}
                  {editorState.comments.length === 0 && (
                    <EmptyState
                      title="No comments yet"
                      description="Select a paragraph in the editor to start a threaded review comment."
                    />
                  )}
                </div>
              </div>
            )}

            {/* KEY TERMS TAB (renamed from Review Table) */}
            {rightTab === "review" && (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Extracted key terms linked to their original sources. Missing notice periods
                  appear as <strong>Unknown</strong>.
                </p>
                {findings.map((f) => {
                  const isMissing = f.extracted_value === "Unknown";
                  const disagrees = fieldDisagreement[f.field_name];
                  const inputType =
                    f.field_name === "effective_date"
                      ? "date"
                      : f.field_name === "notice_period"
                      ? "number"
                      : "text";
                  return (
                    <Card key={f.id} className="p-3.5 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 capitalize">
                          {f.field_name.replace("_", " ")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {isMissing ? (
                            <Badge tone="gray">Unknown</Badge>
                          ) : disagrees ? (
                            <Badge tone="amber">Different values - needs review</Badge>
                          ) : (
                            <Badge tone="green">Consistent</Badge>
                          )}
                        </div>
                      </div>

                      <div className="text-sm font-bold text-slate-900">{f.extracted_value}</div>

                      <SourceChip
                        label={f.source_label}
                        availability={f.source_availability}
                        onClick={() => {
                          setSourceDocId(f.source_document_id);
                          setRightTab("source");
                        }}
                      />
                      <div className="text-[11px] text-slate-500 italic">“{f.source_quote}”</div>

                      {f.lawyer_correction && (
                        <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 space-y-1">
                          <div className="flex items-center justify-between">
                            <Badge tone="blue">Lawyer correction</Badge>
                            <span className="text-[10px] text-blue-700">
                              {f.corrected_by_name}
                              {f.corrected_at ? ` • ${relativeTime(f.corrected_at)}` : ""}
                            </span>
                          </div>
                          <div className="font-semibold text-blue-950">{f.lawyer_correction}</div>
                        </div>
                      )}

                      {canComment && (
                        <div className="flex gap-1.5 pt-1">
                          <Input
                            type={inputType}
                            placeholder={
                              f.field_name === "liability_cap"
                                ? "INR 4,000,000"
                                : f.field_name === "notice_period"
                                ? "Days (e.g. 30)"
                                : "Correction..."
                            }
                            value={correctionDrafts[f.id] ?? ""}
                            onChange={(e) =>
                              setCorrectionDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))
                            }
                            className="flex-1 text-xs"
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => handleSaveCorrection(f.id)}
                          >
                            Save correction
                          </Button>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}

            {/* AI TAB */}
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

                {aiSubTab === "rewrite" && (
                  <div className="space-y-3">
                    {canEdit && (
                      <form
                        onSubmit={(e) => handleAskAI(e)}
                        className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5"
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                          <Sparkles className="w-3.5 h-3.5 text-slate-700" />
                          Selected-Text Rewrite
                        </div>
                        <div className="text-[11px] text-slate-600 bg-white p-2 rounded border border-slate-200">
                          {selectedParaId
                            ? `"${selectedParaText.slice(0, 110)}${
                                selectedParaText.length > 110 ? "..." : ""
                              }"`
                            : "Click inside a paragraph in the editor first."}
                        </div>
                        <Input
                          type="text"
                          value={aiInstruction}
                          onChange={(e) => setAiInstruction(e.target.value)}
                          className="w-full text-xs"
                        />
                        <Button
                          type="submit"
                          variant="primary"
                          disabled={!selectedParaId || !selectedParaText.trim()}
                          className="w-full"
                        >
                          Ask AI to rewrite
                        </Button>
                      </form>
                    )}

                    {primaryAiReqs.map((req) => {
                      const stepIdx =
                        req.status === "queued"
                          ? 0
                          : req.status === "running"
                          ? 1
                          : req.status === "waiting_for_review"
                          ? 2
                          : 3;
                      return (
                        <Card key={req.id} className="p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-800">
                              Attempt #{req.attempt_number}
                            </span>
                            <StatusPill status={req.status} />
                          </div>

                          <Stepper
                            steps={["Queued", "Running", "Review", "Done"]}
                            activeIndex={stepIdx}
                          />

                          {req.status === "running" && (
                            <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                              <div
                                className="bg-[#1c1c1d] h-1.5 transition-all"
                                style={{ width: `${req.progress}%` }}
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap gap-1">
                            {req.source_refs.map((ref) => (
                              <SourceChip key={ref} label={ref} />
                            ))}
                          </div>

                          {req.status === "stale" && (
                            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 space-y-2">
                              <div className="flex items-center gap-1.5 font-medium">
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                                The document changed since this request.
                              </div>
                              {canEdit && (
                                <Button
                                  variant="secondary"
                                  onClick={(e) =>
                                    handleAskAI(e, req.selected_text, req.paragraph_id)
                                  }
                                >
                                  Create fresh proposal
                                </Button>
                              )}
                            </div>
                          )}

                          {req.proposed_text ? (
                            <DiffViewer oldText={req.selected_text} newText={req.proposed_text} />
                          ) : (
                            <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                              <strong>Selected:</strong> {req.selected_text}
                            </div>
                          )}

                          {req.error_message && req.status !== "stale" && (
                            <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-red-700">
                              Could not complete this request. Click Retry to run a fresh attempt.
                            </div>
                          )}

                          {canEdit && (
                            <div className="space-y-2 pt-1">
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
                                    <Button
                                      variant="primary"
                                      onClick={() => handleAIAction(req, "deliver")}
                                    >
                                      Deliver Reply
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      onClick={() => handleAIAction(req, "cancel")}
                                    >
                                      Cancel
                                    </Button>
                                  </>
                                )}
                                {(req.status === "failed" ||
                                  req.status === "cancelled" ||
                                  req.status === "running") && (
                                  <Button
                                    variant="secondary"
                                    onClick={() => handleAIAction(req, "retry")}
                                  >
                                    Retry
                                  </Button>
                                )}
                                {req.status === "waiting_for_review" && (
                                  <>
                                    <Button
                                      variant="primary"
                                      onClick={() => handleAIAction(req, "accept")}
                                    >
                                      Accept
                                    </Button>
                                    <Button
                                      variant="danger"
                                      onClick={() => handleAIAction(req, "reject")}
                                    >
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {req.status === "completed" && (
                                  <Button
                                    variant="secondary"
                                    onClick={() => handleAIAction(req, "undo")}
                                  >
                                    <RotateCcw className="w-3 h-3" /> Undo
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                        </Card>
                      );
                    })}

                    {earlierAiReqs.length > 0 && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowEarlierAi((v) => !v)}
                          className="text-xs font-medium text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
                        >
                          {showEarlierAi ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          Earlier attempts ({earlierAiReqs.length})
                        </button>
                        {showEarlierAi && (
                          <div className="mt-2 space-y-2">
                            {earlierAiReqs.map((r) => (
                              <div
                                key={r.id}
                                className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between"
                              >
                                <span className="truncate max-w-[200px] text-slate-600">
                                  Attempt #{r.attempt_number}: {r.selected_text}
                                </span>
                                <StatusPill status={r.status} />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {aiRequests.length === 0 && (
                      <EmptyState
                        icon={<Sparkles className="w-5 h-5" />}
                        title="No AI suggestions yet"
                        description="Click a paragraph in the editor and ask AI to rewrite it."
                      />
                    )}
                  </div>
                )}

                {aiSubTab === "context" && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-slate-500">
                      Case-specific instructions. Removing or blocking context invalidates pending
                      proposals.
                    </p>
                    {aiContext.map((ctx) => (
                      <Card key={ctx.id} className="p-3 space-y-1.5">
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
                      </Card>
                    ))}
                    {canEdit && (
                      <form onSubmit={handleAddContext} className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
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
                          <Button type="submit" variant="primary">
                            Add
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* BRANCHES & MERGE WIZARD TAB */}
            {rightTab === "merge" && (
              <div className="space-y-4 text-xs">
                {canBranch && (
                  <form
                    onSubmit={(e) => handleCreateBranch(e)}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
                  >
                    <div className="font-semibold text-slate-800">
                      New Branch (from v{editorState.active_version.version_number})
                    </div>
                    <div className="flex gap-2">
                      <Input
                        type="text"
                        placeholder="e.g. arjun-payment-terms"
                        value={newBranchName}
                        onChange={(e) => setNewBranchName(e.target.value)}
                        className="flex-1 text-xs"
                      />
                      <Button type="submit" variant="primary">
                        <GitBranch className="w-3.5 h-3.5" /> Create
                      </Button>
                    </div>
                  </form>
                )}

                {canBranch && editorState.branches.length >= 2 && (
                  <form
                    onSubmit={handleCreateMr}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">Start Review &amp; Merge</span>
                      <button
                        type="button"
                        onClick={() => token && loadAll(token, selectedBranchId)}
                        className="text-[11px] text-slate-700 font-medium hover:underline"
                      >
                        ↻ Refresh
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={srcBranchId}
                        onChange={(e) => setSrcBranchId(e.target.value)}
                        className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        {editorState.branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            From: {b.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={tgtBranchId}
                        onChange={(e) => setTgtBranchId(e.target.value)}
                        className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        {editorState.branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            Into: {b.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button type="submit" variant="primary" className="w-full">
                      Compare &amp; Create Merge Preview
                    </Button>
                  </form>
                )}

                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">Reviews</div>
                  {mergeList.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => {
                        setSelectedMrId(m.id);
                        if (token) loadMrDetail(token, m.id);
                      }}
                      className={`w-full flex items-center justify-between p-2.5 rounded-lg border text-left transition ${
                        selectedMrId === m.id
                          ? "border-[#1c1c1d] bg-slate-50"
                          : "border-slate-200 bg-white hover:bg-slate-50"
                      }`}
                    >
                      <span className="font-medium text-slate-900">
                        {m.source_branch_name} → {m.target_branch_name}
                      </span>
                      <StatusPill status={m.status} />
                    </button>
                  ))}
                </div>

                {mrDetail && (
                  <Card className="p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-slate-900">
                          {mrDetail.source_branch_name} → {mrDetail.target_branch_name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Source {mrDetail.source_version_id.slice(0, 8)} • Target{" "}
                          {mrDetail.target_version_id.slice(0, 8)}
                        </div>
                      </div>
                      <StatusPill status={mrDetail.status} />
                    </div>

                    <Stepper
                      steps={["Compare", "Conflicts", "Preview", "Approval", "Merge"]}
                      activeIndex={mergeStepIdx}
                    />

                    {mrDetail.is_stale && mrDetail.status !== "merged" && (
                      <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 space-y-2">
                        <div className="font-semibold">Approval outdated</div>
                        <div className="text-[11px]">
                          A branch changed after this preview was generated. Generate a new preview
                          before approving or merging.
                        </div>
                        <Button
                          variant="secondary"
                          onClick={() => handleMrAction("refresh-preview")}
                        >
                          Generate new preview
                        </Button>
                      </div>
                    )}

                    {/* 3-Column Conflict Cards */}
                    {mrDetail.conflicts.map((c) => (
                      <div
                        key={c.id}
                        className="p-3 rounded-lg bg-amber-50/50 border border-amber-200 space-y-2"
                      >
                        <div className="font-semibold text-amber-900">Conflict on clause</div>
                        <div className="grid grid-cols-1 gap-1.5 text-[11px]">
                          <div className="p-2 rounded bg-white border border-slate-200">
                            <span className="font-semibold text-slate-500">Base: </span>
                            {c.base_text || "(new clause)"}
                          </div>
                          <div className="p-2 rounded bg-white border border-slate-300">
                            <span className="font-semibold text-slate-800">
                              {mrDetail.source_branch_name}:{" "}
                            </span>
                            {c.source_text}
                          </div>
                          <div className="p-2 rounded bg-white border border-emerald-200">
                            <span className="font-semibold text-emerald-700">
                              {mrDetail.target_branch_name}:{" "}
                            </span>
                            {c.target_text}
                          </div>
                        </div>

                        {c.chosen_side ? (
                          <div className="text-[11px] text-emerald-800 font-medium">
                            Resolved ({c.chosen_side}): {c.resolution_reason}
                          </div>
                        ) : (
                          canEdit && (
                            <div className="space-y-2 pt-1">
                              <Input
                                type="text"
                                placeholder="Required reason for resolution..."
                                value={conflictReasons[c.id] ?? ""}
                                onChange={(e) =>
                                  setConflictReasons((prev) => ({ ...prev, [c.id]: e.target.value }))
                                }
                                className="w-full text-xs"
                              />
                              <Input
                                type="text"
                                placeholder="Or type custom combined text..."
                                value={customConflictText[c.id] ?? ""}
                                onChange={(e) =>
                                  setCustomConflictText((prev) => ({
                                    ...prev,
                                    [c.id]: e.target.value,
                                  }))
                                }
                                className="w-full text-xs"
                              />
                              <div className="flex flex-wrap gap-1.5">
                                <Button
                                  variant="secondary"
                                  onClick={() => handleResolveConflict(c.id, "source")}
                                >
                                  Keep {mrDetail.source_branch_name}
                                </Button>
                                <Button
                                  variant="secondary"
                                  onClick={() => handleResolveConflict(c.id, "target")}
                                >
                                  Keep {mrDetail.target_branch_name}
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={!customConflictText[c.id]?.trim()}
                                  onClick={() => handleResolveConflict(c.id, "custom")}
                                >
                                  Edit manually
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
                          placeholder="Review or approval note..."
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          className="w-full text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          {canComment && (
                            <Button
                              variant="secondary"
                              disabled={busyMrAction !== null}
                              onClick={() => handleMrAction("request-changes")}
                            >
                              Request changes
                            </Button>
                          )}
                          {canApprove ? (
                            <>
                              <Button
                                variant="primary"
                                disabled={busyMrAction !== null || mrDetail.is_stale}
                                onClick={() => handleMrAction("approve")}
                              >
                                {busyMrAction === "approve" && (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                )}
                                Approve
                              </Button>
                              <Button
                                variant="primary"
                                disabled={
                                  busyMrAction !== null ||
                                  mrDetail.status !== "approved" ||
                                  mrDetail.is_stale
                                }
                                onClick={() => handleMrAction("merge")}
                              >
                                {busyMrAction === "merge" && (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                )}
                                Merge approved
                              </Button>
                            </>
                          ) : (
                            <Tooltip text="Only a Partner with active case access can approve and merge.">
                              <Button variant="secondary" disabled>
                                Approve (Partner only)
                              </Button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    )}

                    {mrDetail.approval_history.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 space-y-1">
                        <div className="font-semibold text-slate-700">Approval history</div>
                        {mrDetail.approval_history.map((h) => (
                          <div
                            key={h.id}
                            className={`flex items-center justify-between text-[11px] ${
                              h.status === "superseded" ? "text-slate-400" : "text-slate-700"
                            }`}
                          >
                            <span>
                              {h.approved_by_name} ({h.combined_hash})
                            </span>
                            <StatusPill status={h.status} />
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                )}
              </div>
            )}
          </div>
        </Card>
        )}
      </div>

      {/* Version History Drawer */}
      <Drawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title={`Version History — ${editorState.active_branch.name}`}
      >
        <div className="space-y-4">
          {editorState.versions.map((v) => {
            const isCurrent = v.id === editorState.active_version.id;
            return (
              <div
                key={v.id}
                className={`p-3 rounded-lg border text-xs space-y-2 ${
                  isCurrent ? "border-[#1c1c1d] bg-slate-50" : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">v{v.version_number}</span>
                  <Tooltip text={formatFullTime(v.created_at)}>
                    <span className="text-[11px] text-slate-500">{relativeTime(v.created_at)}</span>
                  </Tooltip>
                </div>
                <div className="text-slate-700">{v.change_note}</div>
                <div className="text-[11px] text-slate-500">By {v.author_name}</div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      if (token) loadAll(token, editorState.active_branch.id, v.id);
                      setHistoryOpen(false);
                    }}
                  >
                    View
                  </Button>
                  {canEdit && (
                    <Button variant="secondary" onClick={() => handleRestoreVersion(v.id)}>
                      Restore as new
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Drawer>

      {/* Collapsible Demo Tools Drawer (Bottom-Right) */}
      <div className="fixed bottom-4 right-4 z-40">
        {demoOpen ? (
          <Card className="w-72 p-3.5 shadow-lg border-slate-300 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                <Wrench className="w-3.5 h-3.5 text-slate-700" />
                Demo Tools <Badge tone="gray">Demo only</Badge>
              </div>
              <button
                type="button"
                onClick={() => setDemoOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                Hide
              </button>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-slate-600">Connection:</span>
              <Button
                variant={collab.isOfflineSimulated ? "danger" : "secondary"}
                onClick={collab.toggleOffline}
              >
                {collab.isOfflineSimulated ? "Go Online" : "Go Offline"}
              </Button>
            </div>

            {collab.lastLatencyMs !== null && (
              <div className="flex items-center justify-between text-slate-600">
                <span>Last sync latency:</span>
                <span className="font-mono">{collab.lastLatencyMs} ms</span>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-slate-600">AI Demo Mode:</label>
              <select
                value={aiMode}
                onChange={(e) => setAiMode(e.target.value as "normal" | "delayed" | "fail")}
                className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
              >
                <option value="normal">Normal Demo Reply</option>
                <option value="delayed">Simulate Delayed Reply</option>
                <option value="fail">Simulate Failure</option>
              </select>
            </div>
          </Card>
        ) : (
          <Button
            variant="secondary"
            className="shadow-md"
            onClick={() => setDemoOpen(true)}
          >
            <Wrench className="w-3.5 h-3.5 text-slate-700" />
            Demo tools
          </Button>
        )}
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

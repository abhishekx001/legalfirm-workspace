"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  Copy,
  FileText,
  Folder,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  Lock,
  LogOut,
  Plus,
  Search,
  ShieldAlert,
  UploadCloud,
  UserPlus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DropdownMenu,
  EmptyState,
  Input,
  RoleBadge,
  Skeleton,
  StatusPill,
  Tabs,
  Tooltip,
} from "../components/ui";
import {
  apiFetch,
  CaseOverview,
  CaseSummary,
  DocumentItem,
  fetchAuthorizedBlob,
  FolderItem,
  UserInfo,
} from "../lib/api";
import {
  avatarColor,
  formatFullTime,
  getInitials,
  humanizeAction,
  relativeTime,
} from "../lib/humanize";

const TEST_ACCOUNTS = [
  { name: "Maya Sen", role: "partner", firm: "Mehta & Rao Legal", email: "maya@mehtarao.example" },
  { name: "Arjun Rao", role: "editor", firm: "Mehta & Rao Legal", email: "arjun@mehtarao.example" },
  { name: "Nisha Verma", role: "editor", firm: "Mehta & Rao Legal", email: "nisha@mehtarao.example" },
  { name: "Kabir Das", role: "invited_reviewer", firm: "External (Sahyadri)", email: "kabir@reviewer.example" },
  { name: "Leena Shah", role: "partner", firm: "Iyer & Menon Associates", email: "leena@iyermenon.example" },
];

export default function WorkspacePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [email, setEmail] = useState("maya@mehtarao.example");
  const [password, setPassword] = useState("vaidh-test-password");
  const [error, setError] = useState<string | null>(null);

  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [overview, setOverview] = useState<CaseOverview | null>(null);
  const [loadingCase, setLoadingCase] = useState(false);
  const [accessLostModal, setAccessLostModal] = useState(false);

  const [activeTab, setActiveTab] = useState<"documents" | "branches" | "reviews" | "team" | "activity">("documents");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<DocumentItem[] | null>(null);

  // Command palette (Ctrl+K)
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdResults, setCmdResults] = useState<DocumentItem[]>([]);

  // Dialogs & forms
  const [joinOpen, setJoinOpen] = useState(false);
  const [acceptToken, setAcceptToken] = useState("");

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("invited_reviewer");
  const [generatedInvite, setGeneratedInvite] = useState<{ token: string; email: string; role: string } | null>(null);
  const [sessionInvites, setSessionInvites] = useState<{ id: string; email: string; role: string; status: string }[]>([]);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const [removeTarget, setRemoveTarget] = useState<{ user_id: string; name: string } | null>(null);
  const [folderName, setFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);

  const [renameTarget, setRenameTarget] = useState<DocumentItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [moveTarget, setMoveTarget] = useState<DocumentItem | null>(null);
  const [moveFolderId, setMoveFolderId] = useState("");

  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [previewDoc, setPreviewDoc] = useState<{
    doc: DocumentItem;
    blobUrl: string | null;
    text: string | null;
  } | null>(null);

  useEffect(() => {
    if (user) {
      document.title = `${user.name} (${user.email}) — Vaidh`;
    } else {
      document.title = "Vaidh Legal Workspace";
    }
  }, [user]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && token && selectedCaseId) {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [token, selectedCaseId]);

  const loadCases = useCallback(async (authToken: string) => {
    const data = await apiFetch<{ cases: CaseSummary[] }>("/api/cases", authToken);
    setCases(data.cases);
    if (data.cases.length > 0) {
      setSelectedCaseId((prev) =>
        prev && data.cases.some((c) => c.id === prev) ? prev : data.cases[0].id
      );
    } else {
      setSelectedCaseId(null);
      setOverview(null);
    }
  }, []);

  const loadOverview = useCallback(async (authToken: string, caseId: string) => {
    setLoadingCase(true);
    try {
      const data = await apiFetch<CaseOverview>(`/api/cases/${caseId}`, authToken);
      setOverview(data);
      setSearchResults(null);
      setAccessLostModal(false);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Access denied";
      if (msg.toLowerCase().includes("denied")) {
        setAccessLostModal(true);
      } else {
        setError(msg);
      }
    } finally {
      setLoadingCase(false);
    }
  }, []);

  useEffect(() => {
    const saved = window.sessionStorage.getItem("vaidh_token");
    const savedUser = window.sessionStorage.getItem("vaidh_user");
    if (saved && savedUser) {
      setToken(saved);
      setUser(JSON.parse(savedUser));
      loadCases(saved).catch(() => {
        window.sessionStorage.clear();
        setToken(null);
        setUser(null);
      });
    }
  }, [loadCases]);

  useEffect(() => {
    if (token && selectedCaseId) {
      setCurrentFolderId(null);
      loadOverview(token, selectedCaseId);
    }
  }, [token, selectedCaseId, loadOverview]);

  async function handleLogin(loginEmail = email, loginPassword = password) {
    setError(null);
    try {
      const res = await apiFetch<{ access_token: string; user: UserInfo }>(
        "/api/auth/login",
        null,
        {
          method: "POST",
          body: JSON.stringify({ email: loginEmail, password: loginPassword }),
        }
      );
      window.sessionStorage.setItem("vaidh_token", res.access_token);
      window.sessionStorage.setItem("vaidh_user", JSON.stringify(res.user));
      setToken(res.access_token);
      setUser(res.user);
      setAccessLostModal(false);
      await loadCases(res.access_token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Sign in failed");
    }
  }

  function handleLogout() {
    window.sessionStorage.clear();
    setToken(null);
    setUser(null);
    setCases([]);
    setSelectedCaseId(null);
    setOverview(null);
    setPreviewDoc(null);
    setCurrentFolderId(null);
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId || !searchQuery.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ results: DocumentItem[] }>(
        `/api/cases/${selectedCaseId}/search?q=${encodeURIComponent(searchQuery)}`,
        token
      );
      setSearchResults(res.results);
      setActiveTab("documents");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Search failed";
      if (msg.toLowerCase().includes("denied")) setAccessLostModal(true);
      else toast.error(msg);
    }
  }

  useEffect(() => {
    if (!cmdOpen || !token || !selectedCaseId) return;
    if (!cmdQuery.trim()) {
      setCmdResults(overview?.documents ?? []);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ results: DocumentItem[] }>(
          `/api/cases/${selectedCaseId}/search?q=${encodeURIComponent(cmdQuery)}`,
          token
        );
        setCmdResults(res.results);
      } catch {
        setCmdResults([]);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [cmdOpen, cmdQuery, token, selectedCaseId, overview?.documents]);

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId) return;
    if (!folderName.trim()) {
      toast.error("Please enter a folder name.");
      return;
    }
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/folders`, token, {
        method: "POST",
        body: JSON.stringify({ name: folderName.trim(), parent_folder_id: currentFolderId }),
      });
      toast.success(`Folder "${folderName.trim()}" created`);
      setFolderName("");
      setShowNewFolder(false);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Folder creation failed");
    }
  }

  async function uploadFileObj(file: File) {
    if (!token || !selectedCaseId) return;
    const allowed = [".docx", ".pdf", ".txt", ".md"];
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!allowed.includes(ext)) {
      toast.error(`Unsupported file type. Allowed: ${allowed.join(", ")}`);
      return;
    }
    setUploading(true);
    const form = new FormData();
    form.append("file", file);
    if (currentFolderId) form.append("folder_id", currentFolderId);
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/documents/upload`, token, {
        method: "POST",
        body: form,
      });
      toast.success(`Encrypted & uploaded "${file.name}"`);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Upload failed";
      if (msg.toLowerCase().includes("denied")) setAccessLostModal(true);
      else toast.error(msg);
    } finally {
      setUploading(false);
    }
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId || !renameTarget || !renameValue.trim()) return;
    try {
      await apiFetch(`/api/documents/${renameTarget.id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ title: renameValue.trim() }),
      });
      toast.success("Document renamed");
      setRenameTarget(null);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Rename failed");
    }
  }

  async function handleMoveSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId || !moveTarget) return;
    try {
      await apiFetch(`/api/documents/${moveTarget.id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ folder_id: moveFolderId }),
      });
      toast.success("Document moved");
      setMoveTarget(null);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Move failed");
    }
  }

  async function handlePreview(doc: DocumentItem) {
    if (!token) return;
    try {
      if (doc.mime_type === "application/pdf") {
        const blob = await fetchAuthorizedBlob(`/api/documents/${doc.id}/preview`, token);
        setPreviewDoc({ doc, blobUrl: URL.createObjectURL(blob), text: null });
      } else {
        const meta = await apiFetch<{ extracted_text: string }>(`/api/documents/${doc.id}`, token);
        setPreviewDoc({ doc, blobUrl: null, text: meta.extracted_text });
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Preview failed";
      if (msg.toLowerCase().includes("denied")) setAccessLostModal(true);
      else toast.error(msg);
    }
  }

  async function handleDownload(doc: DocumentItem) {
    if (!token) return;
    try {
      const blob = await fetchAuthorizedBlob(`/api/documents/${doc.id}/download`, token);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.original_filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Download failed";
      if (msg.toLowerCase().includes("denied")) setAccessLostModal(true);
      else toast.error(msg);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId || !inviteEmail.trim()) return;
    try {
      const res = await apiFetch<{ invitation_id: string; token: string }>(
        `/api/cases/${selectedCaseId}/members/invite`,
        token,
        {
          method: "POST",
          body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole, expires_hours: 48 }),
        }
      );
      setGeneratedInvite({ token: res.token, email: inviteEmail.trim(), role: inviteRole });
      setSessionInvites((prev) => [
        { id: res.invitation_id, email: inviteEmail.trim(), role: inviteRole, status: "Pending" },
        ...prev,
      ]);
      setInviteEmail("");
      toast.success("Single-use invitation created (expires in 48h)");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Invite failed");
    }
  }

  async function handleRoleChange(targetUserId: string, newRole: string) {
    if (!token || !selectedCaseId) return;
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/members/${targetUserId}`, token, {
        method: "PATCH",
        body: JSON.stringify({ role: newRole }),
      });
      toast.success("Member role updated");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Role update failed");
    }
  }

  async function confirmRemoveMember() {
    if (!token || !selectedCaseId || !removeTarget) return;
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/members/${removeTarget.user_id}`, token, {
        method: "DELETE",
      });
      toast.success(`Removed ${removeTarget.name} from case`);
      setRemoveTarget(null);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Remove failed");
    }
  }

  async function handleAcceptInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !acceptToken.trim()) return;
    try {
      const res = await apiFetch<{ case_id: string; role: string }>(
        "/api/invitations/accept",
        token,
        {
          method: "POST",
          body: JSON.stringify({ token: acceptToken.trim() }),
        }
      );
      setAcceptToken("");
      setJoinOpen(false);
      toast.success(`Joined case as ${res.role}`);
      await loadCases(token);
      setSelectedCaseId(res.case_id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Could not accept invitation");
    }
  }

  const folderBreadcrumbs = useMemo(() => {
    if (!overview || !currentFolderId) return [];
    const map = new Map<string, FolderItem>(overview.folders.map((f) => [f.id, f]));
    const trail: FolderItem[] = [];
    let cur: FolderItem | undefined = map.get(currentFolderId);
    while (cur) {
      trail.unshift(cur);
      cur = cur.parent_folder_id ? map.get(cur.parent_folder_id) : undefined;
    }
    return trail;
  }, [overview, currentFolderId]);

  const memberNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    overview?.team_members.forEach((m) => {
      map[m.user_id] = m.name;
    });
    return map;
  }, [overview?.team_members]);

  if (!token || !user) {
    return (
      <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-2 bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="bg-slate-50 border-b md:border-b-0 md:border-r border-slate-200 p-8 flex flex-col justify-between">
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-semibold">
                VAIDH LEGAL WORKSPACE
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 leading-snug">
                Matter Management &amp; Collaborative Drafting
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Firm-isolated case files, encrypted storage, evidence-linked key terms, real-time
                drafting, and partner-approved merges.
              </p>
            </div>
            <div className="pt-6 border-t border-slate-200 text-xs text-slate-500">
              Sessions are stored per browser tab so you can test multiple lawyers concurrently.
            </div>
          </div>

          <div className="p-8 space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Sign in</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Use your credentials or select a local test account.
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {error}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleLogin();
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full"
                  required
                />
              </div>
              <Button type="submit" variant="primary" className="w-full py-2 text-sm">
                Sign In
              </Button>
            </form>

            <div className="pt-3 border-t border-slate-200">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                Local Test Accounts
              </p>
              <div className="space-y-1.5">
                {TEST_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    onClick={() => handleLogin(acc.email, "vaidh-test-password")}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 transition text-left"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">{acc.name}</div>
                      <div className="text-[11px] text-slate-500">{acc.firm}</div>
                    </div>
                    <RoleBadge role={acc.role} />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const canManageMembers = overview?.case.permissions.includes("manage_members");
  const canUpload = overview?.case.permissions.includes("upload");
  const canEdit = overview?.case.permissions.includes("edit");

  const visibleFolders =
    overview?.folders.filter((f) => f.parent_folder_id === currentFolderId) ?? [];
  const displayedDocs = searchResults
    ? searchResults
    : (overview?.documents.filter((d) => d.folder_id === currentFolderId) ?? []);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Light Top Header */}
      <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-7 h-7 rounded-lg bg-[#1c1c1d] text-white flex items-center justify-center font-bold text-sm">
            V
          </div>
          <span className="font-semibold text-slate-900 text-sm">Vaidh Legal</span>
          <span className="text-slate-300">/</span>
          <span className="text-xs text-slate-600">{user.firm_name}</span>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-2 pr-2 border-r border-slate-200">
            <span
              className={`w-7 h-7 rounded-full text-white text-[11px] font-semibold flex items-center justify-center ${avatarColor(
                user.id
              )}`}
            >
              {getInitials(user.name)}
            </span>
            <div className="text-left">
              <div className="text-xs font-medium text-slate-900 leading-tight">{user.name}</div>
              <div className="text-[11px] text-slate-500 leading-tight">{user.email}</div>
            </div>
          </div>
          <Button variant="secondary" onClick={handleLogout}>
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </Button>
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        {/* Sidebar */}
        <aside className="w-full md:w-68 bg-white border-b md:border-b-0 md:border-r border-slate-200 p-4 flex flex-col justify-between gap-4 shrink-0">
          <div className="space-y-4">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Cases ({cases.length})
              </h2>
              <button
                type="button"
                onClick={() => setJoinOpen(true)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-900"
              >
                <Plus className="w-3 h-3" /> Join case
              </button>
            </div>

            <div className="space-y-1">
              {cases.map((c) => {
                const active = selectedCaseId === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => setSelectedCaseId(c.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-lg text-sm border transition ${
                      active
                        ? "bg-slate-100 text-slate-900 border-slate-300"
                        : "bg-white text-slate-700 border-transparent hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{c.name}</span>
                      {c.is_restricted && <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 truncate">{c.client_name}</div>
                  </button>
                );
              })}
              {cases.length === 0 && (
                <p className="text-xs text-slate-400 px-2 py-4">No active cases.</p>
              )}
            </div>
          </div>

          <div className="text-[11px] text-slate-400 px-1 hidden md:block">
            Encrypted at rest • Case-scoped permissions
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 p-6 space-y-5 overflow-y-auto">
          {accessLostModal ? (
            <Card className="p-10 max-w-lg mx-auto text-center space-y-4">
              <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-semibold text-slate-900">
                You no longer have access to this case
              </h2>
              <p className="text-xs text-slate-500">
                Your permissions were changed or removed. Contact a firm partner if you need access
                restored.
              </p>
              <Button variant="primary" onClick={() => loadCases(token)}>
                Refresh my cases
              </Button>
            </Card>
          ) : loadingCase && !overview ? (
            <div className="space-y-4">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-80 w-full" />
            </div>
          ) : overview ? (
            <>
              {/* Case Header */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-900">{overview.case.name}</h2>
                    <RoleBadge role={overview.case.my_role} />
                    {overview.case.is_restricted && <Badge tone="amber">Restricted</Badge>}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {overview.case.client_name} •{" "}
                    <code className="bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
                      {overview.case.id}
                    </code>
                  </p>
                </div>

                <form onSubmit={handleSearch} className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      type="text"
                      placeholder="Search this case... (Ctrl+K)"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-8 w-64 text-xs"
                    />
                  </div>
                  <Button type="submit" variant="secondary">
                    Search
                  </Button>
                  {searchResults && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setSearchResults(null);
                        setSearchQuery("");
                      }}
                    >
                      Clear
                    </Button>
                  )}
                </form>
              </div>

              {/* Navigation Tabs */}
              <Tabs
                value={activeTab}
                onChange={(id) => setActiveTab(id as typeof activeTab)}
                items={[
                  { id: "documents", label: "Documents", count: overview.documents.length },
                  { id: "branches", label: "Branches", count: overview.branches.length },
                  { id: "reviews", label: "Reviews", count: overview.review_requests.length },
                  { id: "team", label: "Team", count: overview.team_members.length },
                  { id: "activity", label: "Activity", count: overview.recent_activity.length },
                ]}
              />

              {/* DOCUMENTS TAB */}
              {activeTab === "documents" && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* Folder Tree */}
                  <Card className="lg:col-span-3 p-4 space-y-3 h-fit">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">Folders</span>
                      {canUpload && (
                        <button
                          type="button"
                          onClick={() => setShowNewFolder((v) => !v)}
                          className="text-xs text-slate-700 hover:text-slate-900 inline-flex items-center gap-1"
                        >
                          <FolderPlus className="w-3.5 h-3.5" /> New
                        </button>
                      )}
                    </div>

                    {showNewFolder && (
                      <form onSubmit={handleCreateFolder} className="flex gap-1.5">
                        <Input
                          type="text"
                          placeholder="Folder name..."
                          value={folderName}
                          onChange={(e) => setFolderName(e.target.value)}
                          className="flex-1 text-xs"
                        />
                        <Button type="submit" variant="primary">
                          Add
                        </Button>
                      </form>
                    )}

                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setCurrentFolderId(null)}
                        className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition ${
                          currentFolderId === null
                            ? "bg-slate-100 text-slate-900 font-medium"
                            : "text-slate-600 hover:bg-slate-50"
                        }`}
                      >
                        <Folder className="w-3.5 h-3.5" /> All root files
                      </button>
                      {overview.folders.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setCurrentFolderId(f.id)}
                          className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition ${
                            currentFolderId === f.id
                              ? "bg-slate-100 text-slate-900 font-medium"
                              : "text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          <Folder className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{f.name}</span>
                        </button>
                      ))}
                    </div>
                  </Card>

                  {/* File List & Upload */}
                  <div className="lg:col-span-9 space-y-4">
                    {canUpload && !searchResults && (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragActive(true);
                        }}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragActive(false);
                          const f = e.dataTransfer.files?.[0];
                          if (f) uploadFileObj(f);
                        }}
                        className={`border-2 border-dashed rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 transition ${
                          dragActive
                            ? "border-[#1c1c1d] bg-slate-100"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <UploadCloud className="w-5 h-5 text-slate-700" />
                          <div>
                            <div className="text-xs font-medium text-slate-800">
                              {uploading
                                ? "Encrypting and uploading..."
                                : "Drag and drop a file here, or browse"}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Supports .docx, .pdf, .txt, .md (encrypted at rest)
                            </div>
                          </div>
                        </div>
                        <label className="inline-flex items-center px-3 py-1.5 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg cursor-pointer hover:bg-[#2a2a2c] transition">
                          Choose file
                          <input
                            type="file"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) uploadFileObj(f);
                              e.target.value = "";
                            }}
                          />
                        </label>
                      </div>
                    )}

                    <Card className="overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                        <div className="flex items-center gap-1.5">
                          {searchResults ? (
                            <span className="font-medium text-slate-800">
                              Search results ({displayedDocs.length})
                            </span>
                          ) : (
                            <>
                              <button
                                onClick={() => setCurrentFolderId(null)}
                                className="hover:text-slate-900 font-medium"
                              >
                                Root
                              </button>
                              {folderBreadcrumbs.map((f) => (
                                <React.Fragment key={f.id}>
                                  <span>/</span>
                                  <button
                                    onClick={() => setCurrentFolderId(f.id)}
                                    className="hover:text-slate-900 font-medium"
                                  >
                                    {f.name}
                                  </button>
                                </React.Fragment>
                              ))}
                            </>
                          )}
                        </div>
                        {visibleFolders.length > 0 && !searchResults && (
                          <span>{visibleFolders.length} subfolder(s)</span>
                        )}
                      </div>

                      <div className="divide-y divide-slate-100">
                        {(() => {
                          const editableDocs = displayedDocs.filter(
                            (d) =>
                              (d.original_filename.split(".").pop()?.toUpperCase() || "") === "DOCX"
                          );
                          const readOnlyDocs = displayedDocs.filter(
                            (d) =>
                              (d.original_filename.split(".").pop()?.toUpperCase() || "") !== "DOCX"
                          );

                          const renderDocRow = (doc: DocumentItem, isDocx: boolean) => {
                            const ext =
                              doc.original_filename.split(".").pop()?.toUpperCase() || "FILE";
                            return (
                              <div
                                key={doc.id}
                                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70 transition"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                                    <FileText className="w-4 h-4" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-medium text-sm text-slate-900 truncate">
                                        {doc.title}
                                      </span>
                                      <Badge tone="gray">v{doc.source_revision}</Badge>
                                      {doc.is_archived && <Badge tone="amber">Older version</Badge>}
                                    </div>
                                    <div className="text-xs text-slate-500">
                                      {ext} • {(doc.file_size / 1024).toFixed(1)} KB •{" "}
                                      <Tooltip text={formatFullTime(doc.created_at)}>
                                        <span>{relativeTime(doc.created_at)}</span>
                                      </Tooltip>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2">
                                  {isDocx ? (
                                    <Link
                                      href={`/editor/${doc.id}`}
                                      className="inline-flex items-center px-3 py-1.5 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg hover:bg-[#2a2a2c] transition"
                                    >
                                      Open
                                    </Link>
                                  ) : (
                                    <Button variant="primary" onClick={() => handlePreview(doc)}>
                                      Preview
                                    </Button>
                                  )}
                                  <DropdownMenu
                                    items={[
                                      { label: "Preview", onClick: () => handlePreview(doc) },
                                      { label: "Download", onClick: () => handleDownload(doc) },
                                      {
                                        label: "Rename",
                                        disabled: !canEdit,
                                        onClick: () => {
                                          setRenameTarget(doc);
                                          setRenameValue(doc.title);
                                        },
                                      },
                                      {
                                        label: "Move to folder",
                                        disabled: !canEdit,
                                        onClick: () => {
                                          setMoveTarget(doc);
                                          setMoveFolderId(doc.folder_id || "");
                                        },
                                      },
                                    ]}
                                  />
                                </div>
                              </div>
                            );
                          };

                          return (
                            <>
                              {editableDocs.length > 0 && (
                                <div>
                                  <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-100 flex items-center justify-between">
                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                                      Editable Drafts (.docx)
                                    </span>
                                    <Badge tone="gray">{editableDocs.length}</Badge>
                                  </div>
                                  <div className="divide-y divide-slate-100">
                                    {editableDocs.map((doc) => renderDocRow(doc, true))}
                                  </div>
                                </div>
                              )}
                              {readOnlyDocs.length > 0 && (
                                <div>
                                  <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-100 flex items-center justify-between">
                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                                      Reference &amp; Source Files (Read-only)
                                    </span>
                                    <Badge tone="gray">{readOnlyDocs.length}</Badge>
                                  </div>
                                  <div className="divide-y divide-slate-100">
                                    {readOnlyDocs.map((doc) => renderDocRow(doc, false))}
                                  </div>
                                </div>
                              )}
                            </>
                          );
                        })()}
                        {displayedDocs.length === 0 && (
                          <div className="p-4">
                            <EmptyState
                              icon={<FileText className="w-6 h-6" />}
                              title="No documents here"
                              description="Upload a contract or select another folder from the tree."
                            />
                          </div>
                        )}
                      </div>
                    </Card>
                  </div>
                </div>
              )}

              {/* BRANCHES TAB */}
              {activeTab === "branches" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {overview.branches.map((b) => (
                    <Card key={b.id} className="p-4 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center">
                          <GitBranch className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="font-semibold text-sm text-slate-900">{b.name}</div>
                          <div className="text-xs text-slate-500">Document: {b.document_id}</div>
                        </div>
                      </div>
                      <Link
                        href={`/editor/${b.document_id}`}
                        className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50"
                      >
                        Open branch
                      </Link>
                    </Card>
                  ))}
                  {overview.branches.length === 0 && (
                    <div className="md:col-span-2">
                      <EmptyState
                        icon={<GitBranch className="w-6 h-6" />}
                        title="No branches yet"
                        description="Open a Word document to create a working branch."
                      />
                    </div>
                  )}
                </div>
              )}

              {/* REVIEWS TAB */}
              {activeTab === "reviews" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {overview.review_requests.map((r) => (
                    <Card key={r.id} className="p-4 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center">
                          <GitPullRequest className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm text-slate-900">
                              Review #{r.id.slice(0, 8)}
                            </span>
                            <StatusPill status={r.status} />
                          </div>
                          <div className="text-xs text-slate-500">Document: {r.document_id}</div>
                        </div>
                      </div>
                      <Link
                        href={`/editor/${r.document_id}`}
                        className="px-3 py-1.5 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg hover:bg-[#2a2a2c]"
                      >
                        Open review
                      </Link>
                    </Card>
                  ))}
                  {overview.review_requests.length === 0 && (
                    <div className="md:col-span-2">
                      <EmptyState
                        icon={<GitPullRequest className="w-6 h-6" />}
                        title="No review requests yet"
                        description="Compare two branches inside the document editor to start a review."
                      />
                    </div>
                  )}
                </div>
              )}

              {/* TEAM TAB */}
              {activeTab === "team" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">Case Team Members</h3>
                    {canManageMembers && (
                      <Button variant="primary" onClick={() => { setGeneratedInvite(null); setInviteOpen(true); }}>
                        <UserPlus className="w-3.5 h-3.5" /> Invite member
                      </Button>
                    )}
                  </div>

                  <Card className="overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="py-2.5 px-4">Member</th>
                          <th className="py-2.5 px-4">Role</th>
                          <th className="py-2.5 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {overview.team_members.map((m) => (
                          <tr key={m.user_id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={`w-7 h-7 rounded-full text-white text-[11px] font-semibold flex items-center justify-center ${avatarColor(
                                    m.user_id
                                  )}`}
                                >
                                  {getInitials(m.name)}
                                </span>
                                <div>
                                  <div className="font-semibold text-slate-900">{m.name}</div>
                                  <div className="text-slate-500">{m.email}</div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              {canManageMembers && m.user_id !== user.id ? (
                                <select
                                  value={m.role}
                                  onChange={(e) => handleRoleChange(m.user_id, e.target.value)}
                                  className="px-2 py-1 text-xs border border-slate-300 rounded-lg bg-white"
                                >
                                  <option value="partner">Partner</option>
                                  <option value="editor">Editor</option>
                                  <option value="invited_reviewer">Invited reviewer</option>
                                </select>
                              ) : (
                                <RoleBadge role={m.role} />
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {canManageMembers && m.user_id !== user.id && (
                                <Button
                                  variant="ghost"
                                  className="text-red-600 hover:bg-red-50"
                                  onClick={() => setRemoveTarget({ user_id: m.user_id, name: m.name })}
                                >
                                  Remove
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Card>

                  {sessionInvites.length > 0 && (
                    <Card className="p-4 space-y-2">
                      <div className="text-xs font-semibold text-slate-700">
                        Invitations Sent This Session
                      </div>
                      {sessionInvites.map((inv) => (
                        <div key={inv.id} className="flex items-center justify-between text-xs py-1">
                          <span className="text-slate-800">{inv.email}</span>
                          <div className="flex items-center gap-2">
                            <RoleBadge role={inv.role} />
                            <Badge tone="amber">{inv.status}</Badge>
                          </div>
                        </div>
                      ))}
                    </Card>
                  )}
                </div>
              )}

              {/* ACTIVITY TAB */}
              {activeTab === "activity" && (
                <Card className="p-5">
                  {overview.recent_activity.length > 0 ? (
                    <div className="space-y-4">
                      {overview.recent_activity.map((a) => {
                        const actorName = a.user_id ? memberNameMap[a.user_id] || "Team member" : "System";
                        return (
                          <div key={a.id} className="flex items-start gap-3 text-xs">
                            <span
                              className={`w-7 h-7 rounded-full text-white text-[10px] font-semibold flex items-center justify-center shrink-0 ${avatarColor(
                                a.user_id || "sys"
                              )}`}
                            >
                              {getInitials(actorName)}
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="text-slate-900 font-medium">
                                {humanizeAction(a.action, actorName)}
                              </div>
                              <div className="text-slate-500 mt-0.5">
                                {a.target_type} •{" "}
                                <Tooltip text={formatFullTime(a.created_at)}>
                                  <span>{relativeTime(a.created_at)}</span>
                                </Tooltip>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <EmptyState
                      icon={<Users className="w-6 h-6" />}
                      title="No activity yet"
                      description="Actions taken in this case will appear here."
                    />
                  )}
                </Card>
              )}
            </>
          ) : (
            <EmptyState
              title="Select a case"
              description="Choose a permitted case from the left sidebar."
            />
          )}
        </main>
      </div>

      {/* Command Palette (Ctrl+K) */}
      <Dialog
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        title="Search Case Documents"
        description="Results are strictly scoped to the currently open case."
      >
        <div className="space-y-3">
          <Input
            autoFocus
            type="text"
            placeholder="Type document name or clause text..."
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
            className="w-full"
          />
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {cmdResults.map((doc) => (
              <div key={doc.id} className="px-3 py-2 flex items-center justify-between text-xs hover:bg-slate-50">
                <div>
                  <div className="font-medium text-slate-900">{doc.title}</div>
                  <div className="text-slate-500">v{doc.source_revision}</div>
                </div>
                {doc.original_filename.endsWith(".docx") ? (
                  <Link
                    href={`/editor/${doc.id}`}
                    onClick={() => setCmdOpen(false)}
                    className="text-slate-800 font-medium hover:underline"
                  >
                    Open
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setCmdOpen(false);
                      handlePreview(doc);
                    }}
                    className="text-slate-800 font-medium hover:underline"
                  >
                    Preview
                  </button>
                )}
              </div>
            ))}
            {cmdResults.length === 0 && (
              <div className="p-4 text-center text-xs text-slate-400">No matching documents in this case.</div>
            )}
          </div>
        </div>
      </Dialog>

      {/* Join Case Dialog */}
      <Dialog open={joinOpen} onClose={() => setJoinOpen(false)} title="Join Case with Invite Token">
        <form onSubmit={handleAcceptInvite} className="space-y-3">
          <Input
            type="text"
            placeholder="Paste single-use invitation token..."
            value={acceptToken}
            onChange={(e) => setAcceptToken(e.target.value)}
            className="w-full"
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setJoinOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Accept Invitation
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Invite Member Dialog */}
      <Dialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite Case Member"
        description="Generates a single-use token that expires in 48 hours."
      >
        {!generatedInvite ? (
          <form onSubmit={handleInvite} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
              <Input
                type="email"
                placeholder="lawyer@example.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="w-full"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="invited_reviewer">Invited reviewer</option>
                <option value="editor">Editor</option>
                <option value="partner">Partner</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Generate Invite
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <Badge tone="amber">Expires in 48h</Badge>
              <Badge tone="blue">Single use</Badge>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 break-all font-mono">
              {generatedInvite.token}
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  navigator.clipboard.writeText(generatedInvite.token);
                  setCopiedInvite(true);
                  toast.success("Invitation token copied");
                  setTimeout(() => setCopiedInvite(false), 1500);
                }}
              >
                {copiedInvite ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedInvite ? "Copied" : "Copy token"}
              </Button>
              <Button variant="primary" onClick={() => setInviteOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Confirm Remove Member Dialog */}
      <Dialog
        open={!!removeTarget}
        onClose={() => setRemoveTarget(null)}
        title="Remove member from case?"
        description="They will immediately lose access to reads, edits, previews, and live sync."
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Remove <strong>{removeTarget?.name}</strong> from this case?
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRemoveTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirmRemoveMember}>
              Remove access
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Rename Document Dialog */}
      <Dialog open={!!renameTarget} onClose={() => setRenameTarget(null)} title="Rename Document">
        <form onSubmit={handleRenameSubmit} className="space-y-3">
          <Input
            type="text"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            className="w-full"
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save name
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Move Document Dialog */}
      <Dialog open={!!moveTarget} onClose={() => setMoveTarget(null)} title="Move Document">
        <form onSubmit={handleMoveSubmit} className="space-y-3">
          <select
            value={moveFolderId}
            onChange={(e) => setMoveFolderId(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="">Root folder</option>
            {overview?.folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setMoveTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Move
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Preview Modal */}
      <Dialog
        open={!!previewDoc}
        onClose={() => {
          if (previewDoc?.blobUrl) URL.revokeObjectURL(previewDoc.blobUrl);
          setPreviewDoc(null);
        }}
        title={previewDoc?.doc.title || "Preview"}
        maxWidth="max-w-4xl"
      >
        {previewDoc?.blobUrl ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>PDF Viewer</span>
              <div className="flex gap-2">
                <a
                  href={previewDoc.blobUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
                >
                  Open in new tab ↗
                </a>
                <Button variant="primary" onClick={() => handleDownload(previewDoc.doc)}>
                  Download
                </Button>
              </div>
            </div>
            <iframe
              src={`${previewDoc.blobUrl}#toolbar=0&navpanes=0&view=FitH`}
              className="w-full h-[65vh] border border-slate-200 rounded-lg bg-white"
            />
          </div>
        ) : (
          <div className="max-h-[65vh] overflow-y-auto p-4 bg-slate-50 rounded-lg border border-slate-200">
            <pre className="whitespace-pre-wrap text-sm text-slate-800 doc-serif leading-relaxed">
              {previewDoc?.text}
            </pre>
          </div>
        )}
      </Dialog>
    </div>
  );
}

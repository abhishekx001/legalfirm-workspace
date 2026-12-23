"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card, Input } from "../components/ui";
import {
  apiFetch,
  CaseOverview,
  CaseSummary,
  DocumentItem,
  fetchAuthorizedBlob,
  FolderItem,
  UserInfo,
} from "../lib/api";

const TEST_ACCOUNTS = [
  { name: "Maya Sen", role: "Partner", firm: "Mehta & Rao Legal", email: "maya@mehtarao.example" },
  { name: "Arjun Rao", role: "Editor", firm: "Mehta & Rao Legal", email: "arjun@mehtarao.example" },
  { name: "Nisha Verma", role: "Editor (Sahyadri only)", firm: "Mehta & Rao Legal", email: "nisha@mehtarao.example" },
  { name: "Kabir Das", role: "Invited Reviewer", firm: "External (Sahyadri)", email: "kabir@reviewer.example" },
  { name: "Leena Shah", role: "Partner", firm: "Iyer & Menon Associates", email: "leena@iyermenon.example" },
];

const ROLE_TONE: Record<string, "indigo" | "blue" | "amber" | "gray"> = {
  partner: "indigo",
  editor: "blue",
  invited_reviewer: "amber",
};

export default function WorkspacePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [email, setEmail] = useState("maya@mehtarao.example");
  const [password, setPassword] = useState("vaidh-test-password");
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [overview, setOverview] = useState<CaseOverview | null>(null);

  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<DocumentItem[] | null>(null);

  const [folderName, setFolderName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("invited_reviewer");
  const [generatedInviteToken, setGeneratedInviteToken] = useState<string | null>(null);
  const [acceptToken, setAcceptToken] = useState("");

  const [previewDoc, setPreviewDoc] = useState<{
    doc: DocumentItem;
    blobUrl: string | null;
    text: string | null;
  } | null>(null);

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
    const data = await apiFetch<CaseOverview>(`/api/cases/${caseId}`, authToken);
    setOverview(data);
    setSearchResults(null);
  }, []);

  useEffect(() => {
    if (user) {
      document.title = `${user.name} (${user.email}) — Vaidh`;
    } else {
      document.title = "Vaidh Legal Workspace";
    }
  }, [user]);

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
      loadOverview(token, selectedCaseId).catch((e) => setError(e.message));
    }
  }, [token, selectedCaseId, loadOverview]);

  async function handleLogin(loginEmail = email, loginPassword = password) {
    setError(null);
    setStatusMsg(null);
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
      await loadCases(res.access_token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Login failed");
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
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Search failed");
    }
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId) return;
    if (!folderName.trim()) {
      setError("Please enter a folder name first.");
      return;
    }
    setError(null);
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/folders`, token, {
        method: "POST",
        body: JSON.stringify({
          name: folderName.trim(),
          parent_folder_id: currentFolderId,
        }),
      });
      setStatusMsg(`Created folder "${folderName.trim()}".`);
      setFolderName("");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Folder creation failed");
    }
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !token || !selectedCaseId) return;
    setError(null);
    const form = new FormData();
    form.append("file", file);
    if (currentFolderId) {
      form.append("folder_id", currentFolderId);
    }
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/documents/upload`, token, {
        method: "POST",
        body: form,
      });
      setStatusMsg(`Uploaded & encrypted "${file.name}".`);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Upload failed");
    }
    e.target.value = "";
  }

  async function handleMoveDocument(docId: string, folderId: string) {
    if (!token || !selectedCaseId) return;
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}`, token, {
        method: "PATCH",
        body: JSON.stringify({ folder_id: folderId }),
      });
      setStatusMsg("Document moved.");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Move failed");
    }
  }

  async function handlePreview(doc: DocumentItem) {
    if (!token) return;
    setError(null);
    try {
      if (doc.mime_type === "application/pdf") {
        const blob = await fetchAuthorizedBlob(`/api/documents/${doc.id}/preview`, token);
        const blobUrl = URL.createObjectURL(blob);
        setPreviewDoc({ doc, blobUrl, text: null });
      } else {
        const meta = await apiFetch<{ extracted_text: string }>(
          `/api/documents/${doc.id}`,
          token
        );
        setPreviewDoc({ doc, blobUrl: null, text: meta.extracted_text });
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Preview failed");
    }
  }

  async function handleDownload(doc: DocumentItem) {
    if (!token) return;
    setError(null);
    try {
      const blob = await fetchAuthorizedBlob(`/api/documents/${doc.id}/download`, token);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.original_filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Download failed");
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !selectedCaseId || !inviteEmail.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ token: string }>(
        `/api/cases/${selectedCaseId}/members/invite`,
        token,
        {
          method: "POST",
          body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
        }
      );
      setGeneratedInviteToken(res.token);
      setInviteEmail("");
      setStatusMsg("Single-use invitation generated.");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Invite failed");
    }
  }

  async function handleRoleChange(targetUserId: string, newRole: string) {
    if (!token || !selectedCaseId) return;
    setError(null);
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/members/${targetUserId}`, token, {
        method: "PATCH",
        body: JSON.stringify({ role: newRole }),
      });
      setStatusMsg("Member role updated.");
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Role update failed");
    }
  }

  async function handleRemoveMember(targetUserId: string) {
    if (!token || !selectedCaseId) return;
    setError(null);
    try {
      await apiFetch(`/api/cases/${selectedCaseId}/members/${targetUserId}`, token, {
        method: "DELETE",
      });
      setStatusMsg(`Removed member ${targetUserId} from case.`);
      await loadOverview(token, selectedCaseId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  }

  async function handleAcceptInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !acceptToken.trim()) return;
    setError(null);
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
      setStatusMsg(`Joined case ${res.case_id} as ${res.role}.`);
      await loadCases(token);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not accept invitation");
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

  if (!token || !user) {
    return (
      <main className="min-h-screen bg-slate-100/80 flex items-center justify-center p-6">
        <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-2 bg-white rounded-xl shadow-md border border-slate-200 overflow-hidden">
          <div className="bg-[#1c1c1d] text-white p-8 flex flex-col justify-between">
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-semibold tracking-wide">
                VAIDH LEGAL WORKSPACE
              </div>
              <h1 className="text-2xl font-bold tracking-tight leading-snug">
                Matter Management &amp; Collaborative Drafting
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Firm-isolated case files, encrypted document storage, evidence-linked reviews, and
                real-time collaborative editing.
              </p>
            </div>
            <div className="pt-6 border-t border-slate-800 text-xs text-slate-400">
              Sessions are scoped per browser tab so you can test multiple lawyers concurrently.
            </div>
          </div>

          <div className="p-8 space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Sign in to Workspace</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enter your credentials or choose a local test account.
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
                Quick Test Accounts
              </p>
              <div className="space-y-1.5">
                {TEST_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    onClick={() => handleLogin(acc.email, "vaidh-test-password")}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-400/20 transition text-left"
                  >
                    <div>
                      <div className="font-semibold text-slate-800">{acc.name}</div>
                      <div className="text-[11px] text-slate-500">{acc.firm}</div>
                    </div>
                    <Badge tone="gray">{acc.role}</Badge>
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
      {/* Top Bar */}
      <header className="h-14 bg-[#1c1c1d] text-white px-6 flex items-center justify-between border-b border-neutral-800 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-7 h-7 rounded-lg bg-slate-700 flex items-center justify-center font-bold text-sm shadow-xs">
            V
          </div>
          <span className="font-semibold tracking-tight text-sm">Vaidh Legal Workspace</span>
          <span className="text-slate-600">|</span>
          <span className="text-xs text-slate-300">{user.firm_name}</span>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs font-semibold text-white">
              {user.name} <span className="font-normal text-slate-300">({user.email})</span>
            </div>
            <div className="text-[10px] text-slate-400 uppercase tracking-wider">
              {user.firm_role}
            </div>
          </div>
          <button
            onClick={handleLogout}
            className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg border border-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-400 transition"
          >
            Sign Out
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        {/* Sidebar */}
        <aside className="w-full md:w-72 bg-white border-b md:border-b-0 md:border-r border-slate-200 p-4 flex flex-col justify-between gap-6 shrink-0">
          <div className="space-y-6">
            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2 px-1">
                Permitted Cases ({cases.length})
              </h2>
              <div className="space-y-1.5">
                {cases.map((c) => {
                  const active = selectedCaseId === c.id;
                  return (
                    <button
                      key={c.id}
                      onClick={() => setSelectedCaseId(c.id)}
                      className={`w-full text-left px-3 py-2.5 rounded-lg text-sm border focus:outline-none focus:ring-2 focus:ring-slate-500/25 transition ${
                        active
                          ? "bg-[#1c1c1d] text-white border-[#1c1c1d] shadow-xs"
                          : "bg-white text-slate-700 border-slate-200 hover:border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate">{c.name}</span>
                        {c.is_restricted && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                              active
                                ? "bg-slate-800 text-amber-200"
                                : "bg-amber-50 text-amber-800 border border-amber-200"
                            }`}
                          >
                            Restricted
                          </span>
                        )}
                      </div>
                      <div
                        className={`text-xs mt-0.5 ${
                          active ? "text-slate-300" : "text-slate-500"
                        }`}
                      >
                        {c.client_name} • {c.my_role}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <form
              onSubmit={handleAcceptInvite}
              className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
            >
              <label className="block text-xs font-semibold text-slate-700">
                Join Case via Invite Token
              </label>
              <Input
                type="text"
                placeholder="Paste invitation token..."
                value={acceptToken}
                onChange={(e) => setAcceptToken(e.target.value)}
                className="w-full text-xs"
              />
              <Button type="submit" variant="primary" className="w-full">
                Accept Invitation
              </Button>
            </form>
          </div>

          <div className="text-[11px] text-slate-400 px-1 hidden md:block">
            Fernet-encrypted storage • Server-enforced permissions
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 p-6 space-y-6 overflow-y-auto">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between">
              <span>{error}</span>
              <button onClick={() => setError(null)} className="font-medium underline">
                Dismiss
              </button>
            </div>
          )}
          {statusMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
              <span>{statusMsg}</span>
              <button onClick={() => setStatusMsg(null)} className="font-medium underline">
                Dismiss
              </button>
            </div>
          )}

          {overview ? (
            <>
              {/* Case Header */}
              <Card className="p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-900">{overview.case.name}</h2>
                    <Badge tone={ROLE_TONE[overview.case.my_role] || "gray"}>
                      {overview.case.my_role}
                    </Badge>
                    {overview.case.is_restricted && <Badge tone="amber">Restricted Matter</Badge>}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Client: <span className="text-slate-700 font-medium">{overview.case.client_name}</span> • Case ID:{" "}
                    <code className="text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">{overview.case.id}</code>
                  </p>
                </div>

                <form onSubmit={handleSearch} className="flex items-center gap-2">
                  <Input
                    type="text"
                    placeholder="Search within this case..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-56 text-xs"
                  />
                  <Button type="submit" variant="primary">
                    Search
                  </Button>
                  {searchResults && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setSearchResults(null);
                        setSearchQuery("");
                      }}
                    >
                      Clear
                    </Button>
                  )}
                </form>
              </Card>

              {/* Metrics */}
              <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: "Documents", value: overview.documents.length },
                  { label: "Folders", value: overview.folders.length },
                  { label: "Team Members", value: overview.team_members.length },
                  { label: "Audit Events", value: overview.recent_activity.length },
                ].map((stat) => (
                  <Card key={stat.label} className="p-4">
                    <div className="text-xs font-medium text-slate-500">{stat.label}</div>
                    <div className="text-2xl font-bold text-slate-900 mt-1">{stat.value}</div>
                  </Card>
                ))}
              </section>

              {/* Workspace Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* File Manager */}
                <Card className="lg:col-span-2 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-semibold text-slate-900 text-base">
                        {searchResults
                          ? `Case Search Results (${displayedDocs.length})`
                          : "Case Repository"}
                      </h3>
                      {!searchResults && (
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-1">
                          <button
                            onClick={() => setCurrentFolderId(null)}
                            className="hover:text-indigo-700 font-medium"
                          >
                            Root
                          </button>
                          {folderBreadcrumbs.map((f) => (
                            <React.Fragment key={f.id}>
                              <span>/</span>
                              <button
                                onClick={() => setCurrentFolderId(f.id)}
                                className="hover:text-indigo-700 font-medium"
                              >
                                {f.name}
                              </button>
                            </React.Fragment>
                          ))}
                        </div>
                      )}
                    </div>

                    {canUpload && !searchResults && (
                      <div className="flex flex-wrap items-center gap-2">
                        <form onSubmit={handleCreateFolder} className="flex gap-1.5">
                          <Input
                            type="text"
                            placeholder="New folder name..."
                            value={folderName}
                            onChange={(e) => setFolderName(e.target.value)}
                            className="w-40 text-xs"
                          />
                          <Button type="submit" variant="secondary">
                            + Folder
                          </Button>
                        </form>
                        <label className="inline-flex items-center justify-center px-3 py-1.5 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg cursor-pointer hover:bg-[#2a2a2c] transition">
                          Upload File
                          <input type="file" className="hidden" onChange={handleUpload} />
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Subfolders */}
                  {!searchResults && visibleFolders.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {visibleFolders.map((f) => (
                        <button
                          key={f.id}
                          onClick={() => setCurrentFolderId(f.id)}
                          className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200 hover:border-slate-400 hover:bg-slate-100/60 text-left focus:outline-none focus:ring-2 focus:ring-slate-400/20 transition"
                        >
                          <span className="text-sm">📁</span>
                          <span className="text-xs font-medium text-slate-800 truncate">
                            {f.name}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Document Table */}
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 sticky top-0">
                        <tr>
                          <th className="py-2.5 px-3">Document</th>
                          <th className="py-2.5 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {displayedDocs.map((doc, idx) => {
                          const ext =
                            doc.original_filename.split(".").pop()?.toUpperCase() || "FILE";
                          return (
                            <tr
                              key={doc.id}
                              className={idx % 2 === 1 ? "bg-slate-50/50" : "bg-white"}
                            >
                              <td className="py-3 px-3">
                                <div className="flex items-start gap-2.5">
                                  <Badge tone={ext === "PDF" ? "amber" : "blue"} className="mt-0.5">
                                    {ext}
                                  </Badge>
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-900 truncate">
                                      {doc.title}
                                    </div>
                                    <div className="text-xs text-slate-500">
                                      {doc.id} • Rev {doc.source_revision} •{" "}
                                      {(doc.file_size / 1024).toFixed(1)} KB
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 px-3">
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                  {canEdit && overview.folders.length > 0 && (
                                    <select
                                      value={doc.folder_id || ""}
                                      onChange={(e) => handleMoveDocument(doc.id, e.target.value)}
                                      className="px-2 py-1 text-xs border border-slate-200 rounded-lg bg-white text-slate-600"
                                      title="Move to folder"
                                    >
                                      <option value="">Root</option>
                                      {overview.folders.map((f) => (
                                        <option key={f.id} value={f.id}>
                                          📁 {f.name}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  {ext === "DOCX" && (
                                    <Link
                                      href={`/editor/${doc.id}`}
                                      className="inline-flex items-center px-3 py-1.5 text-xs font-medium bg-[#1c1c1d] text-white rounded-lg hover:bg-[#2a2a2c] transition"
                                    >
                                      Open in Editor
                                    </Link>
                                  )}
                                  <Button variant="secondary" onClick={() => handlePreview(doc)}>
                                    Preview
                                  </Button>
                                  <Button variant="secondary" onClick={() => handleDownload(doc)}>
                                    Download
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {displayedDocs.length === 0 && (
                          <tr>
                            <td colSpan={2} className="py-8 text-center text-xs text-slate-400">
                              No documents in this location.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </Card>

                {/* Team & Activity */}
                <section className="space-y-6">
                  <Card className="p-5 space-y-3">
                    <h3 className="font-semibold text-slate-900">Case Team</h3>
                    <div className="space-y-2">
                      {overview.team_members.map((m) => (
                        <div
                          key={m.user_id}
                          className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {m.name}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{m.email}</div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {canManageMembers && m.user_id !== user.id ? (
                              <>
                                <select
                                  value={m.role}
                                  onChange={(e) => handleRoleChange(m.user_id, e.target.value)}
                                  className="px-1.5 py-1 text-[11px] border border-slate-300 rounded-lg bg-white"
                                >
                                  <option value="partner">partner</option>
                                  <option value="editor">editor</option>
                                  <option value="invited_reviewer">invited_reviewer</option>
                                </select>
                                <button
                                  onClick={() => handleRemoveMember(m.user_id)}
                                  className="text-xs font-medium text-red-600 hover:underline"
                                >
                                  Remove
                                </button>
                              </>
                            ) : (
                              <Badge tone={ROLE_TONE[m.role] || "gray"}>{m.role}</Badge>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {canManageMembers && (
                      <form
                        onSubmit={handleInvite}
                        className="pt-3 border-t border-slate-200 space-y-2"
                      >
                        <div className="text-xs font-semibold text-slate-700">
                          Invite Member (Single-Use)
                        </div>
                        <Input
                          type="email"
                          placeholder="lawyer@example.com"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          className="w-full text-xs"
                          required
                        />
                        <div className="flex gap-2">
                          <select
                            value={inviteRole}
                            onChange={(e) => setInviteRole(e.target.value)}
                            className="flex-1 px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="invited_reviewer">invited_reviewer</option>
                            <option value="editor">editor</option>
                            <option value="partner">partner</option>
                          </select>
                          <Button type="submit" variant="primary">
                            Invite
                          </Button>
                        </div>
                        {generatedInviteToken && (
                          <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] break-all">
                            <span className="font-semibold text-amber-900">Token: </span>
                            <code>{generatedInviteToken}</code>
                          </div>
                        )}
                      </form>
                    )}
                  </Card>

                  <Card className="p-5 space-y-2.5">
                    <h3 className="font-semibold text-slate-900">Recent Activity</h3>
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                      {overview.recent_activity.map((a) => (
                        <div
                          key={a.id}
                          className="text-xs text-slate-600 p-2 rounded-lg bg-slate-50 border border-slate-100"
                        >
                          <span className="font-semibold text-slate-800">{a.action}</span>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {a.target_type} • {a.target_id.slice(0, 14)}
                          </div>
                        </div>
                      ))}
                      {overview.recent_activity.length === 0 && (
                        <p className="text-xs text-slate-400">No activity recorded yet.</p>
                      )}
                    </div>
                  </Card>
                </section>
              </div>
            </>
          ) : (
            <Card className="p-12 text-center text-sm text-slate-500">
              Select a permitted case from the left sidebar to begin.
            </Card>
          )}

          {/* Preview Modal */}
          {previewDoc && (
            <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-6 z-50">
              <div className="bg-white rounded-xl shadow-xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden border border-slate-200">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
                  <div>
                    <h4 className="font-semibold text-slate-900 text-sm">{previewDoc.doc.title}</h4>
                    <p className="text-xs text-slate-500">{previewDoc.doc.id}</p>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      if (previewDoc.blobUrl) URL.revokeObjectURL(previewDoc.blobUrl);
                      setPreviewDoc(null);
                    }}
                  >
                    Close
                  </Button>
                </div>
                <div className="p-5 flex-1 overflow-auto bg-slate-100">
                  {previewDoc.blobUrl ? (
                    <div className="flex flex-col gap-3 h-full">
                      <div className="flex items-center justify-between px-3 py-2 bg-white rounded-lg border border-slate-200 text-xs text-slate-600">
                        <span>PDF Document Viewer</span>
                        <div className="flex items-center gap-2">
                          <a
                            href={previewDoc.blobUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 font-medium text-slate-700"
                          >
                            Open in New Tab ↗
                          </a>
                          <Button variant="primary" onClick={() => handleDownload(previewDoc.doc)}>
                            Download
                          </Button>
                        </div>
                      </div>
                      <div className="flex-1 bg-white rounded-lg border border-slate-200 shadow-sm overflow-hidden">
                        <iframe
                          src={`${previewDoc.blobUrl}#toolbar=0&navpanes=0&view=FitH`}
                          className="w-full h-[60vh] border-0 bg-white"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="bg-white rounded-lg border border-slate-200 shadow-sm p-6 max-w-3xl mx-auto">
                      <pre className="whitespace-pre-wrap text-sm text-slate-800 leading-relaxed doc-serif">
                        {previewDoc.text}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

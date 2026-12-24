export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export interface UserInfo {
  id: string;
  name: string;
  email: string;
  firm_id: string;
  firm_name: string;
  firm_role: string;
}

export interface CaseSummary {
  id: string;
  name: string;
  firm_id: string;
  client_id: string;
  client_name: string;
  is_restricted: boolean;
  my_role: string;
  permissions: string[];
}

export interface FolderItem {
  id: string;
  name: string;
  parent_folder_id: string | null;
}

export interface DocumentItem {
  id: string;
  folder_id: string | null;
  source_id: string | null;
  source_revision: number;
  title: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  sha256: string;
  is_archived: boolean;
  created_at: string;
}

export interface MemberItem {
  user_id: string;
  name: string;
  email: string;
  role: string;
  firm_id: string;
}

export interface ActivityItem {
  id: string;
  user_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  created_at: string;
}

export interface CaseBranchSummary {
  id: string;
  document_id: string;
  name: string;
  head_version_id: string | null;
}

export interface CaseReviewSummary {
  id: string;
  document_id: string;
  status: string;
}

export interface CaseOverview {
  case: CaseSummary;
  folders: FolderItem[];
  documents: DocumentItem[];
  team_members: MemberItem[];
  branches: CaseBranchSummary[];
  review_requests: CaseReviewSummary[];
  recent_activity: ActivityItem[];
}

export async function apiFetch<T>(
  path: string,
  token: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}${path}`, { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export async function fetchAuthorizedBlob(path: string, token: string): Promise<Blob> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || `Request failed (${res.status})`);
  }
  return res.blob();
}

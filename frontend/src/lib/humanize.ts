export function humanizeRole(role: string): string {
  switch (role) {
    case "partner":
      return "Partner";
    case "editor":
      return "Editor";
    case "invited_reviewer":
      return "Invited reviewer";
    default:
      return role.replace(/_/g, " ");
  }
}

export function humanizeStatus(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "in_review":
      return "In Review";
    case "changes_requested":
      return "Changes Requested";
    case "approved":
      return "Approved";
    case "merged":
      return "Merged";
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "waiting_for_review":
      return "Waiting for review";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "stale":
      return "Outdated";
    case "rejected":
      return "Rejected";
    default:
      return status.replace(/_/g, " ");
  }
}

export function humanizeAction(action: string, actorName?: string): string {
  const actor = actorName || "A team member";
  const map: Record<string, string> = {
    "user.login": `${actor} signed in`,
    "invitation.accepted": `${actor} accepted the invitation`,
    "member.invited": `${actor} sent a case invitation`,
    "member.role_changed": `${actor} updated a member's role`,
    "member.removed": `${actor} removed a member from the case`,
    "folder.created": `${actor} created a folder`,
    "document.uploaded": `${actor} uploaded a document`,
    "document.imported_docx": `${actor} imported a Word draft`,
    "document.downloaded": `${actor} downloaded a document`,
    "document.updated": `${actor} updated document details`,
    "version.saved": `${actor} saved a new version`,
    "version.restored": `${actor} restored an earlier version`,
    "branch.created": `${actor} created a branch`,
    "branch.deleted": `${actor} deleted a branch`,
    "comment.created": `${actor} added a comment`,
    "comment.resolved": `${actor} resolved a comment`,
    "comment.open": `${actor} reopened a comment`,
    "review_finding.corrected": `${actor} entered a key-term correction`,
    "merge_request.created": `${actor} opened a review request`,
    "merge_request.approved": `${actor} approved the merge preview`,
    "merge_request.merged": `${actor} merged the approved draft`,
    "ai_context.created": `${actor} added case AI context`,
    "ai_request.created": `${actor} requested an AI rewrite`,
    "ai_request.accepted": `${actor} accepted an AI rewrite`,
  };
  return map[action] || `${actor} performed ${action.replace(/[._]/g, " ")}`;
}

export function relativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return date.toLocaleDateString();
}

export function formatFullTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function getInitials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0].toUpperCase())
    .join("");
}

const AVATAR_COLORS = [
  "bg-indigo-600",
  "bg-emerald-600",
  "bg-amber-600",
  "bg-rose-600",
  "bg-violet-600",
];

export function avatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

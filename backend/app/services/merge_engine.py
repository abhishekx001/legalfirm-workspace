from collections import deque
import hashlib
import json

from sqlalchemy.orm import Session

from app.models import DocumentVersion


def canonical_hash(content_json: dict) -> str:
    encoded = json.dumps(content_json, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _block_text(block: dict | None) -> str:
    if not block:
        return "[DELETED]"

    def walk(node: dict) -> str:
        if node.get("type") == "text":
            return node.get("text", "")
        return "".join(walk(c) for c in node.get("content", []))

    return walk(block).strip()


def _block_signature(block: dict | None) -> str:
    if block is None:
        return "__DELETED__"
    return json.dumps(block, sort_keys=True, ensure_ascii=False)


def find_shared_base_version(db: Session, version_a_id: str, version_b_id: str) -> DocumentVersion:
    """Find the most recent shared starting version (LCA) in the DAG of DocumentVersions."""
    ancestors_a: dict[str, int] = {}
    q_a: deque[tuple[str, int]] = deque([(version_a_id, 0)])
    while q_a:
        vid, dist = q_a.popleft()
        if vid in ancestors_a:
            continue
        ancestors_a[vid] = dist
        ver = db.get(DocumentVersion, vid)
        if not ver:
            continue
        if ver.parent_version_id:
            q_a.append((ver.parent_version_id, dist + 1))
        if ver.second_parent_version_id:
            q_a.append((ver.second_parent_version_id, dist + 1))

    best_vid: str | None = None
    best_score = 10**9
    visited_b: set[str] = set()
    q_b: deque[tuple[str, int]] = deque([(version_b_id, 0)])
    while q_b:
        vid, dist_b = q_b.popleft()
        if vid in visited_b:
            continue
        visited_b.add(vid)
        if vid in ancestors_a:
            score = ancestors_a[vid] + dist_b
            if score < best_score:
                best_score = score
                best_vid = vid
        ver = db.get(DocumentVersion, vid)
        if not ver:
            continue
        if ver.parent_version_id:
            q_b.append((ver.parent_version_id, dist_b + 1))
        if ver.second_parent_version_id:
            q_b.append((ver.second_parent_version_id, dist_b + 1))

    if not best_vid:
        raise ValueError("No shared starting version found between these branches.")
    lca = db.get(DocumentVersion, best_vid)
    if not lca:
        raise ValueError("Shared starting version could not be loaded.")
    return lca


def three_way_merge_clauses(
    base_json: dict,
    source_json: dict,
    target_json: dict,
) -> tuple[dict, list[dict]]:
    """Compare base, source, and target clause-by-clause by paraId.

    Returns (combined_content_json, conflicts_list).
    """
    base_blocks = {
        b.get("attrs", {}).get("paraId"): b
        for b in base_json.get("content", [])
        if b.get("attrs", {}).get("paraId")
    }
    src_blocks = {
        b.get("attrs", {}).get("paraId"): b
        for b in source_json.get("content", [])
        if b.get("attrs", {}).get("paraId")
    }
    tgt_blocks = {
        b.get("attrs", {}).get("paraId"): b
        for b in target_json.get("content", [])
        if b.get("attrs", {}).get("paraId")
    }

    # Build ordered list of paraIds preserving target order, then base, then source additions
    ordered_ids: list[str] = []
    seen: set[str] = set()
    for block_list in (
        target_json.get("content", []),
        base_json.get("content", []),
        source_json.get("content", []),
    ):
        for b in block_list:
            pid = b.get("attrs", {}).get("paraId")
            if pid and pid not in seen:
                seen.add(pid)
                ordered_ids.append(pid)

    combined_content: list[dict] = []
    conflicts: list[dict] = []

    for pid in ordered_ids:
        b_blk = base_blocks.get(pid)
        s_blk = src_blocks.get(pid)
        t_blk = tgt_blocks.get(pid)

        b_sig = _block_signature(b_blk)
        s_sig = _block_signature(s_blk)
        t_sig = _block_signature(t_blk)

        if b_blk is None:
            # Newly added clause in one or both branches
            if s_blk is not None and t_blk is None:
                combined_content.append(s_blk)
            elif t_blk is not None and s_blk is None:
                combined_content.append(t_blk)
            elif s_sig == t_sig and s_blk is not None:
                combined_content.append(s_blk)
            else:
                conflicts.append(
                    {
                        "paragraph_id": pid,
                        "base_text": "",
                        "source_text": _block_text(s_blk),
                        "target_text": _block_text(t_blk),
                    }
                )
                if t_blk is not None:
                    combined_content.append(t_blk)
            continue

        s_changed = s_sig != b_sig
        t_changed = t_sig != b_sig

        if not s_changed and not t_changed:
            combined_content.append(b_blk)
        elif s_changed and not t_changed:
            if s_blk is not None:
                combined_content.append(s_blk)
        elif t_changed and not s_changed:
            if t_blk is not None:
                combined_content.append(t_blk)
        elif s_sig == t_sig:
            if s_blk is not None:
                combined_content.append(s_blk)
        else:
            # Both branches modified/deleted this clause differently -> conflict
            conflicts.append(
                {
                    "paragraph_id": pid,
                    "base_text": _block_text(b_blk),
                    "source_text": _block_text(s_blk),
                    "target_text": _block_text(t_blk),
                }
            )
            combined_content.append(t_blk if t_blk is not None else b_blk)

    return {"type": "doc", "content": combined_content}, conflicts

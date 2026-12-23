from datetime import datetime, timezone
import json
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit, verify_case_access
from app.models import (
    ApprovalHistory,
    Branch,
    CollabState,
    Comment,
    Document,
    DocumentVersion,
    MergeConflict,
    MergeRequest,
    User,
)
from app.services.docx_service import ensure_para_ids, extract_para_ids, tiptap_to_plain_text
from app.services.merge_engine import (
    canonical_hash,
    find_shared_base_version,
    three_way_merge_clauses,
)

router = APIRouter(prefix="/api", tags=["merges"])


class CreateBranchRequest(BaseModel):
    name: str
    from_version_id: str | None = None


class RestoreVersionRequest(BaseModel):
    version_id: str
    change_note: str | None = None


class CreateMergeRequestBody(BaseModel):
    source_branch_id: str
    target_branch_id: str


class ResolveConflictBody(BaseModel):
    chosen_side: str  # source | target | custom
    chosen_text: str | None = None
    resolution_reason: str


class ReviewActionBody(BaseModel):
    note: str = ""
    client_mutation_id: str | None = None


class ExecuteMergeBody(BaseModel):
    client_mutation_id: str | None = None
    simulate_crash: bool = False


def _get_doc_or_403(db: Session, user: User, doc_id: str, permission: str) -> Document:
    doc = db.get(Document, doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, doc.case_id, permission)
    return doc


@router.post("/documents/{doc_id}/branches")
def create_branch(
    doc_id: str,
    payload: CreateBranchRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "branch")
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Branch name is required")

    existing = db.query(Branch).filter(Branch.document_id == doc_id, Branch.name == name).first()
    if existing:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Branch name already exists")

    base_ver = None
    if payload.from_version_id:
        base_ver = db.get(DocumentVersion, payload.from_version_id)
    else:
        main_b = db.query(Branch).filter(Branch.document_id == doc_id, Branch.name == "main").first()
        if main_b and main_b.head_version_id:
            base_ver = db.get(DocumentVersion, main_b.head_version_id)

    if not base_ver or base_ver.document_id != doc_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Starting version not found")

    branch = Branch(
        document_id=doc_id,
        case_id=doc.case_id,
        name=name,
        base_version_id=base_ver.id,
        created_by=user.id,
    )
    db.add(branch)
    db.flush()

    initial_ver = DocumentVersion(
        document_id=doc_id,
        branch_id=branch.id,
        version_number=1,
        parent_version_id=base_ver.id,
        content_json=base_ver.content_json,
        content_text=base_ver.content_text,
        author_id=user.id,
        change_note=f"Branched '{name}' from v{base_ver.version_number}",
    )
    db.add(initial_ver)
    db.flush()
    branch.head_version_id = initial_ver.id

    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="branch.created",
        target_type="branch",
        target_id=branch.id,
        detail={"name": name, "from_version_id": base_ver.id},
    )
    db.commit()
    return {
        "id": branch.id,
        "name": branch.name,
        "base_version_id": branch.base_version_id,
        "head_version_id": branch.head_version_id,
    }


@router.delete("/documents/{doc_id}/branches/{branch_id}")
def delete_branch(
    doc_id: str,
    branch_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "branch")
    branch = db.get(Branch, branch_id)
    if not branch or branch.document_id != doc_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch not found")
    if branch.name == "main":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot delete the main branch")

    # Clean up merge requests referencing this branch, then comments/versions/branch
    mrs = (
        db.query(MergeRequest)
        .filter(
            (MergeRequest.source_branch_id == branch_id)
            | (MergeRequest.target_branch_id == branch_id)
        )
        .all()
    )
    for m in mrs:
        db.delete(m)
    db.query(Comment).filter(Comment.branch_id == branch_id).delete()
    db.query(DocumentVersion).filter(DocumentVersion.branch_id == branch_id).delete()
    db.delete(branch)
    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="branch.deleted",
        target_type="branch",
        target_id=branch_id,
    )
    db.commit()
    return {"status": "deleted", "branch_id": branch_id}


@router.post("/documents/{doc_id}/branches/{branch_id}/restore")
def restore_version_to_branch(
    doc_id: str,
    branch_id: str,
    payload: RestoreVersionRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Restore an older version as a new immutable version on the branch."""
    doc = _get_doc_or_403(db, user, doc_id, "edit")
    branch = db.get(Branch, branch_id)
    target_ver = db.get(DocumentVersion, payload.version_id)
    if not branch or branch.document_id != doc_id or not target_ver or target_ver.document_id != doc_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch or version not found")

    latest = (
        db.query(DocumentVersion)
        .filter(DocumentVersion.branch_id == branch.id)
        .order_by(DocumentVersion.version_number.desc())
        .first()
    )
    next_num = (latest.version_number + 1) if latest else 1

    restored = DocumentVersion(
        document_id=doc_id,
        branch_id=branch.id,
        version_number=next_num,
        parent_version_id=branch.head_version_id,
        content_json=target_ver.content_json,
        content_text=target_ver.content_text,
        author_id=user.id,
        change_note=payload.change_note or f"Restored text from v{target_ver.version_number}",
    )
    db.add(restored)
    db.flush()
    branch.head_version_id = restored.id
    db.query(CollabState).filter(CollabState.branch_id == branch.id).delete()

    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="version.restored",
        target_type="document_version",
        target_id=restored.id,
        detail={"restored_from": target_ver.id, "version_number": next_num},
    )
    db.commit()
    return {"version_id": restored.id, "version_number": restored.version_number}


@router.post("/documents/{doc_id}/merge-requests")
def create_merge_request(
    doc_id: str,
    payload: CreateMergeRequestBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "branch")
    src_branch = db.get(Branch, payload.source_branch_id)
    tgt_branch = db.get(Branch, payload.target_branch_id)
    if (
        not src_branch
        or not tgt_branch
        or src_branch.document_id != doc_id
        or tgt_branch.document_id != doc_id
        or src_branch.id == tgt_branch.id
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid source or target branch")

    if not src_branch.head_version_id or not tgt_branch.head_version_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Branches must have saved versions")

    try:
        base_ver = find_shared_base_version(db, src_branch.head_version_id, tgt_branch.head_version_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    src_ver = db.get(DocumentVersion, src_branch.head_version_id)
    tgt_ver = db.get(DocumentVersion, tgt_branch.head_version_id)
    assert src_ver and tgt_ver

    combined_json, conflicts = three_way_merge_clauses(
        json.loads(base_ver.content_json),
        json.loads(src_ver.content_json),
        json.loads(tgt_ver.content_json),
    )
    combined_json = ensure_para_ids(combined_json)
    c_hash = canonical_hash(combined_json)

    mr = MergeRequest(
        case_id=doc.case_id,
        document_id=doc_id,
        source_branch_id=src_branch.id,
        target_branch_id=tgt_branch.id,
        base_version_id=base_ver.id,
        source_version_id=src_ver.id,
        target_version_id=tgt_ver.id,
        combined_content_json=json.dumps(combined_json, ensure_ascii=False),
        combined_hash=c_hash,
        status="in_review",
        created_by=user.id,
    )
    db.add(mr)
    db.flush()

    for c in conflicts:
        db.add(
            MergeConflict(
                merge_request_id=mr.id,
                paragraph_id=c["paragraph_id"],
                base_text=c["base_text"],
                source_text=c["source_text"],
                target_text=c["target_text"],
            )
        )

    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="merge_request.created",
        target_type="merge_request",
        target_id=mr.id,
        detail={"conflicts": len(conflicts), "base_version_id": base_ver.id},
    )
    db.commit()
    return {
        "id": mr.id,
        "status": mr.status,
        "base_version_id": base_ver.id,
        "conflicts_count": len(conflicts),
    }


@router.get("/documents/{doc_id}/merge-requests")
def list_merge_requests(
    doc_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _get_doc_or_403(db, user, doc_id, "read")
    mrs = (
        db.query(MergeRequest)
        .filter(MergeRequest.document_id == doc_id)
        .order_by(MergeRequest.created_at.desc())
        .all()
    )
    branch_map = {b.id: b.name for b in db.query(Branch).filter(Branch.document_id == doc_id).all()}
    return {
        "merge_requests": [
            {
                "id": m.id,
                "source_branch_id": m.source_branch_id,
                "source_branch_name": branch_map.get(m.source_branch_id, ""),
                "target_branch_id": m.target_branch_id,
                "target_branch_name": branch_map.get(m.target_branch_id, ""),
                "status": m.status,
                "base_version_id": m.base_version_id,
                "created_at": m.created_at.isoformat(),
            }
            for m in mrs
        ]
    }


@router.get("/merge-requests/{mr_id}")
def get_merge_request_detail(
    mr_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "read")

    src_branch = db.get(Branch, mr.source_branch_id)
    tgt_branch = db.get(Branch, mr.target_branch_id)
    conflicts = db.query(MergeConflict).filter(MergeConflict.merge_request_id == mr.id).all()
    approvals = (
        db.query(ApprovalHistory)
        .filter(ApprovalHistory.merge_request_id == mr.id)
        .order_by(ApprovalHistory.created_at.desc())
        .all()
    )
    open_comments = (
        db.query(Comment)
        .filter(Comment.document_id == mr.document_id, Comment.status == "open")
        .all()
    )
    user_map = {u.id: u.name for u in db.query(User).all()}

    is_stale = bool(
        src_branch
        and tgt_branch
        and (
            src_branch.head_version_id != mr.source_version_id
            or tgt_branch.head_version_id != mr.target_version_id
        )
    )

    return {
        "id": mr.id,
        "document_id": mr.document_id,
        "source_branch_name": src_branch.name if src_branch else "",
        "target_branch_name": tgt_branch.name if tgt_branch else "",
        "base_version_id": mr.base_version_id,
        "source_version_id": mr.source_version_id,
        "target_version_id": mr.target_version_id,
        "status": mr.status,
        "review_note": mr.review_note,
        "is_stale": is_stale,
        "combined_content_json": json.loads(mr.combined_content_json),
        "combined_hash": mr.combined_hash,
        "approved_by_name": user_map.get(mr.approved_by or "", None),
        "conflicts": [
            {
                "id": c.id,
                "paragraph_id": c.paragraph_id,
                "base_text": c.base_text,
                "source_text": c.source_text,
                "target_text": c.target_text,
                "chosen_side": c.chosen_side,
                "chosen_text": c.chosen_text,
                "resolution_reason": c.resolution_reason,
                "open_comments": [
                    {"id": cm.id, "author": user_map.get(cm.author_id, ""), "body": cm.body}
                    for cm in open_comments
                    if cm.paragraph_id == c.paragraph_id
                ],
            }
            for c in conflicts
        ],
        "approval_history": [
            {
                "id": a.id,
                "approved_by_name": user_map.get(a.approved_by, ""),
                "status": a.status,
                "note": a.note,
                "combined_hash": a.combined_hash[:12],
                "created_at": a.created_at.isoformat(),
            }
            for a in approvals
        ],
    }


@router.post("/merge-requests/{mr_id}/conflicts/{conflict_id}/resolve")
def resolve_conflict(
    mr_id: str,
    conflict_id: str,
    payload: ResolveConflictBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "edit")
    if mr.status == "merged":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Merge request is already merged")

    conflict = db.get(MergeConflict, conflict_id)
    if not conflict or conflict.merge_request_id != mr.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conflict not found")

    if payload.chosen_side == "source":
        resolved_text = conflict.source_text
    elif payload.chosen_side == "target":
        resolved_text = conflict.target_text
    elif payload.chosen_side == "custom" and payload.chosen_text is not None:
        resolved_text = payload.chosen_text.strip()
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid resolution choice")

    conflict.chosen_side = payload.chosen_side
    conflict.chosen_text = resolved_text
    conflict.resolution_reason = payload.resolution_reason.strip()
    conflict.resolved_by = user.id
    conflict.resolved_at = datetime.now(timezone.utc)

    # Update combined_content_json with the chosen text
    combined = json.loads(mr.combined_content_json)
    blocks = combined.get("content", [])
    replaced = False
    for blk in blocks:
        if blk.get("attrs", {}).get("paraId") == conflict.paragraph_id:
            if resolved_text == "[DELETED]":
                blocks.remove(blk)
            else:
                blk["content"] = [{"type": "text", "text": resolved_text}]
            replaced = True
            break
    if not replaced and resolved_text != "[DELETED]":
        blocks.append(
            {
                "type": "paragraph",
                "attrs": {"paraId": conflict.paragraph_id},
                "content": [{"type": "text", "text": resolved_text}],
            }
        )

    new_hash = canonical_hash(combined)
    mr.combined_content_json = json.dumps(combined, ensure_ascii=False)
    mr.combined_hash = new_hash

    # If already approved and wording changed, supersede previous approval
    if mr.status == "approved" and mr.approved_version_hash != new_hash:
        mr.status = "in_review"
        db.query(ApprovalHistory).filter(
            ApprovalHistory.merge_request_id == mr.id,
            ApprovalHistory.status == "approved",
        ).update({"status": "superseded"})

    db.commit()
    return {"status": "resolved", "combined_hash": new_hash}


@router.post("/merge-requests/{mr_id}/request-changes")
def request_changes(
    mr_id: str,
    payload: ReviewActionBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "request_changes")
    if mr.status == "merged":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Already merged")
    mr.status = "changes_requested"
    mr.review_note = payload.note.strip()
    db.commit()
    return {"id": mr.id, "status": mr.status}


@router.post("/merge-requests/{mr_id}/refresh-preview")
def refresh_merge_preview(
    mr_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Recompute the 3-way merge preview from current branch heads and reset any stale approval."""
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "edit")
    if mr.status == "merged":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Already merged")

    src_branch = db.get(Branch, mr.source_branch_id)
    tgt_branch = db.get(Branch, mr.target_branch_id)
    assert src_branch and tgt_branch and src_branch.head_version_id and tgt_branch.head_version_id

    base_ver = find_shared_base_version(db, src_branch.head_version_id, tgt_branch.head_version_id)
    src_ver = db.get(DocumentVersion, src_branch.head_version_id)
    tgt_ver = db.get(DocumentVersion, tgt_branch.head_version_id)
    assert src_ver and tgt_ver

    combined_json, conflicts = three_way_merge_clauses(
        json.loads(base_ver.content_json),
        json.loads(src_ver.content_json),
        json.loads(tgt_ver.content_json),
    )
    combined_json = ensure_para_ids(combined_json)

    db.query(MergeConflict).filter(MergeConflict.merge_request_id == mr.id).delete()
    for c in conflicts:
        db.add(
            MergeConflict(
                merge_request_id=mr.id,
                paragraph_id=c["paragraph_id"],
                base_text=c["base_text"],
                source_text=c["source_text"],
                target_text=c["target_text"],
            )
        )

    db.query(ApprovalHistory).filter(
        ApprovalHistory.merge_request_id == mr.id,
        ApprovalHistory.status == "approved",
    ).update({"status": "superseded"})

    mr.base_version_id = base_ver.id
    mr.source_version_id = src_ver.id
    mr.target_version_id = tgt_ver.id
    mr.combined_content_json = json.dumps(combined_json, ensure_ascii=False)
    mr.combined_hash = canonical_hash(combined_json)
    mr.status = "in_review"
    mr.approved_by = None
    mr.approved_at = None
    mr.approved_version_hash = None
    db.commit()
    return {"id": mr.id, "status": mr.status, "conflicts_count": len(conflicts)}


@router.post("/merge-requests/{mr_id}/approve")
def approve_merge_request(
    mr_id: str,
    payload: ReviewActionBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "approve")

    if mr.status == "merged":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Merge request is already merged")

    # Idempotent duplicate approve check
    if (
        payload.client_mutation_id
        and mr.last_approve_mutation_id == payload.client_mutation_id
        and mr.status == "approved"
    ):
        return {"id": mr.id, "status": mr.status, "deduplicated": True}

    unresolved = (
        db.query(MergeConflict)
        .filter(MergeConflict.merge_request_id == mr.id, MergeConflict.chosen_side.is_(None))
        .count()
    )
    if unresolved > 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Resolve all conflicts before partner approval.",
        )

    src_branch = db.get(Branch, mr.source_branch_id)
    tgt_branch = db.get(Branch, mr.target_branch_id)
    if (
        not src_branch
        or not tgt_branch
        or src_branch.head_version_id != mr.source_version_id
        or tgt_branch.head_version_id != mr.target_version_id
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A branch changed since this preview was generated. Refresh preview before approving.",
        )

    if mr.status == "approved" and mr.approved_version_hash == mr.combined_hash:
        return {"id": mr.id, "status": mr.status, "deduplicated": True}

    mr.status = "approved"
    mr.approved_by = user.id
    mr.approved_at = datetime.now(timezone.utc)
    mr.approved_version_hash = mr.combined_hash
    mr.last_approve_mutation_id = payload.client_mutation_id

    db.add(
        ApprovalHistory(
            merge_request_id=mr.id,
            source_version_id=mr.source_version_id,
            target_version_id=mr.target_version_id,
            combined_hash=mr.combined_hash,
            approved_by=user.id,
            status="approved",
            note=payload.note.strip(),
        )
    )
    record_audit(
        db,
        user_id=user.id,
        case_id=mr.case_id,
        action="merge_request.approved",
        target_type="merge_request",
        target_id=mr.id,
        detail={"combined_hash": mr.combined_hash},
    )
    db.commit()
    return {"id": mr.id, "status": mr.status, "deduplicated": False}


@router.post("/merge-requests/{mr_id}/merge")
def execute_merge(
    mr_id: str,
    payload: ExecuteMergeBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    mr = db.get(MergeRequest, mr_id)
    if not mr:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, mr.case_id, "merge")

    # Idempotent duplicate merge check
    if mr.status == "merged":
        return {
            "id": mr.id,
            "status": mr.status,
            "merged_version_id": mr.merged_version_id,
            "deduplicated": True,
        }

    if mr.status != "approved" or not mr.approved_version_hash:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Partner approval is required before merging.",
        )

    src_branch = db.get(Branch, mr.source_branch_id)
    tgt_branch = db.get(Branch, mr.target_branch_id)
    branches_moved = (
        not src_branch
        or not tgt_branch
        or src_branch.head_version_id != mr.source_version_id
        or tgt_branch.head_version_id != mr.target_version_id
    )
    wording_changed = canonical_hash(json.loads(mr.combined_content_json)) != mr.approved_version_hash

    if branches_moved or wording_changed:
        # Block stale approval and record supersession in history
        mr.status = "in_review"
        db.query(ApprovalHistory).filter(
            ApprovalHistory.merge_request_id == mr.id,
            ApprovalHistory.status == "approved",
        ).update({"status": "superseded"})
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Branch or combined wording changed after approval. Fresh preview and approval required.",
        )

    # Atomic merge transaction: all records commit together or roll back together
    try:
        combined = json.loads(mr.combined_content_json)
        latest = (
            db.query(DocumentVersion)
            .filter(DocumentVersion.branch_id == tgt_branch.id)
            .order_by(DocumentVersion.version_number.desc())
            .first()
        )
        next_num = (latest.version_number + 1) if latest else 1

        merged_ver = DocumentVersion(
            id=str(uuid.uuid4()),
            document_id=mr.document_id,
            branch_id=tgt_branch.id,
            version_number=next_num,
            parent_version_id=tgt_branch.head_version_id,
            second_parent_version_id=src_branch.head_version_id,
            content_json=mr.combined_content_json,
            content_text=tiptap_to_plain_text(combined),
            author_id=user.id,
            change_note=f"Merged '{src_branch.name}' into '{tgt_branch.name}' (approved by {user.name})",
        )
        db.add(merged_ver)
        db.flush()

        tgt_branch.head_version_id = merged_ver.id
        db.query(CollabState).filter(CollabState.branch_id == tgt_branch.id).delete()
        mr.status = "merged"
        mr.merged_version_id = merged_ver.id
        mr.last_merge_mutation_id = payload.client_mutation_id

        active_para_ids = extract_para_ids(combined)
        for c in db.query(Comment).filter(Comment.branch_id == tgt_branch.id).all():
            c.location_status = "anchored" if c.paragraph_id in active_para_ids else "unresolved"

        record_audit(
            db,
            user_id=user.id,
            case_id=mr.case_id,
            action="merge_request.merged",
            target_type="merge_request",
            target_id=mr.id,
            detail={
                "merged_version_id": merged_ver.id,
                "source_version_id": mr.source_version_id,
                "target_version_id": mr.target_version_id,
            },
        )

        if payload.simulate_crash:
            raise RuntimeError("Simulated backend crash during atomic merge commit")

        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Merge rolled back cleanly without partial changes: {exc}",
        )

    return {
        "id": mr.id,
        "status": mr.status,
        "merged_version_id": mr.merged_version_id,
        "deduplicated": False,
    }

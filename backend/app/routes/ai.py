from datetime import datetime, timezone
import json
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit, verify_case_access
from app.models import (
    AIRequest,
    Branch,
    CaseContextItem,
    CollabState,
    Comment,
    Document,
    DocumentVersion,
    User,
)
from app.services.ai_service import (
    ALLOWED_AI_SERVICES,
    check_context_still_valid,
    find_paragraph_text,
    generate_demo_rewrite,
    replace_paragraph_text,
)
from app.services.docx_service import ensure_para_ids, extract_para_ids, tiptap_to_plain_text

router = APIRouter(prefix="/api", tags=["ai"])


class ContextCreateBody(BaseModel):
    source_name: str
    content: str
    allow_ai_send: bool = True


class ContextUpdateBody(BaseModel):
    content: str | None = None
    allow_ai_send: bool | None = None


class CreateAIRequestBody(BaseModel):
    branch_id: str
    paragraph_id: str
    selected_text: str
    instruction: str = "Make this clause clearer."
    service_name: str = "demo-legal-ai"
    simulate_mode: str = "normal"  # normal | delayed | fail


class DeliverReplyBody(BaseModel):
    attempt_token: str | None = None
    proposed_text: str | None = None


class FeedbackBody(BaseModel):
    feedback: str = ""


def _serialize_ai_req(req: AIRequest) -> dict:
    return {
        "id": req.id,
        "case_id": req.case_id,
        "document_id": req.document_id,
        "branch_id": req.branch_id,
        "input_version_id": req.input_version_id,
        "paragraph_id": req.paragraph_id,
        "selected_text": req.selected_text,
        "instruction": req.instruction,
        "service_name": req.service_name,
        "attempt_number": req.attempt_number,
        "attempt_token": req.attempt_token,
        "status": req.status,
        "progress": req.progress,
        "proposed_text": req.proposed_text,
        "source_refs": json.loads(req.source_refs_json or "[]"),
        "error_message": req.error_message,
        "feedback": req.feedback,
        "applied_version_id": req.applied_version_id,
        "previous_version_id": req.previous_version_id,
        "created_at": req.created_at.isoformat(),
    }


@router.get("/cases/{case_id}/ai-context")
def list_case_context(case_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    verify_case_access(db, user, case_id, "read")
    items = (
        db.query(CaseContextItem)
        .filter(CaseContextItem.case_id == case_id, CaseContextItem.deleted_at.is_(None))
        .order_by(CaseContextItem.updated_at.desc())
        .all()
    )
    return {
        "items": [
            {
                "id": i.id,
                "source_name": i.source_name,
                "content": i.content,
                "allow_ai_send": i.allow_ai_send,
                "updated_at": i.updated_at.isoformat(),
            }
            for i in items
        ]
    }


@router.post("/cases/{case_id}/ai-context")
def add_case_context(
    case_id: str,
    payload: ContextCreateBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "edit")
    item = CaseContextItem(
        case_id=case_id,
        source_name=payload.source_name.strip(),
        content=payload.content.strip(),
        allow_ai_send=payload.allow_ai_send,
        created_by=user.id,
    )
    db.add(item)
    db.flush()
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="ai_context.created",
        target_type="case_context",
        target_id=item.id,
    )
    db.commit()
    return {"id": item.id, "source_name": item.source_name, "allow_ai_send": item.allow_ai_send}


@router.patch("/ai-context/{item_id}")
def update_case_context(
    item_id: str,
    payload: ContextUpdateBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    item = db.get(CaseContextItem, item_id)
    if not item or item.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, item.case_id, "edit")
    if payload.content is not None:
        item.content = payload.content.strip()
    if payload.allow_ai_send is not None:
        item.allow_ai_send = payload.allow_ai_send
    db.commit()
    return {"id": item.id, "content": item.content, "allow_ai_send": item.allow_ai_send}


@router.delete("/ai-context/{item_id}")
def delete_case_context(
    item_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    item = db.get(CaseContextItem, item_id)
    if not item or item.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, item.case_id, "edit")
    item.deleted_at = datetime.now(timezone.utc)
    db.commit()
    return {"status": "deleted", "id": item.id}


@router.get("/documents/{doc_id}/ai-requests")
def list_ai_requests(
    doc_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = db.get(Document, doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, doc.case_id, "read")
    reqs = (
        db.query(AIRequest)
        .filter(AIRequest.document_id == doc_id)
        .order_by(AIRequest.created_at.desc())
        .all()
    )
    return {"requests": [_serialize_ai_req(r) for r in reqs]}


@router.post("/documents/{doc_id}/ai-requests")
def create_ai_request(
    doc_id: str,
    payload: CreateAIRequestBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = db.get(Document, doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, doc.case_id, "edit")

    if payload.service_name not in ALLOWED_AI_SERVICES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"AI service '{payload.service_name}' is not authorised to receive case data.",
        )

    branch = db.get(Branch, payload.branch_id)
    if not branch or branch.document_id != doc_id or not branch.head_version_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch not found")

    # Collect ONLY case-scoped context items explicitly allowed for AI
    allowed_ctx = (
        db.query(CaseContextItem)
        .filter(
            CaseContextItem.case_id == doc.case_id,
            CaseContextItem.deleted_at.is_(None),
            CaseContextItem.allow_ai_send.is_(True),
        )
        .all()
    )
    ctx_snapshot = [
        {"id": c.id, "source_name": c.source_name, "content": c.content} for c in allowed_ctx
    ]
    source_refs = [c.source_name for c in allowed_ctx] or [doc.title]

    req = AIRequest(
        case_id=doc.case_id,
        document_id=doc_id,
        branch_id=branch.id,
        input_version_id=branch.head_version_id,
        paragraph_id=payload.paragraph_id,
        selected_text=payload.selected_text.strip(),
        instruction=payload.instruction.strip(),
        service_name=payload.service_name,
        attempt_number=1,
        attempt_token=str(uuid.uuid4()),
        context_snapshot_json=json.dumps(ctx_snapshot, ensure_ascii=False),
        source_refs_json=json.dumps(source_refs, ensure_ascii=False),
        created_by=user.id,
    )

    if payload.simulate_mode == "fail":
        req.status = "failed"
        req.progress = 30
        req.error_message = "Demo AI service returned a simulated error. Safe to retry."
    elif payload.simulate_mode == "delayed":
        req.status = "running"
        req.progress = 45
    else:
        req.status = "waiting_for_review"
        req.progress = 100
        req.proposed_text = generate_demo_rewrite(payload.selected_text, payload.instruction)

    db.add(req)
    db.flush()
    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="ai_request.created",
        target_type="ai_request",
        target_id=req.id,
        detail={"status": req.status, "branch_id": branch.id},
    )
    db.commit()
    return _serialize_ai_req(req)


@router.post("/ai-requests/{req_id}/deliver")
def deliver_ai_reply(
    req_id: str,
    payload: DeliverReplyBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Deliver a delayed or simulated AI reply, enforcing attempt_token, cancellation, version, context, and permissions."""
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")

    # 1. Cancelled or already completed/rejected check
    if req.status == "cancelled":
        return {"delivered": False, "reason": "Request was cancelled; reply ignored.", "request": _serialize_ai_req(req)}
    if req.status in ("completed", "waiting_for_review") and payload.attempt_token == req.attempt_token:
        return {"delivered": False, "reason": "Duplicate reply ignored.", "request": _serialize_ai_req(req)}

    # 2. Attempt token check (blocks late attempt-1 reply after attempt-2 retry started)
    if payload.attempt_token and payload.attempt_token != req.attempt_token:
        return {
            "delivered": False,
            "reason": "Stale attempt reply ignored; does not match active attempt.",
            "request": _serialize_ai_req(req),
        }

    # 3. Version & selection check (blocks overwriting newer human edits)
    branch = db.get(Branch, req.branch_id)
    if not branch or branch.head_version_id != req.input_version_id:
        req.status = "stale"
        req.error_message = "Document changed while AI was working. Proposal marked stale and cannot overwrite newer text."
        db.commit()
        return {"delivered": False, "reason": req.error_message, "request": _serialize_ai_req(req)}

    # 4. Context check (warns if case context was deleted or modified)
    ctx_ok, ctx_err = check_context_still_valid(db, req.case_id, req.context_snapshot_json)
    if not ctx_ok:
        req.status = "stale"
        req.error_message = f"Case context changed while AI was working: {ctx_err}"
        db.commit()
        return {"delivered": False, "reason": req.error_message, "request": _serialize_ai_req(req)}

    req.proposed_text = payload.proposed_text or generate_demo_rewrite(req.selected_text, req.instruction)
    req.status = "waiting_for_review"
    req.progress = 100
    db.commit()
    return {"delivered": True, "request": _serialize_ai_req(req)}


@router.post("/ai-requests/{req_id}/cancel")
def cancel_ai_request(
    req_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")
    if req.status == "completed":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Already completed")
    req.status = "cancelled"
    req.progress = 0
    db.commit()
    return _serialize_ai_req(req)


@router.post("/ai-requests/{req_id}/retry")
def retry_ai_request(
    req_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")

    branch = db.get(Branch, req.branch_id)
    if not branch or not branch.head_version_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch not found")

    req.attempt_number += 1
    req.attempt_token = str(uuid.uuid4())
    req.input_version_id = branch.head_version_id
    req.status = "waiting_for_review"
    req.progress = 100
    req.error_message = None
    req.proposed_text = generate_demo_rewrite(req.selected_text, req.instruction)
    db.commit()
    return _serialize_ai_req(req)


@router.post("/ai-requests/{req_id}/accept")
def accept_ai_proposal(
    req_id: str,
    payload: FeedbackBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")

    if req.status == "completed":
        return {"deduplicated": True, "request": _serialize_ai_req(req)}
    if req.status != "waiting_for_review" or not req.proposed_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot accept proposal in state '{req.status}'.",
        )

    branch = db.get(Branch, req.branch_id)
    if not branch or branch.head_version_id != req.input_version_id:
        req.status = "stale"
        req.error_message = "Draft version changed before acceptance; stale AI proposal blocked."
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=req.error_message)

    ctx_ok, ctx_err = check_context_still_valid(db, req.case_id, req.context_snapshot_json)
    if not ctx_ok:
        req.status = "stale"
        req.error_message = f"Case context changed before acceptance: {ctx_err}"
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=req.error_message)

    head_ver = db.get(DocumentVersion, branch.head_version_id)
    assert head_ver
    content_json = json.loads(head_ver.content_json)
    current_para = find_paragraph_text(content_json, req.paragraph_id)
    if current_para is None or req.selected_text not in current_para:
        req.status = "stale"
        req.error_message = "Target paragraph changed or was deleted; stale AI proposal blocked."
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=req.error_message)

    updated_json = ensure_para_ids(replace_paragraph_text(content_json, req.paragraph_id, req.proposed_text))
    new_ver = DocumentVersion(
        document_id=req.document_id,
        branch_id=branch.id,
        version_number=head_ver.version_number + 1,
        parent_version_id=head_ver.id,
        content_json=json.dumps(updated_json, ensure_ascii=False),
        content_text=tiptap_to_plain_text(updated_json),
        author_id=user.id,
        change_note=f"Accepted AI rewrite (request {req.id[:8]})",
    )
    db.add(new_ver)
    db.flush()

    branch.head_version_id = new_ver.id
    db.query(CollabState).filter(CollabState.branch_id == branch.id).delete()

    active_para_ids = extract_para_ids(updated_json)
    for c in db.query(Comment).filter(Comment.branch_id == branch.id).all():
        c.location_status = "anchored" if c.paragraph_id in active_para_ids else "unresolved"

    req.status = "completed"
    req.feedback = payload.feedback.strip() or None
    req.previous_version_id = head_ver.id
    req.applied_version_id = new_ver.id

    record_audit(
        db,
        user_id=user.id,
        case_id=req.case_id,
        action="ai_request.accepted",
        target_type="document_version",
        target_id=new_ver.id,
        detail={"ai_request_id": req.id},
    )
    db.commit()
    return {"deduplicated": False, "request": _serialize_ai_req(req)}


@router.post("/ai-requests/{req_id}/reject")
def reject_ai_proposal(
    req_id: str,
    payload: FeedbackBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")
    req.status = "rejected"
    req.feedback = payload.feedback.strip() or None
    db.commit()
    return _serialize_ai_req(req)


@router.post("/ai-requests/{req_id}/undo")
def undo_ai_proposal(
    req_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.get(AIRequest, req_id)
    if not req:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, req.case_id, "edit")
    if req.status != "completed" or not req.previous_version_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nothing to undo")

    branch = db.get(Branch, req.branch_id)
    prev_ver = db.get(DocumentVersion, req.previous_version_id)
    head_ver = db.get(DocumentVersion, branch.head_version_id) if branch and branch.head_version_id else None
    if not branch or not prev_ver or not head_ver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")

    undo_ver = DocumentVersion(
        document_id=req.document_id,
        branch_id=branch.id,
        version_number=head_ver.version_number + 1,
        parent_version_id=head_ver.id,
        content_json=prev_ver.content_json,
        content_text=prev_ver.content_text,
        author_id=user.id,
        change_note=f"Undo AI rewrite (restored v{prev_ver.version_number})",
    )
    db.add(undo_ver)
    db.flush()
    branch.head_version_id = undo_ver.id
    db.query(CollabState).filter(CollabState.branch_id == branch.id).delete()
    req.status = "rejected"
    req.feedback = "Undone by user"
    db.commit()
    return {"undone_version_id": undo_ver.id, "version_number": undo_ver.version_number}

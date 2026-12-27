from datetime import datetime, timezone
import json

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit, verify_case_access
from app.models import Branch, Comment, Document, DocumentVersion, ReviewFinding, User
from app.services.docx_service import (
    docx_bytes_to_tiptap,
    ensure_para_ids,
    extract_para_ids,
    tiptap_to_docx_bytes,
    tiptap_to_plain_text,
)
from app.services.review_service import extract_review_findings_for_case, get_source_availability
from app.services.storage import (
    compute_sha256,
    extract_text_from_bytes,
    save_encrypted_file,
    validate_upload,
)

router = APIRouter(prefix="/api", tags=["editor"])


class SaveVersionRequest(BaseModel):
    branch_id: str | None = None
    content_json: dict
    change_note: str = "Autosaved edit"
    client_mutation_id: str | None = None


class CreateCommentRequest(BaseModel):
    branch_id: str
    version_id: str
    paragraph_id: str
    quote_text: str = ""
    body: str


class UpdateCommentRequest(BaseModel):
    status: str | None = None  # open | resolved
    body: str | None = None


class CorrectionRequest(BaseModel):
    lawyer_correction: str


def _get_doc_or_403(db: Session, user: User, doc_id: str, permission: str) -> Document:
    doc = db.get(Document, doc_id)
    if not doc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, doc.case_id, permission)
    return doc


@router.get("/documents/{doc_id}/editor")
def get_editor_state(
    doc_id: str,
    branch_id: str | None = Query(None),
    version_id: str | None = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "read")
    branches = db.query(Branch).filter(Branch.document_id == doc_id).order_by(Branch.created_at.asc()).all()
    if not branches:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Document has no editable branch")

    active_branch = next((b for b in branches if b.id == branch_id), None) if branch_id else branches[0]
    if not active_branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch not found")

    versions = (
        db.query(DocumentVersion)
        .filter(DocumentVersion.branch_id == active_branch.id)
        .order_by(DocumentVersion.version_number.desc())
        .all()
    )
    active_ver = (
        next((v for v in versions if v.id == version_id), None)
        if version_id
        else (next((v for v in versions if v.id == active_branch.head_version_id), None) or (versions[0] if versions else None))
    )
    if not active_ver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")

    comments = (
        db.query(Comment)
        .filter(Comment.document_id == doc_id, Comment.branch_id == active_branch.id)
        .order_by(Comment.created_at.asc())
        .all()
    )
    user_map = {u.id: u.name for u in db.query(User).all()}

    return {
        "document": {
            "id": doc.id,
            "case_id": doc.case_id,
            "title": doc.title,
            "original_filename": doc.original_filename,
            "source_revision": doc.source_revision,
            "is_archived": doc.is_archived,
        },
        "branches": [
            {
                "id": b.id,
                "name": b.name,
                "base_version_id": b.base_version_id,
                "head_version_id": b.head_version_id,
            }
            for b in branches
        ],
        "active_branch": {
            "id": active_branch.id,
            "name": active_branch.name,
            "head_version_id": active_branch.head_version_id,
        },
        "active_version": {
            "id": active_ver.id,
            "version_number": active_ver.version_number,
            "content_json": json.loads(active_ver.content_json),
            "author_id": active_ver.author_id,
            "author_name": user_map.get(active_ver.author_id or "", "Unknown"),
            "change_note": active_ver.change_note,
            "created_at": active_ver.created_at.isoformat(),
        },
        "versions": [
            {
                "id": v.id,
                "version_number": v.version_number,
                "author_name": user_map.get(v.author_id or "", "Unknown"),
                "change_note": v.change_note,
                "created_at": v.created_at.isoformat(),
            }
            for v in versions
        ],
        "comments": [
            {
                "id": c.id,
                "branch_id": c.branch_id,
                "version_id": c.version_id,
                "paragraph_id": c.paragraph_id,
                "quote_text": c.quote_text,
                "body": c.body,
                "status": c.status,
                "location_status": c.location_status,
                "author_id": c.author_id,
                "author_name": user_map.get(c.author_id, "Unknown"),
                "created_at": c.created_at.isoformat(),
            }
            for c in comments
        ],
    }


@router.post("/documents/{doc_id}/versions")
def save_new_version(
    doc_id: str,
    payload: SaveVersionRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "edit")
    branch = (
        db.get(Branch, payload.branch_id)
        if payload.branch_id
        else db.query(Branch).filter(Branch.document_id == doc_id, Branch.name == "main").first()
    )
    if not branch or branch.document_id != doc_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Branch not found")

    # Idempotency check for retries (also used in Task 03)
    if payload.client_mutation_id:
        existing_ver = (
            db.query(DocumentVersion)
            .filter(
                DocumentVersion.branch_id == branch.id,
                DocumentVersion.client_mutation_id == payload.client_mutation_id,
            )
            .first()
        )
        if existing_ver:
            return {
                "version_id": existing_ver.id,
                "version_number": existing_ver.version_number,
                "deduplicated": True,
            }

    normalized_json = ensure_para_ids(payload.content_json)
    plain_text = tiptap_to_plain_text(normalized_json)

    latest = (
        db.query(DocumentVersion)
        .filter(DocumentVersion.branch_id == branch.id)
        .order_by(DocumentVersion.version_number.desc())
        .first()
    )
    next_num = (latest.version_number + 1) if latest else 1

    new_ver = DocumentVersion(
        document_id=doc_id,
        branch_id=branch.id,
        version_number=next_num,
        parent_version_id=branch.head_version_id,
        content_json=json.dumps(normalized_json, ensure_ascii=False),
        content_text=plain_text,
        author_id=user.id,
        change_note=payload.change_note.strip() or "Saved edit",
        client_mutation_id=payload.client_mutation_id,
    )
    db.add(new_ver)
    db.flush()

    branch.head_version_id = new_ver.id

    # Update comment anchoring: keep deleted-paragraph comments as 'unresolved'
    active_para_ids = extract_para_ids(normalized_json)
    branch_comments = db.query(Comment).filter(Comment.branch_id == branch.id).all()
    for c in branch_comments:
        c.location_status = "anchored" if c.paragraph_id in active_para_ids else "unresolved"

    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="version.saved",
        target_type="document_version",
        target_id=new_ver.id,
        detail={"version_number": next_num, "branch_id": branch.id},
    )
    db.commit()

    return {
        "version_id": new_ver.id,
        "version_number": new_ver.version_number,
        "deduplicated": False,
    }


@router.get("/documents/{doc_id}/export-docx")
def export_document_docx(
    doc_id: str,
    branch_id: str | None = Query(None),
    version_id: str | None = Query(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "download")
    ver = None
    if version_id:
        ver = db.get(DocumentVersion, version_id)
    else:
        branch = (
            db.get(Branch, branch_id)
            if branch_id
            else db.query(Branch).filter(Branch.document_id == doc_id, Branch.name == "main").first()
        )
        if branch and branch.head_version_id:
            ver = db.get(DocumentVersion, branch.head_version_id)

    if not ver or ver.document_id != doc_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Editable version not found")

    docx_bytes = tiptap_to_docx_bytes(json.loads(ver.content_json))
    out_name = doc.original_filename if doc.original_filename.endswith(".docx") else f"{doc.title}.docx"
    return Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="exported_{out_name}"'},
    )


@router.post("/cases/{case_id}/documents/import-docx")
async def import_docx_document(
    case_id: str,
    file: UploadFile = File(...),
    replaces_document_id: str | None = Form(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Import a DOCX file into the case. If replaces_document_id is provided, archives the old doc
    without altering or deleting its encrypted file so existing source links remain intact."""
    verify_case_access(db, user, case_id, "upload")
    raw_bytes = await file.read()
    filename = file.filename or "imported.docx"
    ext, mime_type = validate_upload(filename, raw_bytes)
    if ext != ".docx":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only .docx files are supported here")

    source_id = None
    source_rev = 1
    if replaces_document_id:
        old_doc = db.get(Document, replaces_document_id)
        if not old_doc or old_doc.case_id != case_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid replaced document")
        old_doc.is_archived = True
        source_id = old_doc.source_id
        source_rev = old_doc.source_revision + 1

    enc_path = save_encrypted_file(case_id, raw_bytes)
    extracted = extract_text_from_bytes(ext, raw_bytes)
    tiptap_doc = docx_bytes_to_tiptap(raw_bytes)

    doc = Document(
        case_id=case_id,
        source_id=source_id,
        source_revision=source_rev,
        replaces_document_id=replaces_document_id,
        title=filename,
        original_filename=filename,
        mime_type=mime_type,
        file_size=len(raw_bytes),
        sha256=compute_sha256(raw_bytes),
        encrypted_path=enc_path,
        extracted_text=extracted,
        created_by=user.id,
    )
    db.add(doc)
    db.flush()

    branch = Branch(document_id=doc.id, case_id=case_id, name="main", created_by=user.id)
    db.add(branch)
    db.flush()

    ver = DocumentVersion(
        document_id=doc.id,
        branch_id=branch.id,
        version_number=1,
        content_json=json.dumps(tiptap_doc, ensure_ascii=False),
        content_text=tiptap_to_plain_text(tiptap_doc),
        author_id=user.id,
        change_note=f"Imported DOCX (Rev {source_rev})",
    )
    db.add(ver)
    db.flush()
    branch.base_version_id = ver.id
    branch.head_version_id = ver.id

    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="document.imported_docx",
        target_type="document",
        target_id=doc.id,
        detail={"replaces_document_id": replaces_document_id, "source_revision": source_rev},
    )
    db.commit()
    return {"id": doc.id, "title": doc.title, "source_revision": doc.source_revision}


@router.post("/documents/{doc_id}/comments")
def create_comment(
    doc_id: str,
    payload: CreateCommentRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_403(db, user, doc_id, "comment")
    comment = Comment(
        case_id=doc.case_id,
        document_id=doc_id,
        branch_id=payload.branch_id,
        version_id=payload.version_id,
        paragraph_id=payload.paragraph_id,
        quote_text=payload.quote_text,
        body=payload.body.strip(),
        status="open",
        location_status="anchored",
        author_id=user.id,
    )
    db.add(comment)
    db.flush()
    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="comment.created",
        target_type="comment",
        target_id=comment.id,
    )
    db.commit()
    return {"id": comment.id, "status": comment.status, "location_status": comment.location_status}


@router.patch("/comments/{comment_id}")
def update_comment_status(
    comment_id: str,
    payload: UpdateCommentRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    comment = db.get(Comment, comment_id)
    if not comment:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, comment.case_id, "comment")

    if payload.status is not None:
        if payload.status not in ("open", "resolved"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid comment status")
        comment.status = payload.status
        record_audit(
            db,
            user_id=user.id,
            case_id=comment.case_id,
            action=f"comment.{payload.status}",
            target_type="comment",
            target_id=comment.id,
        )

    if payload.body is not None:
        if comment.author_id != user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the comment author can edit this comment",
            )
        trimmed = payload.body.strip()
        if not trimmed:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Comment body cannot be empty")
        comment.body = trimmed
        record_audit(
            db,
            user_id=user.id,
            case_id=comment.case_id,
            action="comment.edited",
            target_type="comment",
            target_id=comment.id,
        )

    db.commit()
    return {"id": comment.id, "status": comment.status, "body": comment.body}


@router.delete("/comments/{comment_id}")
def delete_comment(
    comment_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    comment = db.get(Comment, comment_id)
    if not comment:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, comment.case_id, "comment")
    if comment.author_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the comment author can delete this comment",
        )

    case_id = comment.case_id
    db.delete(comment)
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="comment.deleted",
        target_type="comment",
        target_id=comment_id,
    )
    db.commit()
    return {"status": "deleted", "id": comment_id}


@router.get("/cases/{case_id}/review-table")
def get_review_table(
    case_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "read")
    findings = extract_review_findings_for_case(db, case_id)
    user_map = {u.id: u.name for u in db.query(User).all()}

    return {
        "case_id": case_id,
        "findings": [
            {
                "id": f.id,
                "field_name": f.field_name,
                "source_label": f.source_label,
                "extracted_value": f.extracted_value,
                "source_document_id": f.source_document_id,
                "source_version_id": f.source_version_id,
                "source_quote": f.source_quote,
                "source_availability": get_source_availability(db, f.source_document_id),
                "review_status": f.review_status,
                "lawyer_correction": f.lawyer_correction,
                "corrected_by_name": user_map.get(f.corrected_by or "", None),
                "corrected_at": f.corrected_at.isoformat() if f.corrected_at else None,
            }
            for f in findings
        ],
    }


@router.patch("/review-findings/{finding_id}")
def save_lawyer_correction(
    finding_id: str,
    payload: CorrectionRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    finding = db.get(ReviewFinding, finding_id)
    if not finding:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, finding.case_id, "comment")

    finding.lawyer_correction = payload.lawyer_correction.strip()
    finding.corrected_by = user.id
    finding.corrected_at = datetime.now(timezone.utc)

    record_audit(
        db,
        user_id=user.id,
        case_id=finding.case_id,
        action="review_finding.corrected",
        target_type="review_finding",
        target_id=finding.id,
        detail={"field_name": finding.field_name},
    )
    db.commit()
    return {
        "id": finding.id,
        "lawyer_correction": finding.lawyer_correction,
        "corrected_by_name": user.name,
        "note": "Lawyer correction recorded (not partner approval)",
    }

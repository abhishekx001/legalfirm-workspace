from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit, verify_case_access
from app.models import Document, Folder, User
from app.services.storage import (
    compute_sha256,
    extract_text_from_bytes,
    read_decrypted_file,
    save_encrypted_file,
    validate_upload,
)

router = APIRouter(prefix="/api", tags=["documents"])


class CreateFolderRequest(BaseModel):
    name: str
    parent_folder_id: str | None = None


class UpdateDocumentRequest(BaseModel):
    title: str | None = None
    folder_id: str | None = None


@router.post("/cases/{case_id}/folders")
def create_folder(
    case_id: str,
    payload: CreateFolderRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "manage_folders")
    if payload.parent_folder_id:
        parent = db.get(Folder, payload.parent_folder_id)
        if not parent or parent.case_id != case_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid parent folder")

    folder = Folder(
        case_id=case_id,
        parent_folder_id=payload.parent_folder_id,
        name=payload.name.strip(),
        created_by=user.id,
    )
    db.add(folder)
    db.flush()
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="folder.created",
        target_type="folder",
        target_id=folder.id,
    )
    db.commit()
    return {"id": folder.id, "name": folder.name, "parent_folder_id": folder.parent_folder_id}


@router.post("/cases/{case_id}/documents/upload")
async def upload_document(
    case_id: str,
    file: UploadFile = File(...),
    folder_id: str | None = Form(None),
    title: str | None = Form(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "upload")
    if folder_id:
        folder = db.get(Folder, folder_id)
        if not folder or folder.case_id != case_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid folder")

    raw_bytes = await file.read()
    filename = file.filename or "document.txt"
    ext, mime_type = validate_upload(filename, raw_bytes)
    enc_path = save_encrypted_file(case_id, raw_bytes)
    extracted = extract_text_from_bytes(ext, raw_bytes)

    doc = Document(
        case_id=case_id,
        folder_id=folder_id,
        title=(title or filename).strip(),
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
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="document.uploaded",
        target_type="document",
        target_id=doc.id,
    )
    db.commit()
    return {
        "id": doc.id,
        "title": doc.title,
        "original_filename": doc.original_filename,
        "file_size": doc.file_size,
        "sha256": doc.sha256,
    }


def _get_authorized_document(db: Session, user: User, doc_id: str, permission: str) -> Document:
    doc = db.get(Document, doc_id)
    if not doc:
        # Return generic 403 so callers cannot probe whether a document ID exists
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    verify_case_access(db, user, doc.case_id, permission)
    return doc


@router.get("/documents/{doc_id}")
def get_document_metadata(doc_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    doc = _get_authorized_document(db, user, doc_id, "read")
    return {
        "id": doc.id,
        "case_id": doc.case_id,
        "folder_id": doc.folder_id,
        "source_id": doc.source_id,
        "source_revision": doc.source_revision,
        "title": doc.title,
        "original_filename": doc.original_filename,
        "mime_type": doc.mime_type,
        "file_size": doc.file_size,
        "sha256": doc.sha256,
        "is_archived": doc.is_archived,
        "extracted_text": doc.extracted_text,
    }


@router.get("/documents/{doc_id}/preview")
def preview_document(doc_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    doc = _get_authorized_document(db, user, doc_id, "preview")
    raw_bytes = read_decrypted_file(doc.encrypted_path)
    return Response(
        content=raw_bytes,
        media_type=doc.mime_type,
        headers={"Content-Disposition": f'inline; filename="{doc.original_filename}"'},
    )


@router.get("/documents/{doc_id}/download")
def download_document(doc_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    doc = _get_authorized_document(db, user, doc_id, "download")
    raw_bytes = read_decrypted_file(doc.encrypted_path)
    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="document.downloaded",
        target_type="document",
        target_id=doc.id,
    )
    db.commit()
    return Response(
        content=raw_bytes,
        media_type=doc.mime_type,
        headers={"Content-Disposition": f'attachment; filename="{doc.original_filename}"'},
    )


@router.patch("/documents/{doc_id}")
def update_document(
    doc_id: str,
    payload: UpdateDocumentRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_authorized_document(db, user, doc_id, "edit")
    if payload.title is not None:
        doc.title = payload.title.strip()
    if payload.folder_id is not None:
        if payload.folder_id != "":
            folder = db.get(Folder, payload.folder_id)
            if not folder or folder.case_id != doc.case_id:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid folder")
            doc.folder_id = payload.folder_id
        else:
            doc.folder_id = None

    record_audit(
        db,
        user_id=user.id,
        case_id=doc.case_id,
        action="document.updated",
        target_type="document",
        target_id=doc.id,
    )
    db.commit()
    return {"id": doc.id, "title": doc.title, "folder_id": doc.folder_id}

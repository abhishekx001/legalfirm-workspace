from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit, verify_case_access
from app.models import AuditLog, Branch, Case, CaseMembership, Client, Document, Folder, Invitation, MergeRequest, User
from app.services.collab_manager import collab_manager
from app.services.security import ROLE_PERMISSIONS, generate_invite_token

router = APIRouter(prefix="/api/cases", tags=["cases"])


class InviteMemberRequest(BaseModel):
    email: str
    role: str = "invited_reviewer"
    expires_hours: int = 24


class UpdateMemberRoleRequest(BaseModel):
    role: str


@router.get("")
def list_cases(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    memberships = (
        db.query(CaseMembership)
        .filter(CaseMembership.user_id == user.id, CaseMembership.revoked_at.is_(None))
        .all()
    )
    results = []
    for m in memberships:
        case = db.get(Case, m.case_id)
        if not case:
            continue
        if m.role != "invited_reviewer" and user.firm_id != case.firm_id:
            continue
        client = db.get(Client, case.client_id)
        results.append(
            {
                "id": case.id,
                "name": case.name,
                "firm_id": case.firm_id,
                "client_id": case.client_id,
                "client_name": client.name if client else "",
                "is_restricted": case.is_restricted,
                "my_role": m.role,
                "permissions": sorted(ROLE_PERMISSIONS.get(m.role, set())),
            }
        )
    return {"cases": results}


@router.get("/{case_id}")
def get_case_overview(case_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    case, membership = verify_case_access(db, user, case_id, "read")
    client = db.get(Client, case.client_id)

    folders = db.query(Folder).filter(Folder.case_id == case_id).order_by(Folder.name).all()
    docs = (
        db.query(Document)
        .filter(Document.case_id == case_id)
        .order_by(Document.created_at.asc())
        .all()
    )

    members_q = (
        db.query(CaseMembership, User)
        .join(User, CaseMembership.user_id == User.id)
        .filter(CaseMembership.case_id == case_id, CaseMembership.revoked_at.is_(None))
        .all()
    )
    activity = (
        db.query(AuditLog)
        .filter(AuditLog.case_id == case_id)
        .order_by(AuditLog.created_at.desc())
        .limit(25)
        .all()
    )

    branches = db.query(Branch).filter(Branch.case_id == case_id).all()
    mrs = db.query(MergeRequest).filter(MergeRequest.case_id == case_id).all()
    return {
        "case": {
            "id": case.id,
            "name": case.name,
            "firm_id": case.firm_id,
            "client_name": client.name if client else "",
            "is_restricted": case.is_restricted,
            "my_role": membership.role,
            "permissions": sorted(ROLE_PERMISSIONS.get(membership.role, set())),
        },
        "folders": [
            {"id": f.id, "name": f.name, "parent_folder_id": f.parent_folder_id} for f in folders
        ],
        "documents": [
            {
                "id": d.id,
                "folder_id": d.folder_id,
                "source_id": d.source_id,
                "source_revision": d.source_revision,
                "title": d.title,
                "original_filename": d.original_filename,
                "mime_type": d.mime_type,
                "file_size": d.file_size,
                "sha256": d.sha256,
                "is_archived": d.is_archived,
                "created_at": d.created_at.isoformat(),
            }
            for d in docs
        ],
        "team_members": [
            {
                "user_id": u.id,
                "name": u.name,
                "email": u.email,
                "role": m.role,
                "firm_id": u.firm_id,
            }
            for m, u in members_q
        ],
        "branches": [
            {"id": b.id, "document_id": b.document_id, "name": b.name, "head_version_id": b.head_version_id}
            for b in branches
        ],
        "review_requests": [
            {"id": m.id, "document_id": m.document_id, "status": m.status}
            for m in mrs
        ],
        "recent_activity": [
            {
                "id": a.id,
                "user_id": a.user_id,
                "action": a.action,
                "target_type": a.target_type,
                "target_id": a.target_id,
                "created_at": a.created_at.isoformat(),
            }
            for a in activity
        ],
    }


@router.get("/{case_id}/search")
def search_case_documents(
    case_id: str,
    q: str = Query(..., min_length=1, max_length=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "search")
    pattern = f"%{q.strip()}%"
    matches = (
        db.query(Document)
        .filter(
            Document.case_id == case_id,
            or_(Document.title.ilike(pattern), Document.extracted_text.ilike(pattern)),
        )
        .all()
    )
    branches = db.query(Branch).filter(Branch.case_id == case_id).all()
    mrs = db.query(MergeRequest).filter(MergeRequest.case_id == case_id).all()
    return {
        "case_id": case_id,
        "query": q,
        "results": [
            {
                "id": d.id,
                "title": d.title,
                "original_filename": d.original_filename,
                "source_revision": d.source_revision,
                "is_archived": d.is_archived,
            }
            for d in matches
        ],
    }


@router.post("/{case_id}/members/invite")
def invite_member(
    case_id: str,
    payload: InviteMemberRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "invite")
    if payload.role not in ROLE_PERMISSIONS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role")

    raw_token, token_hash = generate_invite_token()
    expires_at = datetime.now(timezone.utc) + timedelta(hours=payload.expires_hours)
    invite = Invitation(
        case_id=case_id,
        email=payload.email.strip().lower(),
        role=payload.role,
        token_hash=token_hash,
        invited_by=user.id,
        expires_at=expires_at,
    )
    db.add(invite)
    db.flush()
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="member.invited",
        target_type="invitation",
        target_id=invite.id,
        detail={"role": payload.role},
    )
    db.commit()
    branches = db.query(Branch).filter(Branch.case_id == case_id).all()
    mrs = db.query(MergeRequest).filter(MergeRequest.case_id == case_id).all()
    return {
        "invitation_id": invite.id,
        "token": raw_token,
        "expires_at": expires_at.isoformat(),
        "role": payload.role,
    }


@router.patch("/{case_id}/members/{target_user_id}")
def update_member_role(
    case_id: str,
    target_user_id: str,
    payload: UpdateMemberRoleRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "manage_members")
    if payload.role not in ROLE_PERMISSIONS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role")

    membership = (
        db.query(CaseMembership)
        .filter(
            CaseMembership.case_id == case_id,
            CaseMembership.user_id == target_user_id,
            CaseMembership.revoked_at.is_(None),
        )
        .first()
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found")

    old_role = membership.role
    membership.role = payload.role
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="member.role_changed",
        target_type="user",
        target_id=target_user_id,
        detail={"old_role": old_role, "new_role": payload.role},
    )
    db.commit()
    branches = db.query(Branch).filter(Branch.case_id == case_id).all()
    mrs = db.query(MergeRequest).filter(MergeRequest.case_id == case_id).all()
    return {"user_id": target_user_id, "role": membership.role}


@router.delete("/{case_id}/members/{target_user_id}")
async def remove_member(
    case_id: str,
    target_user_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verify_case_access(db, user, case_id, "manage_members")
    if target_user_id == user.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot remove yourself from the case")

    membership = (
        db.query(CaseMembership)
        .filter(
            CaseMembership.case_id == case_id,
            CaseMembership.user_id == target_user_id,
            CaseMembership.revoked_at.is_(None),
        )
        .first()
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found")

    membership.revoked_at = datetime.now(timezone.utc)
    record_audit(
        db,
        user_id=user.id,
        case_id=case_id,
        action="member.removed",
        target_type="user",
        target_id=target_user_id,
    )
    db.commit()
    await collab_manager.revoke_user_case_connections(case_id, target_user_id)
    branches = db.query(Branch).filter(Branch.case_id == case_id).all()
    mrs = db.query(MergeRequest).filter(MergeRequest.case_id == case_id).all()
    return {"status": "removed", "user_id": target_user_id}

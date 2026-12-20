from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user, record_audit
from app.models import CaseMembership, Firm, Invitation, User
from app.services.security import ROLE_PERMISSIONS, create_access_token, hash_token, verify_password

router = APIRouter(prefix="/api", tags=["auth"])


class LoginRequest(BaseModel):
    email: str
    password: str


class AcceptInviteRequest(BaseModel):
    token: str


@router.post("/auth/login")
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == payload.email.strip().lower()).first()
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")

    firm = db.get(Firm, user.firm_id)
    token = create_access_token(user.id, user.firm_id)
    record_audit(
        db,
        user_id=user.id,
        case_id=None,
        action="user.login",
        target_type="user",
        target_id=user.id,
    )
    db.commit()
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "firm_id": user.firm_id,
            "firm_name": firm.name if firm else "",
            "firm_role": user.firm_role,
        },
    }


@router.get("/auth/me")
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    firm = db.get(Firm, user.firm_id)
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "firm_id": user.firm_id,
        "firm_name": firm.name if firm else "",
        "firm_role": user.firm_role,
        "role_permissions": sorted(ROLE_PERMISSIONS.get(user.firm_role, set())),
    }


@router.post("/invitations/accept")
def accept_invitation(
    payload: AcceptInviteRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    token_hash = hash_token(payload.token)
    invite = db.query(Invitation).filter(Invitation.token_hash == token_hash).first()
    if not invite:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid invitation token")
    if invite.used_at is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation has already been used")
    now = datetime.now(timezone.utc)
    if invite.expires_at < now:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation has expired")
    if invite.email.lower() != user.email.lower():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invitation does not match your account")

    existing = (
        db.query(CaseMembership)
        .filter(CaseMembership.case_id == invite.case_id, CaseMembership.user_id == user.id)
        .first()
    )
    if existing:
        existing.role = invite.role
        existing.revoked_at = None
        existing.granted_by = invite.invited_by
    else:
        db.add(
            CaseMembership(
                case_id=invite.case_id,
                user_id=user.id,
                role=invite.role,
                granted_by=invite.invited_by,
            )
        )

    invite.used_at = now
    record_audit(
        db,
        user_id=user.id,
        case_id=invite.case_id,
        action="invitation.accepted",
        target_type="invitation",
        target_id=invite.id,
        detail={"role": invite.role},
    )
    db.commit()
    return {"status": "accepted", "case_id": invite.case_id, "role": invite.role}

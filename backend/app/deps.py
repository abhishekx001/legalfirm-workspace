import json
from typing import Any

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import AuditLog, Case, CaseMembership, User
from app.services.security import ROLE_PERMISSIONS, decode_access_token

bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if not credentials or not credentials.credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    try:
        payload = decode_access_token(credentials.credentials)
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")

    user = db.get(User, user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account inactive or not found")
    return user


def verify_case_access(
    db: Session,
    user: User,
    case_id: str,
    required_permission: str | None = None,
) -> tuple[Case, CaseMembership]:
    """Enforce both firm membership and active case permission on the server.

    Never leaks private case or document details in error messages.
    """
    case = db.get(Case, case_id)
    if not case:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    membership = (
        db.query(CaseMembership)
        .filter(
            CaseMembership.case_id == case_id,
            CaseMembership.user_id == user.id,
            CaseMembership.revoked_at.is_(None),
        )
        .first()
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    # Firm boundary check: regular firm members must belong to the case's firm.
    # Invited reviewers are explicitly scoped to their single CaseMembership.
    if membership.role != "invited_reviewer" and user.firm_id != case.firm_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    if required_permission:
        allowed = ROLE_PERMISSIONS.get(membership.role, set())
        if required_permission not in allowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient role permissions")

    return case, membership


def record_audit(
    db: Session,
    *,
    user_id: str | None,
    case_id: str | None,
    action: str,
    target_type: str,
    target_id: str,
    detail: dict[str, Any] | None = None,
) -> None:
    """Record an operational audit entry without sensitive document text or secrets."""
    entry = AuditLog(
        user_id=user_id,
        case_id=case_id,
        action=action,
        target_type=target_type,
        target_id=target_id,
        detail_json=json.dumps(detail or {}),
    )
    db.add(entry)

from datetime import datetime, timedelta, timezone
import hashlib
import secrets

import jwt
from pwdlib import PasswordHash

from app.config import settings

password_hasher = PasswordHash.recommended()

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "partner": {
        "read",
        "edit",
        "upload",
        "manage_folders",
        "search",
        "preview",
        "download",
        "comment",
        "branch",
        "request_review",
        "request_changes",
        "approve",
        "merge",
        "manage_members",
        "invite",
    },
    "editor": {
        "read",
        "edit",
        "upload",
        "manage_folders",
        "search",
        "preview",
        "download",
        "comment",
        "branch",
        "request_review",
        "request_changes",
    },
    "invited_reviewer": {
        "read",
        "search",
        "preview",
        "download",
        "comment",
        "request_changes",
    },
}


def hash_password(plain: str) -> str:
    return password_hasher.hash(plain)


def verify_password(plain: str, hashed: str) -> bool:
    return password_hasher.verify(plain, hashed)


def create_access_token(user_id: str, firm_id: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "firm_id": firm_id,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)).timestamp()),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> dict:
    return jwt.decode(token, settings.JWT_SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])


def generate_invite_token() -> tuple[str, str]:
    """Return (raw_token, sha256_hash) so only the hash is stored in DB."""
    raw = secrets.token_urlsafe(32)
    return raw, hashlib.sha256(raw.encode("utf-8")).hexdigest()


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

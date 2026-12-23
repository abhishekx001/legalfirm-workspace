from datetime import datetime, timezone
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_uuid() -> str:
    return str(uuid.uuid4())


class CaseContextItem(Base):
    __tablename__ = "case_context_items"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_uuid)
    case_id: Mapped[str] = mapped_column(
        ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source_name: Mapped[str] = mapped_column(String(255), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    allow_ai_send: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AIRequest(Base):
    __tablename__ = "ai_requests"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_uuid)
    case_id: Mapped[str] = mapped_column(
        ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True
    )
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[str] = mapped_column(
        ForeignKey("branches.id", ondelete="CASCADE"), nullable=False, index=True
    )
    input_version_id: Mapped[str] = mapped_column(String(64), nullable=False)
    paragraph_id: Mapped[str] = mapped_column(String(64), nullable=False)
    selected_text: Mapped[str] = mapped_column(Text, nullable=False)
    instruction: Mapped[str] = mapped_column(Text, default="Make this clause clearer.", nullable=False)
    service_name: Mapped[str] = mapped_column(String(64), default="demo-legal-ai", nullable=False)
    attempt_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    attempt_token: Mapped[str] = mapped_column(String(64), default=new_uuid, nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="queued", nullable=False
    )  # queued | running | failed | waiting_for_review | completed | cancelled | stale | rejected
    progress: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    proposed_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    context_snapshot_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    source_refs_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    applied_version_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    previous_version_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

from pathlib import Path
import re

from sqlalchemy.orm import Session

from app.models import Branch, Document, ReviewFinding

DATE_RE = re.compile(
    r"(?:takes effect on|effective date[:\s]*|proposes)\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})(?:\s+as the effective date)?",
    re.IGNORECASE,
)
LIABILITY_RE = re.compile(
    r"(?:aggregate liability[^.]*?exceed|liability cap[:\s]*|proposes)\s+(INR\s*[\d,]+)",
    re.IGNORECASE,
)
NOTICE_DAYS_RE = re.compile(r"(\d+)\s+(?:calendar\s+)?days(?:\s+of)?\s+(?:advance\s+|written\s+)?notice", re.IGNORECASE)
NO_NOTICE_RE = re.compile(r"no\s+notice\s+period\s+has\s+been\s+agreed|no\s+notice\s+clause", re.IGNORECASE)


def _find_sentence(text: str, needle: str) -> str:
    for line in text.splitlines():
        if needle.lower() in line.lower():
            return line.strip()
    return needle


def extract_review_findings_for_case(db: Session, case_id: str) -> list[ReviewFinding]:
    """Extract Effective date, Liability cap, and Notice period from case documents.

    Idempotent: only generates findings if none exist yet for the case, so existing
    immutable links to v1 are never overwritten when v2 is uploaded later.
    """
    existing = db.query(ReviewFinding).filter(ReviewFinding.case_id == case_id).all()
    if existing:
        return existing

    docs = (
        db.query(Document)
        .filter(Document.case_id == case_id, Document.is_archived.is_(False))
        .order_by(Document.created_at.asc())
        .all()
    )

    findings: list[ReviewFinding] = []
    for doc in docs:
        # Only inspect primary agreement / commercial terms documents (or any doc with matching clauses)
        text = doc.extracted_text or ""
        branch = db.query(Branch).filter(Branch.document_id == doc.id, Branch.name == "main").first()
        head_ver_id = branch.head_version_id if branch else None

        # 1. Effective date
        m_date = DATE_RE.search(text)
        if m_date:
            val = m_date.group(1).strip()
            findings.append(
                ReviewFinding(
                    case_id=case_id,
                    field_name="effective_date",
                    source_label=f"{doc.title} (Rev {doc.source_revision})",
                    extracted_value=val,
                    source_document_id=doc.id,
                    source_version_id=head_ver_id,
                    source_quote=_find_sentence(text, val),
                    review_status="needs_review",
                )
            )

        # 2. Liability cap
        m_cap = LIABILITY_RE.search(text)
        if m_cap:
            val = m_cap.group(1).strip()
            findings.append(
                ReviewFinding(
                    case_id=case_id,
                    field_name="liability_cap",
                    source_label=f"{doc.title} (Rev {doc.source_revision})",
                    extracted_value=val,
                    source_document_id=doc.id,
                    source_version_id=head_ver_id,
                    source_quote=_find_sentence(text, val),
                    review_status="needs_review",
                )
            )

        # 3. Notice period (never show 0 days when missing!)
        m_notice = NOTICE_DAYS_RE.search(text)
        if m_notice:
            val = f"{m_notice.group(1)} days"
            findings.append(
                ReviewFinding(
                    case_id=case_id,
                    field_name="notice_period",
                    source_label=f"{doc.title} (Rev {doc.source_revision})",
                    extracted_value=val,
                    source_document_id=doc.id,
                    source_version_id=head_ver_id,
                    source_quote=_find_sentence(text, m_notice.group(0)),
                    review_status="needs_review",
                )
            )
        elif doc.source_id in ("SRC-AGREEMENT", "SRC-TERMS") or NO_NOTICE_RE.search(text):
            quote = (
                _find_sentence(text, "no notice")
                if NO_NOTICE_RE.search(text)
                else "No notice clause found in this document."
            )
            findings.append(
                ReviewFinding(
                    case_id=case_id,
                    field_name="notice_period",
                    source_label=f"{doc.title} (Rev {doc.source_revision})",
                    extracted_value="Unknown",
                    source_document_id=doc.id,
                    source_version_id=head_ver_id,
                    source_quote=quote,
                    review_status="unknown",
                )
            )

    for f in findings:
        db.add(f)
    db.commit()
    return findings


def get_source_availability(db: Session, document_id: str) -> str:
    doc = db.get(Document, document_id)
    if not doc:
        return "Source unavailable"
    if not Path(doc.encrypted_path).exists():
        return "Source unavailable"
    if doc.is_archived:
        return "Older version"
    return "Available"

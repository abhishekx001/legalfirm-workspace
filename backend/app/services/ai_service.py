import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.config import settings
from app.models import CaseContextItem

ALLOWED_AI_SERVICES = {"demo-legal-ai"}


def load_ai_cases_config() -> dict:
    sample_dir = Path(settings.SAMPLE_DATA_DIR).resolve()
    path = sample_dir / "ai_cases.json"
    if not path.exists():
        return {"example": {}, "cases": []}
    return json.loads(path.read_text(encoding="utf-8"))


def generate_demo_rewrite(selected_text: str, instruction: str) -> str:
    cfg = load_ai_cases_config()
    example = cfg.get("example", {})
    if "3,000,000" in selected_text and "aggregate liability" in selected_text.lower():
        return example.get(
            "proposed_text",
            "The Seller’s total liability under this agreement is limited to INR 3,000,000.",
        )

    cleaned = selected_text.strip()
    if "clear" in instruction.lower() or "concise" in instruction.lower():
        return f"{cleaned.rstrip('.')} (clarified for partner review)."
    return f"{cleaned.rstrip('.')} — revised per instruction: {instruction.strip()}."


def find_paragraph_text(content_json: dict, paragraph_id: str) -> str | None:
    for blk in content_json.get("content", []):
        if blk.get("attrs", {}).get("paraId") == paragraph_id:
            return "".join(
                n.get("text", "") for n in blk.get("content", []) if n.get("type") == "text"
            ).strip()
        if blk.get("type") in ("bulletList", "orderedList"):
            for item in blk.get("content", []):
                for inner in item.get("content", []):
                    if inner.get("attrs", {}).get("paraId") == paragraph_id:
                        return "".join(
                            n.get("text", "")
                            for n in inner.get("content", [])
                            if n.get("type") == "text"
                        ).strip()
    return None


def replace_paragraph_text(content_json: dict, paragraph_id: str, new_text: str) -> dict:
    updated = json.loads(json.dumps(content_json, ensure_ascii=False))
    for blk in updated.get("content", []):
        if blk.get("attrs", {}).get("paraId") == paragraph_id:
            blk["content"] = [{"type": "text", "text": new_text}]
            return updated
        if blk.get("type") in ("bulletList", "orderedList"):
            for item in blk.get("content", []):
                for inner in item.get("content", []):
                    if inner.get("attrs", {}).get("paraId") == paragraph_id:
                        inner["content"] = [{"type": "text", "text": new_text}]
                        return updated
    return updated


def check_context_still_valid(db: Session, case_id: str, snapshot_json: str) -> tuple[bool, str | None]:
    """Verify none of the case context items used by the AI request were deleted or modified."""
    snapshot = json.loads(snapshot_json or "[]")
    for item in snapshot:
        current = db.get(CaseContextItem, item["id"])
        if not current or current.case_id != case_id or current.deleted_at is not None:
            return False, f"Context '{item.get('source_name', item['id'])}' was deleted."
        if current.content != item.get("content") or not current.allow_ai_send:
            return False, f"Context '{item.get('source_name', item['id'])}' was modified or blocked."
    return True, None

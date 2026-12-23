import argparse
import json
from pathlib import Path
import shutil

from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models import (
    AIRequest,
    ApprovalHistory,
    AuditLog,
    Branch,
    Case,
    CaseContextItem,
    CaseMembership,
    Client,
    CollabState,
    Comment,
    Document,
    DocumentVersion,
    Firm,
    Folder,
    Invitation,
    MergeConflict,
    MergeRequest,
    ReviewFinding,
    User,
)
from app.services.docx_service import docx_bytes_to_tiptap, tiptap_to_plain_text
from app.services.security import hash_password
from app.services.storage import (
    MIME_BY_EXT,
    compute_sha256,
    extract_text_from_bytes,
    save_encrypted_file,
)

# Local test password for all seeded accounts (documented in README.md)
DEFAULT_TEST_PASSWORD = "vaidh-test-password"


def reset_and_seed(db: Session) -> dict:
    """Clear database & encrypted storage, then load firms, cases, users, and starting documents."""
    db.query(AIRequest).delete()
    db.query(CaseContextItem).delete()
    db.query(ApprovalHistory).delete()
    db.query(MergeConflict).delete()
    db.query(MergeRequest).delete()
    db.query(CollabState).delete()
    db.query(ReviewFinding).delete()
    db.query(Comment).delete()
    db.query(DocumentVersion).delete()
    db.query(Branch).delete()
    db.query(AuditLog).delete()
    db.query(Invitation).delete()
    db.query(Document).delete()
    db.query(Folder).delete()
    db.query(CaseMembership).delete()
    db.query(Case).delete()
    db.query(User).delete()
    db.query(Client).delete()
    db.query(Firm).delete()
    db.commit()

    storage_dir = Path(settings.ENCRYPTED_STORAGE_DIR).resolve()
    if storage_dir.exists():
        shutil.rmtree(storage_dir)
    storage_dir.mkdir(parents=True, exist_ok=True)

    sample_dir = Path(settings.SAMPLE_DATA_DIR).resolve()
    seed_data = json.loads((sample_dir / "seed_data.json").read_text(encoding="utf-8"))
    manifest = json.loads((sample_dir / "source_manifest.json").read_text(encoding="utf-8"))

    for firm in seed_data["firms"]:
        db.add(Firm(id=firm["id"], name=firm["name"]))
    db.flush()

    for client in seed_data["clients"]:
        db.add(Client(id=client["id"], firm_id=client["firm_id"], name=client["name"]))
    db.flush()

    for matter in seed_data["matters"]:
        db.add(
            Case(
                id=matter["id"],
                firm_id=matter["firm_id"],
                client_id=matter["client_id"],
                name=matter["name"],
                is_restricted=(matter["id"] == "A-RESTRICTED-002"),
            )
        )
    db.flush()

    pw_hash = hash_password(DEFAULT_TEST_PASSWORD)
    for user in seed_data["users"]:
        db.add(
            User(
                id=user["id"],
                firm_id=user["firm_id"],
                name=user["name"],
                email=user["email"],
                password_hash=pw_hash,
                firm_role=user["role"],
                is_active=True,
            )
        )
    db.flush()

    for m in seed_data["matter_memberships"]:
        db.add(
            CaseMembership(
                case_id=m["matter_id"],
                user_id=m["user_id"],
                role=m["role"],
                granted_by="A-PARTNER" if m["matter_id"].startswith("A-") else "B-MEMBER",
            )
        )
    db.flush()

    imported_docs = 0
    for rev in manifest["logical_source_revisions"]:
        # Keep 07_acquisition_agreement_v2.docx aside for the Task 02 source-replacement check
        if rev["source_id"] == "SRC-AGREEMENT" and rev["source_revision"] == 2:
            continue

        file_entry = rev["files"][0]
        src_path = sample_dir / file_entry["path"]
        raw_bytes = src_path.read_bytes()
        ext = src_path.suffix.lower()
        enc_path = save_encrypted_file(rev["matter_id"], raw_bytes)
        extracted = extract_text_from_bytes(ext, raw_bytes)

        doc_id = f"{rev['source_id']}-v{rev['source_revision']}"
        author_id = "A-PARTNER" if rev["firm_id"] == "FIRM-A" else "B-MEMBER"
        db.add(
            Document(
                id=doc_id,
                case_id=rev["matter_id"],
                folder_id=None,
                source_id=rev["source_id"],
                source_revision=rev["source_revision"],
                title=src_path.name,
                original_filename=src_path.name,
                mime_type=MIME_BY_EXT[ext],
                file_size=len(raw_bytes),
                sha256=compute_sha256(raw_bytes),
                encrypted_path=enc_path,
                extracted_text=extracted,
                is_archived=False,
                created_by=author_id,
            )
        )
        db.flush()

        if ext == ".docx":
            tiptap_doc = docx_bytes_to_tiptap(raw_bytes)
            branch = Branch(
                document_id=doc_id,
                case_id=rev["matter_id"],
                name="main",
                created_by=author_id,
            )
            db.add(branch)
            db.flush()
            ver = DocumentVersion(
                document_id=doc_id,
                branch_id=branch.id,
                version_number=1,
                content_json=json.dumps(tiptap_doc, ensure_ascii=False),
                content_text=tiptap_to_plain_text(tiptap_doc),
                author_id=author_id,
                change_note="Initial imported version",
            )
            db.add(ver)
            db.flush()
            branch.base_version_id = ver.id
            branch.head_version_id = ver.id

        imported_docs += 1

    # Seed case-specific AI context instructions (strictly isolated per case)
    db.add(
        CaseContextItem(
            case_id="A-ACQ-001",
            source_name="03_bilingual_client_note.docx",
            content="Preserve the confidentiality clause and keep the liability amount accurate.",
            allow_ai_send=True,
            created_by="A-PARTNER",
        )
    )
    db.add(
        CaseContextItem(
            case_id="B-MATTER-001",
            source_name="09_malabar_supplier_agreement.docx",
            content="Internal price-review ceiling: INR 2,10,000 per batch (Malabar private).",
            allow_ai_send=False,
            created_by="B-MEMBER",
        )
    )

    db.commit()
    return {
        "firms": len(seed_data["firms"]),
        "cases": len(seed_data["matters"]),
        "users": len(seed_data["users"]),
        "documents": imported_docs,
    }


def main():
    parser = argparse.ArgumentParser(description="Seed or reset Vaidh Legal Workspace database")
    parser.add_argument("--reset", action="store_true", help="Clear existing data and re-seed from sample_data/")
    args = parser.parse_args()

    if not args.reset:
        print("Pass --reset to clear and re-seed the database.")
        return

    db = SessionLocal()
    try:
        summary = reset_and_seed(db)
        print(f"Seed complete: {summary}")
    finally:
        db.close()


if __name__ == "__main__":
    main()

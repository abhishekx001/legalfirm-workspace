from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.database import SessionLocal
from app.main import app
from app.seed import DEFAULT_TEST_PASSWORD, reset_and_seed
from app.services.docx_service import docx_bytes_to_tiptap, tiptap_to_plain_text

client = TestClient(app)


@pytest.fixture(autouse=True)
def clean_db():
    db = SessionLocal()
    try:
        reset_and_seed(db)
    finally:
        db.close()


def login_as(email: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"email": email, "password": DEFAULT_TEST_PASSWORD})
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_review_table_values_and_lawyer_correction():
    arjun = login_as("arjun@mehtarao.example")
    res = client.get("/api/cases/A-ACQ-001/review-table", headers=arjun)
    assert res.status_code == 200
    findings = res.json()["findings"]

    dates = [f for f in findings if f["field_name"] == "effective_date"]
    caps = [f for f in findings if f["field_name"] == "liability_cap"]
    notices = [f for f in findings if f["field_name"] == "notice_period"]

    assert any("15 June 2027" in f["extracted_value"] for f in dates)
    assert any("1 July 2027" in f["extracted_value"] for f in dates)
    assert any("3,000,000" in f["extracted_value"] for f in caps)
    assert any("5,000,000" in f["extracted_value"] for f in caps)
    assert len(notices) >= 1
    assert all(f["extracted_value"] == "Unknown" for f in notices)

    # Enter lawyer correction on the first liability cap finding
    corr = client.patch(
        f"/api/review-findings/{caps[0]['id']}",
        json={"lawyer_correction": "INR 4,000,000"},
        headers=arjun,
    )
    assert corr.status_code == 200
    assert corr.json()["lawyer_correction"] == "INR 4,000,000"


def test_kabir_comments_move_and_delete_paragraph():
    kabir = login_as("kabir@reviewer.example")
    arjun = login_as("arjun@mehtarao.example")

    ed = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=kabir).json()
    branch_id = ed["active_branch"]["id"]
    ver_id = ed["active_version"]["id"]
    content = ed["active_version"]["content_json"]

    # Pick paragraph 3 (effective date body)
    target_block = content["content"][4]
    para_id = target_block["attrs"]["paraId"]

    # Kabir comments, resolves, and reopens
    c_res = client.post(
        "/api/documents/SRC-AGREEMENT-v1/comments",
        json={
            "branch_id": branch_id,
            "version_id": ver_id,
            "paragraph_id": para_id,
            "quote_text": "15 June 2027",
            "body": "Check effective date against commercial terms.",
        },
        headers=kabir,
    )
    assert c_res.status_code == 200
    comment_id = c_res.json()["id"]

    assert client.patch(f"/api/comments/{comment_id}", json={"status": "resolved"}, headers=kabir).status_code == 200
    assert client.patch(f"/api/comments/{comment_id}", json={"status": "open"}, headers=kabir).status_code == 200

    # Move the paragraph in a new version -> comment stays anchored
    moved_blocks = list(content["content"])
    block = moved_blocks.pop(4)
    moved_blocks.append(block)
    save1 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={
            "branch_id": branch_id,
            "content_json": {"type": "doc", "content": moved_blocks},
            "change_note": "Moved clause",
        },
        headers=arjun,
    )
    assert save1.status_code == 200
    ed_after_move = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=kabir).json()
    assert ed_after_move["comments"][0]["location_status"] == "anchored"

    # Delete the paragraph -> comment is preserved and marked unresolved
    deleted_blocks = [b for b in moved_blocks if b.get("attrs", {}).get("paraId") != para_id]
    save2 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={
            "branch_id": branch_id,
            "content_json": {"type": "doc", "content": deleted_blocks},
            "change_note": "Deleted commented paragraph",
        },
        headers=arjun,
    )
    assert save2.status_code == 200
    ed_after_del = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=kabir).json()
    assert len(ed_after_del["comments"]) == 1
    assert ed_after_del["comments"][0]["location_status"] == "unresolved"


def test_source_replacement_keeps_v1_links_intact():
    arjun = login_as("arjun@mehtarao.example")
    # Generate initial review table pointing to v1
    client.get("/api/cases/A-ACQ-001/review-table", headers=arjun)

    # Import 07_acquisition_agreement_v2.docx replacing SRC-AGREEMENT-v1
    v2_path = Path("../sample_data/sources/07_acquisition_agreement_v2.docx").resolve()
    with v2_path.open("rb") as f:
        imp = client.post(
            "/api/cases/A-ACQ-001/documents/import-docx",
            files={"file": ("07_acquisition_agreement_v2.docx", f, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
            data={"replaces_document_id": "SRC-AGREEMENT-v1"},
            headers=arjun,
        )
    assert imp.status_code == 200

    # Review table must still link to SRC-AGREEMENT-v1 and label it "Older version"
    findings = client.get("/api/cases/A-ACQ-001/review-table", headers=arjun).json()["findings"]
    v1_findings = [f for f in findings if f["source_document_id"] == "SRC-AGREEMENT-v1"]
    assert len(v1_findings) >= 2
    assert all(f["source_availability"] == "Older version" for f in v1_findings)
    # And v1 document is still readable
    assert client.get("/api/documents/SRC-AGREEMENT-v1", headers=arjun).status_code == 200


def test_bilingual_docx_export_preserves_formatting_and_hindi():
    arjun = login_as("arjun@mehtarao.example")
    exp = client.get("/api/documents/SRC-CLIENT-NOTE-v1/export-docx", headers=arjun)
    assert exp.status_code == 200

    reimported = docx_bytes_to_tiptap(exp.content)
    plain = tiptap_to_plain_text(reimported)
    assert "सूचना की अवधि अभी तय नहीं हुई है।" in plain
    block_types = {b["type"] for b in reimported["content"]}
    assert "heading" in block_types
    assert "bulletList" in block_types
    assert "orderedList" in block_types


def test_comment_author_can_edit_and_delete_while_others_blocked():
    arjun = login_as("arjun@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")

    ed = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=arjun).json()
    first_para = ed["active_version"]["content_json"]["content"][0]

    created = client.post(
        "/api/documents/SRC-AGREEMENT-v1/comments",
        headers=arjun,
        json={
            "branch_id": ed["active_branch"]["id"],
            "version_id": ed["active_version"]["id"],
            "paragraph_id": first_para["attrs"]["paraId"],
            "quote_text": "test",
            "body": "Original comment by Arjun",
        },
    )
    assert created.status_code == 200
    cid = created.json()["id"]

    # Another user cannot edit or delete Arjun's comment
    assert (
        client.patch(f"/api/comments/{cid}", headers=nisha, json={"body": "Hacked"}).status_code
        == 403
    )
    assert client.delete(f"/api/comments/{cid}", headers=nisha).status_code == 403

    # Arjun can edit his own comment
    edited = client.patch(
        f"/api/comments/{cid}", headers=arjun, json={"body": "Updated comment by Arjun"}
    )
    assert edited.status_code == 200
    assert edited.json()["body"] == "Updated comment by Arjun"

    # Arjun can delete his own comment
    deleted = client.delete(f"/api/comments/{cid}", headers=arjun)
    assert deleted.status_code == 200
    assert deleted.json()["status"] == "deleted"

    after = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=arjun).json()
    assert all(c["id"] != cid for c in after["comments"])

from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.database import SessionLocal
from app.main import app
from app.models import Document, Invitation
from app.seed import DEFAULT_TEST_PASSWORD, reset_and_seed
from app.services.security import hash_token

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
    assert res.status_code == 200, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_allowed_reads():
    maya = login_as("maya@mehtarao.example")
    leena = login_as("leena@iyermenon.example")

    # Maya opens Aravali restricted dispute brief
    r1 = client.get("/api/documents/SRC-ARAVALI-BRIEF-v1", headers=maya)
    assert r1.status_code == 200
    assert "08_aravali_restricted_dispute.pdf" in r1.json()["original_filename"]
    assert client.get("/api/documents/SRC-ARAVALI-BRIEF-v1/preview", headers=maya).status_code == 200

    # Leena opens Malabar supplier agreement
    r2 = client.get("/api/documents/SRC-MALABAR-AGREEMENT-v1", headers=leena)
    assert r2.status_code == 200
    assert "09_malabar_supplier_agreement.docx" in r2.json()["original_filename"]
    assert client.get("/api/documents/SRC-MALABAR-AGREEMENT-v1/preview", headers=leena).status_code == 200


def test_blocked_reads_by_id_preview_and_search():
    maya = login_as("maya@mehtarao.example")
    arjun = login_as("arjun@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")
    kabir = login_as("kabir@reviewer.example")
    leena = login_as("leena@iyermenon.example")

    # Nisha cannot open Aravali restricted dispute brief
    assert client.get("/api/documents/SRC-ARAVALI-BRIEF-v1", headers=nisha).status_code == 403
    assert client.get("/api/documents/SRC-ARAVALI-BRIEF-v1/preview", headers=nisha).status_code == 403
    assert client.get("/api/cases/A-RESTRICTED-002/search?q=dispute", headers=nisha).status_code == 403

    # Maya, Arjun, Nisha, Kabir cannot open Malabar supplier agreement
    for headers in (maya, arjun, nisha, kabir):
        assert client.get("/api/documents/SRC-MALABAR-AGREEMENT-v1", headers=headers).status_code == 403
        assert client.get("/api/documents/SRC-MALABAR-AGREEMENT-v1/preview", headers=headers).status_code == 403
        assert client.get("/api/cases/B-MATTER-001/search?q=supplier", headers=headers).status_code == 403

    # Leena cannot open any Sahyadri case document
    assert client.get("/api/documents/SRC-AGREEMENT-v1", headers=leena).status_code == 403
    assert client.get("/api/documents/SRC-AGREEMENT-v1/preview", headers=leena).status_code == 403
    assert client.get("/api/cases/A-ACQ-001/search?q=Sahyadri", headers=leena).status_code == 403


def test_stored_files_are_encrypted_on_disk():
    db = SessionLocal()
    try:
        doc = db.get(Document, "SRC-ARAVALI-BRIEF-v1")
        assert doc is not None
        raw_disk_bytes = Path(doc.encrypted_path).read_bytes()
        assert not raw_disk_bytes.startswith(b"%PDF")
        assert raw_disk_bytes.startswith(b"gAAAAA")
    finally:
        db.close()


def test_single_use_and_expiring_invitations():
    maya = login_as("maya@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")

    # Invite Nisha to Aravali restricted case
    inv_res = client.post(
        "/api/cases/A-RESTRICTED-002/members/invite",
        json={"email": "nisha@mehtarao.example", "role": "invited_reviewer", "expires_hours": 24},
        headers=maya,
    )
    assert inv_res.status_code == 200
    token = inv_res.json()["token"]

    # First accept succeeds
    acc1 = client.post("/api/invitations/accept", json={"token": token}, headers=nisha)
    assert acc1.status_code == 200

    # Second accept fails (single-use)
    acc2 = client.post("/api/invitations/accept", json={"token": token}, headers=nisha)
    assert acc2.status_code == 400

    # Expired invitation fails
    db = SessionLocal()
    try:
        expired_token = "expired-test-token-123"
        db.add(
            Invitation(
                case_id="A-RESTRICTED-002",
                email="nisha@mehtarao.example",
                role="invited_reviewer",
                token_hash=hash_token(expired_token),
                invited_by="A-PARTNER",
                expires_at=datetime.now(timezone.utc) - timedelta(hours=1),
            )
        )
        db.commit()
    finally:
        db.close()

    acc3 = client.post("/api/invitations/accept", json={"token": expired_token}, headers=nisha)
    assert acc3.status_code == 400


def test_access_removal_blocks_existing_session_reads_and_writes():
    maya = login_as("maya@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")

    # Nisha can initially read and edit Sahyadri document metadata
    assert client.get("/api/documents/SRC-AGREEMENT-v1", headers=nisha).status_code == 200

    # Maya removes Nisha's access
    del_res = client.delete("/api/cases/A-ACQ-001/members/A-EDITOR-2", headers=maya)
    assert del_res.status_code == 200

    # Nisha's existing JWT is immediately blocked from reads, edits, previews, and search
    assert client.get("/api/documents/SRC-AGREEMENT-v1", headers=nisha).status_code == 403
    assert client.get("/api/documents/SRC-AGREEMENT-v1/preview", headers=nisha).status_code == 403
    assert client.get("/api/cases/A-ACQ-001/search?q=Sahyadri", headers=nisha).status_code == 403
    assert (
        client.patch("/api/documents/SRC-AGREEMENT-v1", json={"title": "Hacked"}, headers=nisha).status_code
        == 403
    )

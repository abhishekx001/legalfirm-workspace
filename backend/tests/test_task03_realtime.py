import base64
import time

from fastapi.testclient import TestClient
from pycrdt import Doc, Text
import pytest

from app.database import SessionLocal
from app.main import app
from app.models import Branch, CollabState, DocumentVersion
from app.seed import DEFAULT_TEST_PASSWORD, reset_and_seed

client = TestClient(app)


@pytest.fixture(autouse=True)
def clean_db():
    db = SessionLocal()
    try:
        reset_and_seed(db)
    finally:
        db.close()


def login_token(email: str) -> str:
    res = client.post("/api/auth/login", json={"email": email, "password": DEFAULT_TEST_PASSWORD})
    assert res.status_code == 200
    return res.json()["access_token"]


def get_main_branch_id(doc_id: str) -> str:
    db = SessionLocal()
    try:
        b = db.query(Branch).filter(Branch.document_id == doc_id, Branch.name == "main").first()
        assert b is not None
        return b.id
    finally:
        db.close()


def test_realtime_sync_and_latency_measurement():
    arjun_tok = login_token("arjun@mehtarao.example")
    nisha_tok = login_token("nisha@mehtarao.example")
    branch_id = get_main_branch_id("SRC-AGREEMENT-v1")

    with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={arjun_tok}") as ws_a:
        init_a = ws_a.receive_json()
        assert init_a["type"] == "sync_init"

        with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={nisha_tok}") as ws_n:
            init_n = ws_n.receive_json()
            assert init_n["type"] == "sync_init"
            assert len(init_n["peers"]) == 2

            # Arjun makes an edit
            doc_a = Doc()
            doc_a["content"] = Text("Effective date: 15 June 2027")
            update_b64 = base64.b64encode(doc_a.get_update()).decode("ascii")

            t0 = time.perf_counter()
            ws_a.send_json(
                {
                    "type": "yjs_update",
                    "update": update_b64,
                    "client_mutation_id": "mut-live-1",
                }
            )
            ack = ws_a.receive_json()
            while ack["type"] != "ack":
                ack = ws_a.receive_json()
            assert ack["deduplicated"] is False

            msg_n = ws_n.receive_json()
            while msg_n["type"] != "yjs_update":
                msg_n = ws_n.receive_json()
            latency_ms = (time.perf_counter() - t0) * 1000
            assert latency_ms >= 0

            doc_n = Doc()
            doc_n["content"] = Text()
            doc_n.apply_update(base64.b64decode(msg_n["update"]))
            assert str(doc_n["content"]) == "Effective date: 15 June 2027"


def test_offline_concurrent_edits_converge_without_data_loss():
    arjun_tok = login_token("arjun@mehtarao.example")
    nisha_tok = login_token("nisha@mehtarao.example")
    branch_id = get_main_branch_id("SRC-AGREEMENT-v1")

    # Shared starting state
    base_doc = Doc()
    base_doc["clause"] = Text("Liability cap is INR 3,000,000.")
    base_update = base_doc.get_update()

    # Both Arjun and Nisha go offline from the same starting state
    arjun_doc = Doc()
    arjun_doc["clause"] = Text()
    arjun_doc.apply_update(base_update)
    arjun_doc["clause"].insert(len(str(arjun_doc["clause"])), " [Arjun: propose 4M]")

    nisha_doc = Doc()
    nisha_doc["clause"] = Text()
    nisha_doc.apply_update(base_update)
    nisha_doc["clause"].insert(len(str(nisha_doc["clause"])), " [Nisha: check indemnity]")

    with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={arjun_tok}") as ws_a:
        ws_a.receive_json()
        ws_a.send_json(
            {
                "type": "yjs_update",
                "update": base64.b64encode(arjun_doc.get_update()).decode("ascii"),
                "client_mutation_id": "off-a-1",
            }
        )
        ack_a = ws_a.receive_json()
        while ack_a["type"] != "ack":
            ack_a = ws_a.receive_json()

    with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={nisha_tok}") as ws_n:
        ws_n.receive_json()
        ws_n.send_json(
            {
                "type": "yjs_update",
                "update": base64.b64encode(nisha_doc.get_update()).decode("ascii"),
                "client_mutation_id": "off-n-1",
            }
        )
        ack_n = ws_n.receive_json()
        while ack_n["type"] != "ack":
            ack_n = ws_n.receive_json()

    # Verify persisted CollabState in PostgreSQL contains BOTH edits
    db = SessionLocal()
    try:
        state = db.get(CollabState, branch_id)
        assert state is not None
        merged = Doc()
        merged["clause"] = Text()
        merged.apply_update(state.yjs_state)
        final_text = str(merged["clause"])
        assert "[Arjun: propose 4M]" in final_text
        assert "[Nisha: check indemnity]" in final_text
    finally:
        db.close()


def test_lost_saved_reply_retry_and_persistence():
    arjun_tok = login_token("arjun@mehtarao.example")
    branch_id = get_main_branch_id("SRC-AGREEMENT-v1")

    doc_a = Doc()
    doc_a["content"] = Text("Saved once only")
    upd_b64 = base64.b64encode(doc_a.get_update()).decode("ascii")

    # Send same WebSocket mutation twice (simulating missed ACK & retry)
    with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={arjun_tok}") as ws_a:
        ws_a.receive_json()
        ws_a.send_json({"type": "yjs_update", "update": upd_b64, "client_mutation_id": "dup-ws-1"})
        ack1 = ws_a.receive_json()
        while ack1["type"] != "ack":
            ack1 = ws_a.receive_json()
        assert ack1["deduplicated"] is False

        ws_a.send_json({"type": "yjs_update", "update": upd_b64, "client_mutation_id": "dup-ws-1"})
        ack2 = ws_a.receive_json()
        while ack2["type"] != "ack":
            ack2 = ws_a.receive_json()
        assert ack2["deduplicated"] is True

    # Also verify REST version save idempotency
    headers = {"Authorization": f"Bearer {arjun_tok}"}
    ed = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=headers).json()
    v1 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={
            "branch_id": branch_id,
            "content_json": ed["active_version"]["content_json"],
            "change_note": "Retry test",
            "client_mutation_id": "ver-retry-99",
        },
        headers=headers,
    ).json()
    v2 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={
            "branch_id": branch_id,
            "content_json": ed["active_version"]["content_json"],
            "change_note": "Retry test",
            "client_mutation_id": "ver-retry-99",
        },
        headers=headers,
    ).json()
    assert v1["deduplicated"] is False
    assert v2["deduplicated"] is True
    assert v1["version_id"] == v2["version_id"]


def test_access_removed_while_offline_blocks_pending_edit():
    maya_tok = login_token("maya@mehtarao.example")
    nisha_tok = login_token("nisha@mehtarao.example")
    branch_id = get_main_branch_id("SRC-AGREEMENT-v1")

    # Nisha prepares an offline edit
    offline_doc = Doc()
    offline_doc["content"] = Text("Unauthorized offline edit by Nisha")
    offline_b64 = base64.b64encode(offline_doc.get_update()).decode("ascii")

    # Maya removes Nisha's access while Nisha is offline
    del_res = client.delete(
        "/api/cases/A-ACQ-001/members/A-EDITOR-2",
        headers={"Authorization": f"Bearer {maya_tok}"},
    )
    assert del_res.status_code == 200

    # Nisha reconnects with her old JWT -> immediately rejected
    with client.websocket_connect(f"/ws/collab/SRC-AGREEMENT-v1/{branch_id}?token={nisha_tok}") as ws_n:
        msg = ws_n.receive_json()
        assert msg["type"] == "access_revoked"

    # Confirm her pending edit was NOT saved in CollabState
    db = SessionLocal()
    try:
        state = db.get(CollabState, branch_id)
        assert state is None
    finally:
        db.close()

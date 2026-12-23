from fastapi.testclient import TestClient
import pytest

from app.database import SessionLocal
from app.main import app
from app.seed import DEFAULT_TEST_PASSWORD, reset_and_seed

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


def _get_target_para(headers: dict[str, str]):
    ed = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=headers).json()
    branch_id = ed["active_branch"]["id"]
    content = ed["active_version"]["content_json"]
    for b in content["content"]:
        txt = "".join(n.get("text", "") for n in b.get("content", []) if n.get("type") == "text")
        if "3,000,000" in txt:
            return branch_id, b["attrs"]["paraId"], txt, content
    raise AssertionError("Liability paragraph not found")


def test_ai_normal_accept_duplicate_and_undo():
    arjun = login_as("arjun@mehtarao.example")
    branch_id, para_id, para_txt, _ = _get_target_para(arjun)

    # Unauthorized external AI service is blocked
    bad_svc = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={
            "branch_id": branch_id,
            "paragraph_id": para_id,
            "selected_text": para_txt,
            "service_name": "untrusted-external-llm",
        },
        headers=arjun,
    )
    assert bad_svc.status_code == 403

    # Normal AI request -> waiting_for_review
    req = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={
            "branch_id": branch_id,
            "paragraph_id": para_id,
            "selected_text": para_txt,
            "instruction": "Make this clause clearer.",
        },
        headers=arjun,
    ).json()
    assert req["status"] == "waiting_for_review"
    assert "3,000,000" in req["proposed_text"]

    # Accept twice -> second call deduplicated (idempotent)
    acc1 = client.post(f"/api/ai-requests/{req['id']}/accept", json={"feedback": "Looks good"}, headers=arjun)
    assert acc1.status_code == 200 and acc1.json()["deduplicated"] is False
    acc2 = client.post(f"/api/ai-requests/{req['id']}/accept", json={"feedback": "Looks good"}, headers=arjun)
    assert acc2.status_code == 200 and acc2.json()["deduplicated"] is True

    # Undo creates a new version restoring prior text
    undo = client.post(f"/api/ai-requests/{req['id']}/undo", headers=arjun)
    assert undo.status_code == 200
    assert undo.json()["version_number"] == 3


def test_ai_delayed_result_cannot_overwrite_newer_edit():
    arjun = login_as("arjun@mehtarao.example")
    branch_id, para_id, para_txt, content = _get_target_para(arjun)

    # 1. Start delayed AI request
    req = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={
            "branch_id": branch_id,
            "paragraph_id": para_id,
            "selected_text": para_txt,
            "simulate_mode": "delayed",
        },
        headers=arjun,
    ).json()
    assert req["status"] == "running"

    # 2. Arjun edits the same sentence and saves v2
    for b in content["content"]:
        if b.get("attrs", {}).get("paraId") == para_id:
            b["content"] = [{"type": "text", "text": "Liability cap updated manually to INR 4,000,000."}]
    client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={"branch_id": branch_id, "content_json": content, "change_note": "Manual 4M edit"},
        headers=arjun,
    )

    # 3. Deliver delayed AI reply -> marked stale and cannot overwrite newer text
    deliv = client.post(
        f"/api/ai-requests/{req['id']}/deliver",
        json={"attempt_token": req["attempt_token"]},
        headers=arjun,
    ).json()
    assert deliv["delivered"] is False
    assert deliv["request"]["status"] == "stale"

    # Attempting to accept stale proposal is blocked (400/409)
    assert client.post(f"/api/ai-requests/{req['id']}/accept", json={}, headers=arjun).status_code in (400, 409)


def test_ai_cancel_retry_old_reply_and_fail():
    arjun = login_as("arjun@mehtarao.example")
    branch_id, para_id, para_txt, _ = _get_target_para(arjun)

    # Fail -> Retry
    failed = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={"branch_id": branch_id, "paragraph_id": para_id, "selected_text": para_txt, "simulate_mode": "fail"},
        headers=arjun,
    ).json()
    assert failed["status"] == "failed"
    retried = client.post(f"/api/ai-requests/{failed['id']}/retry", headers=arjun).json()
    assert retried["status"] == "waiting_for_review" and retried["attempt_number"] == 2

    # Cancel -> Retry -> Old attempt 1 reply arrives and is ignored
    delayed = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={"branch_id": branch_id, "paragraph_id": para_id, "selected_text": para_txt, "simulate_mode": "delayed"},
        headers=arjun,
    ).json()
    old_token = delayed["attempt_token"]

    client.post(f"/api/ai-requests/{delayed['id']}/cancel", headers=arjun)
    # Delivering to cancelled request is ignored
    res_cancel = client.post(
        f"/api/ai-requests/{delayed['id']}/deliver",
        json={"attempt_token": old_token},
        headers=arjun,
    ).json()
    assert res_cancel["delivered"] is False

    # Retry creates attempt 2 with new token -> old_token is rejected
    attempt2 = client.post(f"/api/ai-requests/{delayed['id']}/retry", headers=arjun).json()
    assert attempt2["attempt_token"] != old_token
    res_old = client.post(
        f"/api/ai-requests/{delayed['id']}/deliver",
        json={"attempt_token": old_token, "proposed_text": "OLD ATTEMPT 1"},
        headers=arjun,
    ).json()
    assert res_old["delivered"] is False
    assert res_old["request"]["proposed_text"] != "OLD ATTEMPT 1"


def test_ai_access_removed_and_context_removed():
    maya = login_as("maya@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")
    branch_id, para_id, para_txt, _ = _get_target_para(nisha)

    # 1. Nisha starts delayed AI request, then Maya removes Nisha's access
    req = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={"branch_id": branch_id, "paragraph_id": para_id, "selected_text": para_txt, "simulate_mode": "delayed"},
        headers=nisha,
    ).json()
    client.delete("/api/cases/A-ACQ-001/members/A-EDITOR-2", headers=maya)
    assert client.post(
        f"/api/ai-requests/{req['id']}/deliver",
        json={"attempt_token": req["attempt_token"]},
        headers=nisha,
    ).status_code == 403

    # 2. Context removed while request waits -> marked stale
    req2 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/ai-requests",
        json={"branch_id": branch_id, "paragraph_id": para_id, "selected_text": para_txt, "simulate_mode": "delayed"},
        headers=maya,
    ).json()
    ctx_list = client.get("/api/cases/A-ACQ-001/ai-context", headers=maya).json()["items"]
    assert len(ctx_list) >= 1
    client.delete(f"/api/ai-context/{ctx_list[0]['id']}", headers=maya)

    deliv2 = client.post(
        f"/api/ai-requests/{req2['id']}/deliver",
        json={"attempt_token": req2["attempt_token"]},
        headers=maya,
    ).json()
    assert deliv2["delivered"] is False
    assert deliv2["request"]["status"] == "stale"

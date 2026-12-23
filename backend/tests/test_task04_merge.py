from fastapi.testclient import TestClient
import pytest

from app.database import SessionLocal
from app.main import app
from app.models import Branch, DocumentVersion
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


def _find_block_idx(blocks: list[dict], needle: str) -> int:
    for i, b in enumerate(blocks):
        txt = "".join(n.get("text", "") for n in b.get("content", []) if n.get("type") == "text")
        if needle in txt:
            return i
    raise AssertionError(f"Block with '{needle}' not found")


def test_immutable_versions_and_restore():
    arjun = login_as("arjun@mehtarao.example")
    ed1 = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=arjun).json()
    branch_id = ed1["active_branch"]["id"]
    v1_id = ed1["active_version"]["id"]
    content = ed1["active_version"]["content_json"]

    # Save v2
    idx = _find_block_idx(content["content"], "3,000,000")
    content["content"][idx]["content"] = [{"type": "text", "text": "Liability cap: INR 4,000,000."}]
    v2 = client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={"branch_id": branch_id, "content_json": content, "change_note": "Raise cap to 4M"},
        headers=arjun,
    ).json()
    assert v2["version_number"] == 2

    # Restore v1 -> creates v3, v1 and v2 remain untouched
    rest = client.post(
        f"/api/documents/SRC-AGREEMENT-v1/branches/{branch_id}/restore",
        json={"version_id": v1_id},
        headers=arjun,
    )
    assert rest.status_code == 200
    assert rest.json()["version_number"] == 3

    ed3 = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=arjun).json()
    assert len(ed3["versions"]) == 3
    v2_check = client.get(f"/api/documents/SRC-AGREEMENT-v1/editor?version_id={v2['version_id']}", headers=arjun).json()
    assert "4,000,000" in str(v2_check["active_version"]["content_json"])


def test_three_way_conflict_partner_approval_stale_rejection_and_crash_rollback():
    maya = login_as("maya@mehtarao.example")
    arjun = login_as("arjun@mehtarao.example")
    nisha = login_as("nisha@mehtarao.example")

    ed = client.get("/api/documents/SRC-AGREEMENT-v1/editor", headers=arjun).json()
    v1_id = ed["active_version"]["id"]

    # 1. Create two separate branches from v1
    b_arjun = client.post(
        "/api/documents/SRC-AGREEMENT-v1/branches",
        json={"name": "arjun-terms", "from_version_id": v1_id},
        headers=arjun,
    ).json()
    b_nisha = client.post(
        "/api/documents/SRC-AGREEMENT-v1/branches",
        json={"name": "nisha-terms", "from_version_id": v1_id},
        headers=nisha,
    ).json()

    # 2. Arjun modifies Liability Cap to 4M
    ed_a = client.get(f"/api/documents/SRC-AGREEMENT-v1/editor?branch_id={b_arjun['id']}", headers=arjun).json()
    c_a = ed_a["active_version"]["content_json"]
    cap_idx = _find_block_idx(c_a["content"], "3,000,000")
    c_a["content"][cap_idx]["content"] = [{"type": "text", "text": "Aggregate liability cap: INR 4,000,000."}]
    assert client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={"branch_id": b_arjun["id"], "content_json": c_a, "change_note": "Arjun cap 4M"},
        headers=arjun,
    ).status_code == 200

    # 3. Nisha modifies Liability Cap to 5M AND adds a new Notice Period clause
    ed_n = client.get(f"/api/documents/SRC-AGREEMENT-v1/editor?branch_id={b_nisha['id']}", headers=nisha).json()
    c_n = ed_n["active_version"]["content_json"]
    cap_idx_n = _find_block_idx(c_n["content"], "3,000,000")
    c_n["content"][cap_idx_n]["content"] = [{"type": "text", "text": "Aggregate liability cap: INR 5,000,000."}]
    c_n["content"].append(
        {
            "type": "paragraph",
            "attrs": {"paraId": "notice-clause-new"},
            "content": [{"type": "text", "text": "Notice period: 30 days advance written notice."}],
        }
    )
    assert client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={"branch_id": b_nisha["id"], "content_json": c_n, "change_note": "Nisha cap 5M + notice"},
        headers=nisha,
    ).status_code == 200

    # 4. Create MergeRequest (arjun-terms -> nisha-terms) -> 1 conflict on Liability Cap
    mr = client.post(
        "/api/documents/SRC-AGREEMENT-v1/merge-requests",
        json={"source_branch_id": b_arjun["id"], "target_branch_id": b_nisha["id"]},
        headers=arjun,
    ).json()
    assert mr["conflicts_count"] == 1
    mr_id = mr["id"]

    # Editor cannot approve
    assert client.post(f"/api/merge-requests/{mr_id}/approve", json={"note": "try"}, headers=arjun).status_code == 403

    # Cannot approve before conflict resolved
    assert client.post(f"/api/merge-requests/{mr_id}/approve", json={"note": "try"}, headers=maya).status_code == 400

    # Resolve conflict choosing Arjun's 4M wording
    detail = client.get(f"/api/merge-requests/{mr_id}", headers=maya).json()
    conflict_id = detail["conflicts"][0]["id"]
    res_c = client.post(
        f"/api/merge-requests/{mr_id}/conflicts/{conflict_id}/resolve",
        json={"chosen_side": "source", "resolution_reason": "Aligned with lawyer correction INR 4,000,000"},
        headers=arjun,
    )
    assert res_c.status_code == 200

    # 5. Maya approves (idempotent)
    ap1 = client.post(
        f"/api/merge-requests/{mr_id}/approve",
        json={"note": "Approved 4M + 30 days notice", "client_mutation_id": "ap-1"},
        headers=maya,
    )
    assert ap1.status_code == 200 and ap1.json()["deduplicated"] is False
    ap2 = client.post(
        f"/api/merge-requests/{mr_id}/approve",
        json={"note": "Approved 4M + 30 days notice", "client_mutation_id": "ap-1"},
        headers=maya,
    )
    assert ap2.status_code == 200 and ap2.json()["deduplicated"] is True

    # 6. Edit Arjun's branch AFTER Maya's approval -> merge MUST reject stale approval
    c_a["content"].append(
        {"type": "paragraph", "attrs": {"paraId": "late-edit"}, "content": [{"type": "text", "text": "Late edit after approval"}]}
    )
    client.post(
        "/api/documents/SRC-AGREEMENT-v1/versions",
        json={"branch_id": b_arjun["id"], "content_json": c_a, "change_note": "Post-approval edit"},
        headers=arjun,
    )
    stale_merge = client.post(f"/api/merge-requests/{mr_id}/merge", json={}, headers=maya)
    assert stale_merge.status_code == 409

    # 7. Refresh preview, resolve conflict again, obtain fresh approval
    ref = client.post(f"/api/merge-requests/{mr_id}/refresh-preview", headers=arjun)
    assert ref.status_code == 200
    detail2 = client.get(f"/api/merge-requests/{mr_id}", headers=maya).json()
    assert any(h["status"] == "superseded" for h in detail2["approval_history"])
    if detail2["conflicts"]:
        client.post(
            f"/api/merge-requests/{mr_id}/conflicts/{detail2['conflicts'][0]['id']}/resolve",
            json={"chosen_side": "source", "resolution_reason": "Re-confirmed 4M"},
            headers=arjun,
        )
    assert client.post(f"/api/merge-requests/{mr_id}/approve", json={"note": "Fresh approval"}, headers=maya).status_code == 200

    # 8. Simulate crash during merge -> must roll back cleanly with zero partial commit
    crash_res = client.post(
        f"/api/merge-requests/{mr_id}/merge",
        json={"simulate_crash": True},
        headers=maya,
    )
    assert crash_res.status_code == 500
    after_crash = client.get(f"/api/merge-requests/{mr_id}", headers=maya).json()
    assert after_crash["status"] == "approved"

    # 9. Retry merge cleanly -> succeeds and is idempotent
    m1 = client.post(f"/api/merge-requests/{mr_id}/merge", json={"client_mutation_id": "m-1"}, headers=maya)
    assert m1.status_code == 200 and m1.json()["deduplicated"] is False
    m2 = client.post(f"/api/merge-requests/{mr_id}/merge", json={"client_mutation_id": "m-1"}, headers=maya)
    assert m2.status_code == 200 and m2.json()["deduplicated"] is True

    # Verify merged version has BOTH Arjun's 4M and Nisha's 30-day notice period
    merged_ed = client.get(f"/api/documents/SRC-AGREEMENT-v1/editor?branch_id={b_nisha['id']}", headers=maya).json()
    merged_str = str(merged_ed["active_version"]["content_json"])
    assert "4,000,000" in merged_str
    assert "30 days advance written notice" in merged_str

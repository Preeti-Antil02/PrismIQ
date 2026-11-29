"""
Phase 3 tests:
- Outbound Pumble webhook validation & delivery formatting (10k limit, Markdown links)
- In-app quick capture (POST /api/ingest/field-intel) with PII redaction & staging
- Real-time Pumble trigger (POST /api/ingest/pumble) JSON/form + dedup
- Pumble API Addon channel polling (POST /api/ingest/pumble/sync) + dedup
"""

import uuid
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

from src import workflow  # noqa: F401 - initialize analysis_agent before report_agent/delivery_agent
from src.api import _create_jwt_token, app
from src import batch2_storage, batch4_storage, delivery_agent

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_caches():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    yield
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()


def _auth_headers(tenant_id: str) -> dict:
    return {"Authorization": f"Bearer {_create_jwt_token(tenant_id, 'rep@prismiq.dev')}"}


def test_workspace_delivery_accepts_pumble_and_rejects_invalid_url():
    tid = str(uuid.uuid4())
    headers = _auth_headers(tid)

    # Valid Pumble webhook
    ok_res = client.post(
        "/api/workspace/delivery",
        json={
            "channel_type": "pumble",
            "webhook_url": "https://api.pumble.com/workspaces/ws123/incomingWebhooks/postMessage/code456",
            "channel_name": "#competitive-intel",
            "is_active": True,
            "pumble_channel_id": "ch_comp_1",
            "inbound_enabled": True,
        },
        headers=headers,
    )
    assert ok_res.status_code == 200
    cfg = ok_res.json()["delivery_config"]
    assert cfg["channel_type"] == "pumble"
    assert cfg["webhook_url"].startswith("https://api.pumble.com/")
    assert cfg["pumble_channel_id"] == "ch_comp_1"
    assert cfg["inbound_enabled"] is True

    # Invalid Pumble webhook rejected
    bad_res = client.post(
        "/api/workspace/delivery",
        json={
            "channel_type": "pumble",
            "webhook_url": "https://evil.example.com/hook",
            "is_active": True,
        },
        headers=headers,
    )
    assert bad_res.status_code == 400


def test_pumble_digest_formatting_and_10k_truncation():
    findings = [
        {
            "company": "Netlify",
            "title": "Netlify Launches New Edge Pricing",
            "url": "https://netlify.com/pricing",
            "why_it_matters": "A" * 10500,
            "tier": "must_know",
            "impact_score": 95,
        }
    ]
    digest = delivery_agent.build_pumble_digest(
        {"themes": [], "enriched_findings": findings},
        prior_research_activity=None,
    )
    assert "[Netlify Launches New Edge Pricing](https://netlify.com/pricing)" in digest
    assert len(digest) <= delivery_agent.PUMBLE_MAX_TEXT_CHARS
    assert "10,000-character limit" in digest


def test_post_digest_pumble_retry_and_fail_safe():
    mock_fail = MagicMock(status_code=500, text="Internal Error")
    mock_ok = MagicMock(status_code=200, text="ok")

    with patch("src.delivery_agent.storage.is_dry_run", return_value=False), \
         patch("src.delivery_agent.requests.post", side_effect=[mock_fail, mock_ok]) as m_post:
        res = delivery_agent.post_digest(
            "Test digest",
            webhook_url="https://api.pumble.com/workspaces/w/incomingWebhooks/postMessage/c",
            channel_type="pumble",
            backoff=0.0,
        )
        assert res["status"] == "delivered"
        assert res["channel_type"] == "pumble"
        assert res["attempts"] == 2
        assert m_post.call_count == 2


def test_api_field_intel_quick_capture_and_isolation():
    tid_a = str(uuid.uuid4())
    tid_b = str(uuid.uuid4())

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]):
        res = client.post(
            "/api/ingest/field-intel",
            json={
                "text": "Buyer (vp@prospect.com) said RivalCloud pricing jumped 35% on renewal.",
                "competitor_name": "RivalCloud",
                "customer_segment": "Mid-Market",
                "deal_context": "Q4 Renewal",
            },
            headers=_auth_headers(tid_a),
        )
    assert res.status_code == 201
    data = res.json()
    assert data["status"] == "success"
    assert len(data["records"]) == 1
    assert "vp@prospect.com" not in data["records"][0]["raw_quote"]
    assert "[REDACTED_EMAIL]" in data["records"][0]["raw_quote"]
    assert len(data["staged_candidates"]) == 1
    assert data["staged_candidates"][0]["company_name"] == "RivalCloud"

    # Tenant B cannot see Tenant A's records or candidates
    assert batch2_storage.list_feedback_records(tid_b) == []
    assert batch4_storage.list_emerging_candidates(tid_b) == []


def test_api_pumble_trigger_and_dedup():
    tid = str(uuid.uuid4())
    headers = _auth_headers(tid)

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]):
        r1 = client.post(
            "/api/ingest/pumble",
            data={
                "text": "Prospect switched to FastEdge because onboarding took only 2 days.",
                "channel_id": "ch_intel",
                "message_id": "msg_777",
                "user_name": "alice",
                "competitor_name": "FastEdge",
            },
            headers=headers,
        )
        assert r1.status_code == 200
        assert r1.json()["status"] == "success"
        assert "FastEdge" in r1.json()["text"]

        # Duplicate trigger with same message_id
        r2 = client.post(
            "/api/ingest/pumble",
            json={
                "text": "Prospect switched to FastEdge because onboarding took only 2 days.",
                "channel_id": "ch_intel",
                "message_id": "msg_777",
                "competitor_name": "FastEdge",
            },
            headers=headers,
        )
        assert r2.status_code == 200
        assert r2.json()["status"] == "duplicate"


def test_api_pumble_channel_sync_polls_and_dedups():
    tid = str(uuid.uuid4())
    headers = _auth_headers(tid)

    mock_cfg = {
        "tenant_id": tid,
        "pumble_channel_id": "ch_winloss",
        "pumble_api_key_encrypted": "pumble-key-xyz",
    }
    mock_messages = [
        {"id": "m1", "text": "CompetitorZ pricing is way too expensive for startups.", "isBot": False},
        {"id": "m2", "text": "Daily digest posted", "isBot": True},
        {"id": "m3", "text": "ok", "isBot": False},
    ]
    mock_resp = MagicMock(status_code=200)
    mock_resp.json.return_value = {"messages": mock_messages}

    with patch("src.pumble_ingest_service.storage.get_tenant_delivery_config", return_value=mock_cfg), \
         patch("src.pumble_ingest_service.requests.get", return_value=mock_resp), \
         patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]):
        sync1 = client.post("/api/ingest/pumble/sync", json={"limit": 25}, headers=headers)
        assert sync1.status_code == 200
        d1 = sync1.json()
        assert d1["fetched"] == 3
        assert d1["ingested"] == 1
        assert d1["skipped"] == 2

        # Second poll with same messages deduplicates m1
        sync2 = client.post("/api/ingest/pumble/sync", json={"limit": 25}, headers=headers)
        assert sync2.status_code == 200
        d2 = sync2.json()
        assert d2["ingested"] == 0
        assert d2["duplicates"] == 1

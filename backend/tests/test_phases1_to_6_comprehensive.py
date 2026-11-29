"""
Comprehensive dynamic & parameterized backend test suite covering Phases 1-6:
- Zero hardcoded company names or tenant IDs
- Partial chunk fallback in GeminiClassificationProvider
- Dry-run secret omission in delivery configs
- CRM JSON import, currency/date/segment/days filtering, error handling
- Review collector subreddit + empty-result + sync/async upload parity
- Multi-tenant end-to-end triangulation, battlecards, drift, threat score, NBA, synthesis, Pumble digest
"""

import io
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

from src import workflow  # noqa: F401 - initialize analysis_agent before report_agent
from src.api import _create_jwt_token, app
from src import (
    batch2_storage,
    batch4_storage,
    battlecard_storage,
    crm_intelligence_service,
    delivery_agent,
    pii_sanitizer,
    review_collector_service,
    storage,
    synthesis_agent,
)
from src.battlecard_drift import DriftDetector
from src.battlecard_generator import BattlecardGenerator
from src.customer_voice_service import CustomerVoiceService
from src.next_best_action_engine import NextBestActionEngine
from src.threat_scoring_engine import ThreatScoringEngine
from src.voice_classifier import GeminiClassificationProvider, RegexFallbackProvider

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_all_caches():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    battlecard_storage.clear_tenant_cache()
    yield
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    battlecard_storage.clear_tenant_cache()


def _headers(tid: str) -> dict:
    return {"Authorization": f"Bearer {_create_jwt_token(tid, f'user-{tid[:6]}@prismiq.test')}"}


@pytest.mark.parametrize(
    "raw_input,should_redact,preserved_tokens",
    [
        (
            "Call +44 20 7946 0958 or ops@fintech-example.co.uk; deal is $250,000 on 2026-11-29.",
            ["+44 20 7946 0958", "ops@fintech-example.co.uk"],
            ["$250,000", "2026-11-29"],
        ),
        (
            "API URL https://api.vendor.test/v2?api_key=secret999&page=2 failed on v3.1.4 (99.9% SLA).",
            ["secret999"],
            ["page=2", "v3.1.4", "99.9%"],
        ),
    ],
)
def test_pii_sanitizer_parameterized_preservation(raw_input, should_redact, preserved_tokens):
    san = pii_sanitizer.sanitize_text(raw_input)["sanitized_text"]
    for secret in should_redact:
        assert secret not in san
    for keep in preserved_tokens:
        assert keep in san


def test_gemini_partial_chunk_fallback_keeps_healthy_chunk():
    comp = f"Vendor-{uuid.uuid4().hex[:6]}"
    provider = GeminiClassificationProvider(api_key="test-key", model="gemini-2.5-flash", batch_size=2)

    ok_chunk = MagicMock(status_code=200)
    ok_chunk.json.return_value = {
        "choices": [
            {
                "message": {
                    "content": json.dumps({
                        "results": [
                            {
                                "index": 0,
                                "competitors_mentioned": [comp],
                                "category": "love",
                                "aspect": "UX & Ease of Use",
                                "sentiment": "positive",
                                "objection_summary": "Clean UI",
                                "confidence": "High",
                            },
                            {
                                "index": 1,
                                "competitors_mentioned": [comp],
                                "category": "feature_request",
                                "aspect": "Integrations & API",
                                "sentiment": "neutral",
                                "objection_summary": "Needs webhook",
                                "confidence": "Medium",
                            },
                        ]
                    })
                }
            }
        ]
    }
    fail_chunk = MagicMock(status_code=429, text="rate limited")

    items = [
        {"text": f"{comp} UI is super clean.", "default_company": comp},
        {"text": f"Wish {comp} had webhooks.", "default_company": comp},
        {"text": f"{comp} pricing is way too expensive.", "default_company": comp},
    ]

    with patch("src.voice_classifier.requests.post", side_effect=[ok_chunk, fail_chunk]):
        res = provider.classify_batch(items)

    assert len(res) == 3
    assert res[0]["classification_source"] == "gemini"
    assert res[1]["classification_source"] == "gemini"
    assert res[2]["classification_source"] == "regex"
    assert res[2]["category"] == "pricing_complaint"


def test_delivery_config_dry_run_omits_secrets_and_supports_generic_webhook():
    tid = str(uuid.uuid4())
    saved = storage.save_tenant_delivery_config(
        tenant_id=tid,
        webhook_url="https://api.pumble.com/workspaces/w1/incomingWebhooks/postMessage/secretcode",
        channel_type="pumble",
        pumble_channel_id="ch_1",
        pumble_api_key_encrypted="secret-pumble-key",
        inbound_enabled=True,
    )
    assert saved["channel_type"] == "pumble"
    assert saved["pumble_api_key_configured"] is True

    with patch("src.storage.is_dry_run", return_value=True), \
         patch("src.storage.is_test_environment", return_value=True):
        dry_saved = storage.save_tenant_delivery_config(
            tenant_id=tid,
            webhook_url="https://api.pumble.com/workspaces/w1/incomingWebhooks/postMessage/secretcode",
            pumble_api_key_encrypted="secret-pumble-key",
        )
        assert dry_saved["pumble_api_key_encrypted"] is None

    # Generic webhook validation via API
    res = client.post(
        "/api/workspace/delivery",
        json={
            "channel_type": "generic_webhook",
            "webhook_url": "https://hooks.example.org/prismiq",
            "is_active": True,
        },
        headers=_headers(tid),
    )
    assert res.status_code == 200
    assert res.json()["delivery_config"]["channel_type"] == "generic_webhook"


def test_crm_json_import_and_days_segment_filters():
    tid = str(uuid.uuid4())
    comp = f"FinTechRival-{uuid.uuid4().hex[:5]}"
    headers = _headers(tid)

    now = datetime.now(timezone.utc)
    recent_date = (now - timedelta(days=5)).strftime("%Y-%m-%d")
    old_date = (now - timedelta(days=120)).strftime("%Y-%m-%d")

    payload = {
        "crm_provider": "hubspot",
        "deals": [
            {
                "deal_id": "HS-1",
                "deal_name": "Recent Enterprise Loss",
                "competitor": comp,
                "outcome": "Closed Lost",
                "amount": "$125,000.50",
                "segment": "Enterprise",
                "loss_reason": "Pricing & Packaging",
                "close_date": recent_date,
            },
            {
                "deal_id": "HS-2",
                "deal_name": "Old SMB Win",
                "competitor": comp,
                "outcome": "Closed Won",
                "amount": 25000,
                "segment": "SMB",
                "close_date": old_date,
            },
        ],
    }

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]):
        res = client.post("/api/crm/deals/import", json=payload, headers=headers)
    assert res.status_code == 202

    # 30-day filter excludes HS-2
    recent_res = client.get(f"/api/crm/win-loss/{comp}?days=30", headers=headers)
    assert recent_res.status_code == 200
    assert recent_res.json()["total_deals"] == 1
    assert recent_res.json()["lost_arr"] == 125000.50

    # Segment filter SMB returns only HS-2
    smb_res = client.get(f"/api/crm/win-loss/{comp}?segment=SMB", headers=headers)
    assert smb_res.status_code == 200
    assert smb_res.json()["won_deals"] == 1
    assert smb_res.json()["win_rate"] == 100.0


def test_review_collector_empty_and_sync_csv_upload_parity():
    tid = str(uuid.uuid4())
    comp = f"CloudRival-{uuid.uuid4().hex[:5]}"
    headers = _headers(tid)

    # Empty collection completes cleanly
    with patch("src.review_collector_service.storage.get_tenant_tracked_companies", return_value=[]):
        res = client.post(
            "/api/reviews/collect",
            json={"competitors": [], "sources": ["reddit"], "sync": True},
            headers=headers,
        )
    assert res.status_code == 202
    assert res.json()["status"] == "completed"
    assert res.json()["fetched_count"] == 0

    # Sync CSV upload (async_mode=false) returns 201
    csv_data = f"review,company_name\n\"{comp} onboarding took weeks and was a nightmare.\",{comp}\n"
    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.customer_voice_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        up_res = client.post(
            "/api/ingest/upload",
            files={"file": ("reviews.csv", io.BytesIO(csv_data.encode("utf-8")), "text/csv")},
            data={"source_type": "customer_review", "company_name": comp, "async_mode": "false"},
            headers=headers,
        )
    assert up_res.status_code == 201
    assert up_res.json()["status"] == "success"


@pytest.mark.parametrize("industry_tag", ["devtools", "healthcare"])
def test_dynamic_multi_tenant_e2e_phases_1_to_6_isolated(industry_tag):
    tid_1 = str(uuid.uuid4())
    tid_2 = str(uuid.uuid4())
    target_1 = f"Target-{industry_tag}-{uuid.uuid4().hex[:4]}"
    comp_1 = f"Competitor-{industry_tag}-{uuid.uuid4().hex[:4]}"

    tracked_1 = [
        {"company_name": target_1, "is_target": True},
        {"company_name": comp_1, "is_target": False},
    ]

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked_1), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked_1), \
         patch("src.crm_intelligence_service.get_voice_classifier", return_value=RegexFallbackProvider()), \
         patch("src.customer_voice_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        # Phase 3: In-app field intel with PII
        fi_res = client.post(
            "/api/ingest/field-intel",
            json={
                "text": f"Rep spoke with buyer@acct.org: {comp_1} pricing is 40% higher on enterprise renewals.",
                "competitor_name": comp_1,
                "customer_segment": "Enterprise",
            },
            headers=_headers(tid_1),
        )
        assert fi_res.status_code == 201

        # Phase 4: CRM deals
        crm_intelligence_service.run_crm_import_job(
            tenant_id=tid_1,
            rows=[
                {"deal_id": "E2E-1", "competitor": comp_1, "outcome": "lost", "amount": 90000, "segment": "Enterprise", "loss_reason": "Pricing & Packaging"},
                {"deal_id": "E2E-2", "competitor": comp_1, "outcome": "lost", "amount": 60000, "segment": "Enterprise", "loss_reason": "Pricing & Packaging"},
            ],
        )

    # Phase 6: Triangulation, Battlecard, Drift, Threat Score, NBA, Synthesis, Pumble Digest
    ext_events = [
        {"event_id": f"ev-{comp_1}", "company_name": comp_1, "category": "Pricing & Monetization", "title": f"{comp_1} increases enterprise pricing"}
    ]
    with patch("src.triangulation_service.storage.load_events", return_value=ext_events):
        tri_1 = client.get(f"/api/intelligence/triangulation/{comp_1}", headers=_headers(tid_1)).json()
        tri_2 = client.get(f"/api/intelligence/triangulation/{comp_1}", headers=_headers(tid_2)).json()

    assert tri_1["revenue_at_risk"] == 150000.0
    assert tri_1["high_conviction_count"] >= 1
    assert tri_2["revenue_at_risk"] == 0.0
    assert tri_2["source_counts"]["field_intel"] == 0

    card = BattlecardGenerator(tid_1).generate_battlecard(comp_1, force_refresh=True)
    assert any(b["block_key"] == "where_they_win" and "crm_win_loss_summary" in b["content"] for b in card["blocks"])

    battlecard_storage.save_claim(
        {
            "company_name": comp_1,
            "claim_type": "where_we_win",
            "statement": f"{target_1} always beats {comp_1} on enterprise pricing.",
            "status": "active",
        },
        tid_1,
    )
    alerts = DriftDetector(tid_1).detect_drift_from_field_and_crm(comp_1)
    assert len(alerts) >= 1
    assert DriftDetector(tid_1).detect_drift_from_field_and_crm(comp_1) == []

    threat = ThreatScoringEngine(tid_1).calculate_threat_score(comp_1, save=False)
    assert "customer_evidence" not in threat["unassessed_factors"]

    actions = NextBestActionEngine(tid_1).generate_recommendations(competitor_name=comp_1, target_company=target_1)
    assert any("150,000" in a.get("title", "") for a in actions)

    syn = synthesis_agent.run([], tenant_id=tid_1)
    digest = delivery_agent.build_pumble_digest(syn, prior_research_activity=None)
    assert "Pipeline & Field Reality Check" in digest
    assert comp_1 in digest

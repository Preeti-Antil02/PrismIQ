"""
Phase 6 integration & unit tests:
- Cross-source triangulation (external event + Pumble field + CRM lost deals + G2/Reddit reviews)
- GET /api/intelligence/triangulation/{competitor} + tenant isolation
- BattlecardGenerator enrichment + DriftDetector.detect_drift_from_field_and_crm
- ThreatScoringEngine CRM loss rate & ARR pressure (preserving missing-data safeguard)
- NextBestActionEngine triangulated revenue-weighted actions
- synthesis_agent.run(..., tenant_id=...) + delivery_agent.build_pumble_digest reality check
"""

import uuid
from unittest.mock import patch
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
    synthesis_agent,
    triangulation_service,
)
from src.battlecard_drift import DriftDetector
from src.battlecard_generator import BattlecardGenerator
from src.customer_voice_service import CustomerVoiceService
from src.next_best_action_engine import NextBestActionEngine
from src.threat_scoring_engine import ThreatScoringEngine
from src.voice_classifier import RegexFallbackProvider

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_caches():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    battlecard_storage.clear_tenant_cache()
    yield
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    battlecard_storage.clear_tenant_cache()


def _auth_headers(tenant_id: str) -> dict:
    return {"Authorization": f"Bearer {_create_jwt_token(tenant_id, 'intel@prismiq.dev')}"}


def _seed_cross_source_data(tid: str, competitor: str = "Netlify"):
    tracked = [
        {"company_name": "Vercel", "is_target": True},
        {"company_name": competitor, "is_target": False},
    ]
    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.crm_intelligence_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        cv_svc = CustomerVoiceService(tid, classifier=RegexFallbackProvider())
        # Pumble field notes
        cv_svc.ingest_single_statement(
            raw_text=f"Rep reported {competitor} pricing tier hike is causing buyer pushback.",
            default_company=competitor,
            feedback_channel="pumble_field",
        )
        # G2 / Reddit reviews
        cv_svc.ingest_single_statement(
            raw_text=f"{competitor} pricing is too expensive with hidden bandwidth fees.",
            default_company=competitor,
            feedback_channel="g2",
        )
        # CRM deals (2 lost on Pricing & Packaging, 1 won)
        crm_intelligence_service.run_crm_import_job(
            tenant_id=tid,
            rows=[
                {"deal_id": "C-1", "competitor": competitor, "outcome": "lost", "amount": 120000, "segment": "Enterprise", "loss_reason": "Pricing & Packaging", "notes": "Lost on enterprise pricing"},
                {"deal_id": "C-2", "competitor": competitor, "outcome": "lost", "amount": 80000, "segment": "Mid-Market", "loss_reason": "Pricing & Packaging", "notes": "Bandwidth overage cost"},
                {"deal_id": "C-3", "competitor": competitor, "outcome": "won", "amount": 50000, "segment": "Mid-Market"},
            ],
        )


def test_cross_source_triangulation_and_endpoint_isolation():
    tid_a = str(uuid.uuid4())
    tid_b = str(uuid.uuid4())
    _seed_cross_source_data(tid_a, "Netlify")

    ext_events = [
        {
            "event_id": "ev-pricing-1",
            "company_name": "Netlify",
            "category": "Pricing & Monetization",
            "title": "Netlify revises enterprise bandwidth pricing",
        }
    ]
    with patch("src.triangulation_service.storage.load_events", return_value=ext_events):
        res_a = client.get("/api/intelligence/triangulation/Netlify", headers=_auth_headers(tid_a))
        assert res_a.status_code == 200
        data_a = res_a.json()
        assert data_a["revenue_at_risk"] == 200000.0
        assert data_a["high_conviction_count"] >= 1
        top = data_a["triangulated_signals"][0]
        assert top["aspect"] == "Pricing & Packaging"
        assert top["conviction"] == "High"
        assert set(["external_signal", "field_intel", "customer_reviews", "crm_deal"]).issubset(
            set(top["sources_present"])
        )

        # Tenant B sees zero deals/feedback
        res_b = client.get("/api/intelligence/triangulation/Netlify", headers=_auth_headers(tid_b))
        assert res_b.status_code == 200
        assert res_b.json()["crm_metrics"]["total_deals"] == 0
        assert res_b.json()["source_counts"]["field_intel"] == 0


def test_battlecard_enrichment_and_crm_field_drift_detection():
    tid = str(uuid.uuid4())
    _seed_cross_source_data(tid, "Netlify")

    gen = BattlecardGenerator(tid)
    card = gen.generate_battlecard("Netlify", force_refresh=True)
    blocks_by_key = {b["block_key"]: b for b in card.get("blocks", [])}
    assert "crm_win_loss_summary" in blocks_by_key["where_they_win"]["content"]
    assert blocks_by_key["where_they_win"]["content"]["crm_win_loss_summary"]["lost_arr"] == 200000.0
    assert "field_and_crm_objections" in blocks_by_key["objections_responses"]["content"]

    # Save an active positive pricing claim that contradicts the 66.7% CRM loss rate
    battlecard_storage.save_claim(
        {
            "company_name": "Netlify",
            "claim_type": "pricing_comparison",
            "subject": "Pricing & Packaging",
            "statement": "Our pricing is consistently lower than Netlify for all segments.",
            "status": "active",
            "confidence": "High",
        },
        tid,
    )
    detector = DriftDetector(tid)
    alerts1 = detector.detect_drift_from_field_and_crm("Netlify")
    assert len(alerts1) >= 1
    assert alerts1[0]["drift_type"] == "contradicted"
    assert "200,000" in alerts1[0]["new_evidence_excerpt"]

    # Idempotent: repeat call does not duplicate the alert
    alerts2 = detector.detect_drift_from_field_and_crm("Netlify")
    assert len(alerts2) == 0


def test_threat_scoring_crm_pressure_and_missing_data_safeguard():
    tid = str(uuid.uuid4())
    engine = ThreatScoringEngine(tid)

    # Empty workspace -> customer_evidence must remain unassessed
    with patch.object(engine, "_get_competitor_signals", return_value=[]), \
         patch.object(engine, "_get_competitor_claims", return_value=[]):
        empty_score = engine.calculate_threat_score("Netlify", save=False)
        assert empty_score["threat_level"] == "Unassessed"
        assert "customer_evidence" in empty_score["unassessed_factors"]

    # Seed CRM deals only (no feedback) -> customer_evidence assessed via CRM
    crm_intelligence_service.run_crm_import_job(
        tenant_id=tid,
        rows=[
            {"deal_id": "T-1", "competitor": "RivalOnlyCRM", "outcome": "lost", "amount": 150000},
            {"deal_id": "T-2", "competitor": "RivalOnlyCRM", "outcome": "lost", "amount": 100000},
        ],
    )
    with patch.object(engine, "_get_competitor_signals", return_value=[]), \
         patch.object(engine, "_get_competitor_claims", return_value=[]):
        crm_score = engine.calculate_threat_score("RivalOnlyCRM", save=False)
        assert "customer_evidence" not in crm_score["unassessed_factors"]
        assert crm_score["factor_contributions"]["customer_evidence"]["raw_score"] > 50.0


def test_next_best_action_revenue_weighted_triangulation():
    tid = str(uuid.uuid4())
    _seed_cross_source_data(tid, "Netlify")

    nba = NextBestActionEngine(tid)
    actions = nba.generate_recommendations(competitor_name="Netlify", target_company="Vercel")
    rev_actions = [a for a in actions if "200,000" in a.get("title", "")]
    assert len(rev_actions) >= 1
    assert rev_actions[0]["urgency"] == "Critical"
    assert any(ev.get("source") == "CRM Win/Loss" for ev in rev_actions[0].get("supporting_evidence", []))


def test_synthesis_and_pumble_digest_include_reality_check():
    tid = str(uuid.uuid4())
    _seed_cross_source_data(tid, "Netlify")

    findings = [
        {
            "company": "Netlify",
            "title": "Netlify updates enterprise plans",
            "url": "https://netlify.com/pricing",
            "why_it_matters": "Direct enterprise pricing overlap.",
            "tier": "must_know",
            "impact_score": 90,
        }
    ]
    syn = synthesis_agent.run(findings, tenant_id=tid)
    assert "field_and_pipeline_reality_check" in syn
    assert syn["field_and_pipeline_reality_check"]["total_lost_arr"] == 200000.0

    digest = delivery_agent.build_pumble_digest(syn, prior_research_activity=None)
    assert "Pipeline & Field Reality Check" in digest
    assert "200,000" in digest

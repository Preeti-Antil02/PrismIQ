"""
Phase 4 tests:
- CSV import via POST /api/crm/deals/import (202) + GET /api/crm/deals/import/{job_id}
- Re-import idempotency (updating open deal -> lost with new ARR without duplicates)
- PII scrubbing on loss_reason_detail
- Unknown competitor auto-staging into emerging_competitor_candidates
- Win/loss math (win_rate, loss_rate, won_arr, lost_arr, open_pipeline_at_risk,
  top_loss_reasons, segment_breakdown, None win_rate when 0 decided deals)
- Strict tenant isolation
"""

import io
import uuid
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

from src import workflow  # noqa: F401 - initialize analysis_agent before report_agent
from src.api import _create_jwt_token, app
from src import batch2_storage, batch4_storage, crm_intelligence_service
from src.voice_classifier import RegexFallbackProvider

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_caches():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    yield
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()


def _auth_headers(tenant_id: str) -> dict:
    return {"Authorization": f"Bearer {_create_jwt_token(tenant_id, 'revops@prismiq.dev')}"}


def test_crm_csv_import_end_to_end_and_idempotency():
    tid_a = str(uuid.uuid4())
    tid_b = str(uuid.uuid4())
    headers_a = _auth_headers(tid_a)
    headers_b = _auth_headers(tid_b)

    tracked = [
        {"company_name": "Vercel", "is_target": True},
        {"company_name": "Netlify", "is_target": False},
    ]

    csv_1 = (
        "deal_id,deal_name,competitor,outcome,amount,segment,notes,close_date\n"
        "D-1,Acme Corp,Netlify,Closed Won,$50000,Enterprise,Beat Netlify on SSO,2026-11-10\n"
        "D-2,Beta LLC,Netlify,Closed Lost,100000,Mid-Market,Lost to Netlify; pricing too expensive; contact cfo@beta.io,2026-11-15\n"
        "D-3,Gamma Inc,NewRivalCRM,Open,40000,SMB,Evaluating NewRivalCRM,2026-11-20\n"
    )

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.crm_intelligence_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        res1 = client.post(
            "/api/crm/deals/import",
            files={"file": ("deals.csv", io.BytesIO(csv_1.encode("utf-8")), "text/csv")},
            headers=headers_a,
        )
        assert res1.status_code == 202
        job_id = res1.json()["job_id"]
        assert res1.json()["total_rows"] == 3

        job_res = client.get(f"/api/crm/deals/import/{job_id}", headers=headers_a)
        assert job_res.status_code == 200
        job = job_res.json()["job"]
        assert job["status"] == "completed"
        assert job["processed_rows"] == 3

        # Tenant B cannot access Tenant A's job
        assert client.get(f"/api/crm/deals/import/{job_id}", headers=headers_b).status_code == 404

        # Verify PII scrubbed on D-2 and unknown competitor NewRivalCRM staged
        deals_a = batch2_storage.list_crm_deals(tid_a)
        d2 = next(d for d in deals_a if d["external_deal_id"] == "D-2")
        assert "cfo@beta.io" not in d2["loss_reason_detail"]
        assert "[REDACTED_EMAIL]" in d2["loss_reason_detail"]
        assert d2["loss_reason_category"] == "Pricing & Packaging"

        cands = batch4_storage.list_emerging_candidates(tid_a)
        assert len(cands) == 1
        assert cands[0]["company_name"] == "NewRivalCRM"

        # Re-import D-3 as Closed Lost with updated ARR (must upsert, not duplicate)
        csv_2 = (
            "deal_id,deal_name,competitor,outcome,amount,segment,loss_reason,notes,close_date\n"
            "D-3,Gamma Inc,NewRivalCRM,Closed Lost,65000,SMB,Pricing & Packaging,Switched for lower tier,2026-11-25\n"
        )
        res2 = client.post(
            "/api/crm/deals/import",
            files={"file": ("deals2.csv", io.BytesIO(csv_2.encode("utf-8")), "text/csv")},
            headers=headers_a,
        )
        assert res2.status_code == 202
        assert len(batch2_storage.list_crm_deals(tid_a)) == 3


def test_win_loss_math_and_segment_breakdown():
    tid = str(uuid.uuid4())
    headers = _auth_headers(tid)

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.crm_intelligence_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        crm_intelligence_service.run_crm_import_job(
            tenant_id=tid,
            rows=[
                {"deal_id": "1", "competitor": "Netlify", "outcome": "won", "amount": 50000, "segment": "Enterprise"},
                {"deal_id": "2", "competitor": "Netlify", "outcome": "lost", "amount": 150000, "segment": "Enterprise", "loss_reason": "Pricing & Packaging"},
                {"deal_id": "3", "competitor": "Netlify", "outcome": "lost", "amount": 30000, "segment": "Mid-Market", "loss_reason": "Integrations & API"},
                {"deal_id": "4", "competitor": "Netlify", "outcome": "open", "amount": 80000, "segment": "Enterprise"},
                {"deal_id": "5", "competitor": "OpenOnlyRival", "outcome": "open", "amount": 25000, "segment": "SMB"},
                {"deal_id": "6", "competitor": "", "outcome": "won", "amount": 10000, "segment": "SMB"},
            ],
        )

    summary_res = client.get("/api/crm/win-loss/summary", headers=headers)
    assert summary_res.status_code == 200
    summary = summary_res.json()

    assert summary["total_deals"] == 6
    assert summary["decided_deals"] == 4
    assert summary["overall_win_rate"] == 50.0
    assert summary["total_won_arr"] == 60000.0
    assert summary["total_lost_arr"] == 180000.0
    assert summary["total_open_pipeline_at_risk"] == 105000.0
    assert summary["unattributed_deals_count"] == 1

    comp_res = client.get("/api/crm/win-loss/Netlify", headers=headers)
    assert comp_res.status_code == 200
    netlify = comp_res.json()
    assert netlify["won_deals"] == 1
    assert netlify["lost_deals"] == 2
    assert netlify["open_deals"] == 1
    assert netlify["win_rate"] == 33.3
    assert netlify["loss_rate"] == 66.7
    assert netlify["lost_arr"] == 180000.0
    assert netlify["open_pipeline_at_risk"] == 80000.0
    assert netlify["top_loss_reasons"][0]["category"] == "Pricing & Packaging"
    assert netlify["segment_breakdown"]["Enterprise"]["win_rate"] == 50.0

    # Zero decided deals -> None win_rate
    open_only_res = client.get("/api/crm/win-loss/OpenOnlyRival", headers=headers)
    assert open_only_res.status_code == 200
    assert open_only_res.json()["win_rate"] is None
    assert open_only_res.json()["open_pipeline_at_risk"] == 25000.0


def test_crm_import_validation_tracks_bad_rows():
    tid = str(uuid.uuid4())
    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]):
        res = crm_intelligence_service.run_crm_import_job(
            tenant_id=tid,
            rows=[
                {"deal_name": "Missing ID"},
                {"deal_id": "OK-1", "competitor": "RivalA", "outcome": "won", "amount": -50},
                {"deal_id": "OK-2", "competitor": "RivalA", "outcome": "won", "amount": 12000},
            ],
        )
    assert res["status"] == "partial_failed"
    assert res["processed_rows"] == 1
    assert res["failed_rows"] == 2

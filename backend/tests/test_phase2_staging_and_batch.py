"""
Phase 2 tests:
- Sync ingest_single_statement with PII redaction, tracked resolution, and unknown competitor staging
- Async/batch run_feedback_batch_job with ingestion_jobs tracking and dedup
- Strict tenant isolation for emerging_competitor_candidates and feedback records
"""

from unittest.mock import patch

from src import batch2_storage, batch4_storage
from src.customer_voice_service import CustomerVoiceService
from src.voice_classifier import RegexFallbackProvider

TENANT_A = "11111111-1111-1111-1111-111111111111"
TENANT_B = "22222222-2222-2222-2222-222222222222"


def setup_function():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()


def test_sync_ingest_single_statement_stages_unknown_competitor_and_redacts_pii():
    tracked_rows = [
        {"company_name": "Vercel", "is_target": True},
        {"company_name": "Netlify", "is_target": False},
    ]
    svc = CustomerVoiceService(TENANT_A, classifier=RegexFallbackProvider())

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked_rows), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked_rows):
        res1 = svc.ingest_single_statement(
            raw_text="Prospect (cto@buyer.io) said NewRivalAI pricing is expensive compared to Vercel.",
            default_company="NewRivalAI",
            feedback_channel="pumble_field",
        )
        assert len(res1["records"]) == 1
        rec1 = res1["records"][0]
        assert "cto@buyer.io" not in rec1["raw_quote"]
        assert "[REDACTED_EMAIL]" in rec1["raw_quote"]
        assert rec1["canonical_company_name"] is None
        assert len(res1["staged_candidates"]) == 1
        assert res1["staged_candidates"][0]["company_name"] == "NewRivalAI"
        assert res1["staged_candidates"][0]["corroboration_count"] == 1

        # Second mention of same unknown competitor increments corroboration_count
        res2 = svc.ingest_single_statement(
            raw_text="Another rep noted NewRivalAI lacks SSO.",
            default_company="NewRivalAI",
            feedback_channel="pumble_field",
        )
        assert res2["staged_candidates"][0]["corroboration_count"] == 2

        # Tenant B has zero candidates
        assert batch4_storage.list_emerging_candidates(TENANT_B) == []


def test_sync_ingest_resolves_tracked_competitor_without_staging():
    tracked_rows = [
        {"company_name": "Vercel", "is_target": True},
        {"company_name": "Netlify", "is_target": False},
    ]
    svc = CustomerVoiceService(TENANT_A, classifier=RegexFallbackProvider())

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked_rows), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked_rows):
        res = svc.ingest_single_statement(
            raw_text="Netlify onboarding was a nightmare for our team.",
            default_company="netlify inc.",
            feedback_channel="in_app",
        )
        assert len(res["records"]) == 1
        assert res["records"][0]["company_name"] == "Netlify"
        assert res["records"][0]["canonical_company_name"] == "Netlify"
        assert res["staged_candidates"] == []
        assert batch4_storage.list_emerging_candidates(TENANT_A) == []


def test_run_feedback_batch_job_tracks_progress_and_dedup():
    tracked_rows = [{"company_name": "Netlify", "is_target": False}]
    svc = CustomerVoiceService(TENANT_A, classifier=RegexFallbackProvider())

    job = batch2_storage.create_ingestion_job(
        tenant_id=TENANT_A,
        job_type="review_csv",
        total_rows=3,
    )

    rows = [
        {"review": "Netlify pricing is very expensive for growing teams.", "company_name": "Netlify"},
        {"review": "Netlify pricing is very expensive for growing teams.", "company_name": "Netlify"},  # duplicate
        {"review": "hi", "company_name": "Netlify"},  # too short -> failed row
    ]

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked_rows), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked_rows):
        result = svc.run_feedback_batch_job(rows=rows, default_company="Netlify", job_id=job["id"])

    assert result["processed_rows"] == 1
    assert result["duplicate_rows"] == 1
    assert result["failed_rows"] == 1
    assert result["status"] == "partial_failed"

    updated_job = batch2_storage.get_ingestion_job(job["id"], TENANT_A)
    assert updated_job["status"] == "partial_failed"
    assert updated_job["processed_rows"] == 1
    assert updated_job["duplicate_rows"] == 1
    assert updated_job["failed_rows"] == 1

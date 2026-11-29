"""
Phase 1 storage, deduplication, unknown-competitor, CRM deal upsert,
ingestion job lifecycle, and tenant isolation tests.
"""

from pathlib import Path
from src import batch2_storage
from src.customer_voice_service import CustomerVoiceService
from src.document_ingestion_service import DocumentIngestionService

TENANT_A = "11111111-1111-1111-1111-111111111111"
TENANT_B = "22222222-2222-2222-2222-222222222222"


def setup_function():
    batch2_storage.clear_tenant_cache()


def test_feedback_deduplication_and_unknown_competitor_storage():
    records = [
        {
            "company_name": "UnlistedStartupAI",
            "feedback_channel": "pumble_field",
            "category": "pricing_complaint",
            "sentiment": "negative",
            "raw_quote": "Prospect said UnlistedStartupAI is 30% cheaper for small teams.",
            "aspect": "Pricing & Billing",
        },
        # Duplicate content should be skipped
        {
            "company_name": "UnlistedStartupAI",
            "feedback_channel": "pumble_field",
            "category": "pricing_complaint",
            "sentiment": "negative",
            "raw_quote": "Prospect said UnlistedStartupAI is 30% cheaper for small teams.",
            "aspect": "Pricing & Billing",
        },
        # External ID dedup
        {
            "company_name": "UnlistedStartupAI",
            "feedback_channel": "g2",
            "external_id": "g2-rev-9001",
            "category": "dislike",
            "sentiment": "negative",
            "raw_quote": "Onboarding took 3 weeks.",
            "aspect": "Onboarding & Setup",
        },
        {
            "company_name": "UnlistedStartupAI",
            "feedback_channel": "g2",
            "external_id": "g2-rev-9001",
            "category": "dislike",
            "sentiment": "negative",
            "raw_quote": "Slightly edited onboarding took 3 weeks.",
            "aspect": "Onboarding & Setup",
        },
    ]

    saved = batch2_storage.save_feedback_records(records, TENANT_A)
    assert len(saved) == 2

    listed_a = batch2_storage.list_feedback_records(TENANT_A, company_name="UnlistedStartupAI")
    listed_b = batch2_storage.list_feedback_records(TENANT_B, company_name="UnlistedStartupAI")
    assert len(listed_a) == 2
    assert len(listed_b) == 0


def test_feedback_themes_upsert_no_duplicates():
    svc = CustomerVoiceService(TENANT_A)
    svc.ingest_feedback_rows(
        [{"review": "Their pricing is too expensive and hidden fees.", "company_name": "RivalCo"}],
        default_company="RivalCo",
    )
    svc.ingest_feedback_rows(
        [{"review": "Another pricing hike this quarter, very costly.", "company_name": "RivalCo"}],
        default_company="RivalCo",
    )

    themes = batch2_storage.list_feedback_themes(TENANT_A, company_name="RivalCo")
    pricing_themes = [t for t in themes if t.get("category") == "pricing_complaint"]
    assert len(pricing_themes) == 1
    assert pricing_themes[0]["occurrence_count"] == 2


def test_crm_deals_upsert_idempotency_and_isolation():
    batch2_storage.upsert_crm_deals(
        [
            {
                "crm_provider": "csv",
                "external_deal_id": "DEAL-101",
                "deal_name": "Acme Corp",
                "raw_competitor_name": "Netlify",
                "canonical_company_name": "Netlify",
                "outcome": "open",
                "deal_amount": 50000,
                "customer_segment": "Mid-Market",
            }
        ],
        TENANT_A,
    )
    # Re-import same deal with updated outcome & amount
    batch2_storage.upsert_crm_deals(
        [
            {
                "crm_provider": "csv",
                "external_deal_id": "DEAL-101",
                "deal_name": "Acme Corp",
                "raw_competitor_name": "Netlify",
                "canonical_company_name": "Netlify",
                "outcome": "lost",
                "deal_amount": 75000,
                "customer_segment": "Mid-Market",
                "loss_reason_category": "Pricing & Packaging",
            }
        ],
        TENANT_A,
    )

    deals_a = batch2_storage.list_crm_deals(TENANT_A)
    deals_b = batch2_storage.list_crm_deals(TENANT_B)
    assert len(deals_a) == 1
    assert deals_a[0]["outcome"] == "lost"
    assert deals_a[0]["deal_amount"] == 75000.0
    assert len(deals_b) == 0


def test_ingestion_jobs_lifecycle_and_isolation():
    job = batch2_storage.create_ingestion_job(
        tenant_id=TENANT_A,
        job_type="crm_csv",
        total_rows=10,
        metadata={"filename": "deals.csv"},
    )
    assert job["status"] == "queued"

    updated = batch2_storage.update_ingestion_job(
        job_id=job["id"],
        tenant_id=TENANT_A,
        status="completed",
        processed_rows=8,
        duplicate_rows=2,
        failed_rows=0,
    )
    assert updated is not None
    assert updated["status"] == "completed"
    assert updated["completed_at"] is not None
    assert batch2_storage.get_ingestion_job(job["id"], TENANT_B) is None


def test_document_ingestion_redacts_pii():
    parsed = DocumentIngestionService.parse_direct_text(
        raw_text="Customer alice@example.com called from 415-555-0188 about Vercel pricing.",
        title="Call Note",
        source_type="notes",
    )
    assert "alice@example.com" not in parsed["raw_content"]
    assert "415-555-0188" not in parsed["raw_content"]
    assert parsed["metadata"].get("pii_redactions_count") == 2


def test_migration_016_contains_expected_tables_and_rls():
    repo_root = Path(__file__).resolve().parent.parent.parent
    mig_016 = (repo_root / "backend" / "migrations" / "016_field_intel_pumble_crm_and_jobs.sql").read_text(
        encoding="utf-8"
    )
    assert "CREATE TABLE IF NOT EXISTS crm_competitive_deals" in mig_016
    assert "CREATE TABLE IF NOT EXISTS ingestion_jobs" in mig_016
    assert "ALTER TABLE crm_competitive_deals ENABLE ROW LEVEL SECURITY;" in mig_016
    assert "ALTER TABLE ingestion_jobs ENABLE ROW LEVEL SECURITY;" in mig_016

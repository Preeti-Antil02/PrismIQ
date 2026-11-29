"""
PrismIQ Batch 2 REST API Routes:
Document Ingestion, Customer Voice, and Next Best Action Engine.
"""

import logging
import uuid
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import batch2_storage
from . import crm_intelligence_service
from . import pumble_ingest_service
from . import review_collector_service
from . import triangulation_service
from .customer_voice_service import CustomerVoiceService
from .document_ingestion_service import DocumentIngestionError, DocumentIngestionService
from .next_best_action_engine import NextBestActionEngine

logger = logging.getLogger(__name__)

router = APIRouter(tags=["batch2_intelligence"])


# ============================================================================
# Helpers
# ============================================================================

def _get_tenant(
    authorization: Optional[str] = Header(None),
    tenant_id: Optional[str] = Query(None),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
) -> str:
    from .api import get_current_tenant
    return get_current_tenant(authorization=authorization, tenant_id=tenant_id, x_tenant_id=x_tenant_id)


# ============================================================================
# Pydantic Schemas
# ============================================================================

class IngestDirectTextRequest(BaseModel):
    title: str = Field("Direct Input", description="Title or document name")
    text: str = Field(..., min_length=10, description="Raw text or review content")
    source_type: str = Field("notes", description="customer_review, support_ticket, interview, notes")
    company_name: Optional[str] = Field(None, description="Optional target or competitor company name")
    metadata: Optional[Dict[str, Any]] = Field(None, description="Arbitrary metadata dictionary")


class FieldIntelIngestRequest(BaseModel):
    text: str = Field(..., min_length=10, description="Raw sales/CSM field note or competitor mention")
    competitor_name: Optional[str] = Field(None, description="Optional competitor name")
    category: Optional[str] = Field(None, description="Optional explicit Customer Voice category override")
    customer_segment: Optional[str] = Field("general", description="Customer tier or segment")
    deal_context: Optional[str] = Field(None, description="Optional deal or account context")
    submitted_by: Optional[str] = Field(None, description="Optional rep or CSM identifier")
    title: Optional[str] = Field(None, description="Optional entry title")


class PumbleSyncRequest(BaseModel):
    channel_id: Optional[str] = Field(None, description="Optional Pumble channel ID override")
    limit: int = Field(50, ge=1, le=100, description="Maximum recent messages to fetch")


class ReviewCollectRequest(BaseModel):
    competitors: Optional[List[str]] = Field(None, description="Optional competitor names (defaults to active tracked)")
    sources: List[str] = Field(default_factory=lambda: ["reddit", "tavily"], description="Review sources: reddit, tavily")
    sync: bool = Field(False, description="Execute synchronously when True instead of background task")


class CustomerFeedbackRow(BaseModel):
    review: str = Field(..., min_length=5, description="Customer review, quote, or comment")
    company_name: Optional[str] = Field(None, description="Target or competitor company name")
    category: Optional[str] = Field(None, description="love, dislike, feature_request, product_complaint, pricing_complaint, onboarding_issue, reason_for_switching, reason_for_choosing_competitor")
    sentiment: Optional[str] = Field(None, description="positive, negative, neutral")
    aspect: Optional[str] = Field(None, description="Product area or aspect")
    channel: Optional[str] = Field("customer_review", description="g2, reddit, support_ticket, interview, survey")
    customer_segment: Optional[str] = Field("general", description="Customer tier or segment")
    date: Optional[str] = Field(None, description="Publication date")


class BatchCustomerVoiceRequest(BaseModel):
    default_company: str = Field(..., description="Fallback company name if row lacks company")
    records: List[CustomerFeedbackRow] = Field(..., description="Array of customer feedback rows")
    document_id: Optional[str] = Field(None, description="Optional linked raw_document ID")


class UpdateActionStatusRequest(BaseModel):
    status: str = Field(..., description="New status: accept, dismiss, complete, irrelevant")
    notes: Optional[str] = Field(None, description="Review justification or execution notes")
    user_id: Optional[str] = Field("analyst", description="Reviewer name or identifier")
    changed_by: Optional[str] = Field(None, description="Optional reviewer display name")


class GenerateActionsRequest(BaseModel):
    competitor_name: Optional[str] = Field(None, description="Optional competitor filter")
    target_company: Optional[str] = Field(None, description="Target company name")
    force_refresh: Optional[bool] = Field(False, description="Force fresh regeneration")


# ============================================================================
# 1. Document Ingestion Routes
# ============================================================================

@router.post("/api/ingest/upload", status_code=status.HTTP_201_CREATED)
async def upload_document_endpoint(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    source_type: str = Form("notes"),
    company_name: Optional[str] = Form(None),
    async_mode: bool = Form(True),
    tenant_id: str = Depends(_get_tenant),
):
    """
    Ingest CSV, PDF, DOCX, or TXT file with deduplication and tenant isolation.
    Customer review CSVs default to async background batch classification (202 Accepted).
    """
    try:
        content_bytes = await file.read()
        parsed = DocumentIngestionService.parse_file(
            file_bytes=content_bytes,
            filename=file.filename or "upload.txt",
            source_type=source_type,
            metadata={"company_name": company_name} if company_name else {},
        )
        saved = batch2_storage.save_document(parsed, tenant_id)

        # Automatic downstream routing if CSV contains rows
        if parsed.get("file_format") == "csv" and parsed.get("parsed_records"):
            rows = parsed["parsed_records"]
            if source_type == "customer_review":
                cv_svc = CustomerVoiceService(tenant_id)
                if async_mode:
                    job = batch2_storage.create_ingestion_job(
                        tenant_id=tenant_id,
                        job_type="review_csv",
                        total_rows=len(rows),
                        metadata={"filename": file.filename or "upload.csv", "company_name": company_name},
                    )
                    background_tasks.add_task(
                        cv_svc.run_feedback_batch_job,
                        rows=rows,
                        default_company=company_name or "",
                        document_id=saved["id"],
                        feedback_channel="customer_review",
                        job_id=job["id"],
                    )
                    return JSONResponse(
                        status_code=status.HTTP_202_ACCEPTED,
                        content={
                            "status": "queued",
                            "job_id": job["id"],
                            "document": saved,
                            "parsed_records_count": len(rows),
                        },
                    )
                elif company_name:
                    cv_svc.ingest_feedback_rows(rows, default_company=company_name, document_id=saved["id"])

        return {
            "status": "success",
            "document": saved,
            "parsed_records_count": len(parsed.get("parsed_records", [])),
        }
    except DocumentIngestionError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Upload document error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to process document upload.")


@router.post("/api/ingest/direct-text", status_code=status.HTTP_201_CREATED)
def direct_text_ingest_endpoint(
    payload: IngestDirectTextRequest,
    tenant_id: str = Depends(_get_tenant),
):
    """
    Ingest raw text or pasted transcript with content deduplication.
    """
    try:
        meta = payload.metadata or {}
        if payload.company_name:
            meta["company_name"] = payload.company_name

        parsed = DocumentIngestionService.parse_direct_text(
            raw_text=payload.text,
            title=payload.title,
            source_type=payload.source_type,
            metadata=meta,
        )
        saved = batch2_storage.save_document(parsed, tenant_id)
        return {"status": "success", "document": saved}
    except DocumentIngestionError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/api/ingest/documents")
def list_documents_endpoint(
    source_type: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(_get_tenant),
):
    """List ingested documents with source_type filter."""
    docs = batch2_storage.list_documents(tenant_id, source_type=source_type, limit=limit, offset=offset)
    return {"documents": docs, "count": len(docs), "limit": limit, "offset": offset}


@router.post("/api/ingest/field-intel", status_code=status.HTTP_201_CREATED)
def ingest_field_intel_endpoint(
    payload: FieldIntelIngestRequest,
    tenant_id: str = Depends(_get_tenant),
):
    """
    In-app quick capture for sales/CSM competitive field intelligence.
    Runs synchronous PII redaction, Gemini classification (w/ regex fallback),
    entity resolution, and unknown-competitor staging.
    """
    try:
        return pumble_ingest_service.ingest_field_intel(
            tenant_id=tenant_id,
            text=payload.text,
            competitor_name=payload.competitor_name,
            category=payload.category,
            customer_segment=payload.customer_segment or "general",
            deal_context=payload.deal_context,
            submitted_by=payload.submitted_by,
            source_channel="in_app_field",
            title=payload.title,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Field intel ingest error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to ingest field intelligence.")


@router.post("/api/ingest/pumble")
async def ingest_pumble_trigger_endpoint(
    request: Request,
    tenant_id: str = Depends(_get_tenant),
):
    """
    Real-time Pumble slash command / app trigger webhook receiver.
    Accepts JSON or application/x-www-form-urlencoded payloads.
    """
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        body = await request.json()
        payload = body if isinstance(body, dict) else {}
    else:
        form_data = await request.form()
        payload = {k: v for k, v in form_data.items()}

    return pumble_ingest_service.handle_pumble_trigger(tenant_id=tenant_id, payload=payload)


@router.post("/api/ingest/pumble/sync")
def sync_pumble_channel_endpoint(
    payload: Optional[PumbleSyncRequest] = None,
    tenant_id: str = Depends(_get_tenant),
):
    """
    Poll an opted-in Pumble channel via Pumble API Addon `ApiKey` and ingest
    new competitive intelligence messages with deduplication.
    """
    req = payload or PumbleSyncRequest()
    return pumble_ingest_service.sync_pumble_channel(
        tenant_id=tenant_id,
        limit=req.limit,
        channel_id=req.channel_id,
    )


# ============================================================================
# 2. Customer Voice Routes
# ============================================================================

@router.post("/api/customer-voice/ingest", status_code=status.HTTP_201_CREATED)
def customer_voice_ingest_endpoint(
    payload: BatchCustomerVoiceRequest,
    tenant_id: str = Depends(_get_tenant),
):
    """Ingest and classify customer reviews, tickets, and feedback rows."""
    svc = CustomerVoiceService(tenant_id)
    raw_dicts = [r.dict() for r in payload.records]
    saved = svc.ingest_feedback_rows(
        rows=raw_dicts,
        default_company=payload.default_company,
        document_id=payload.document_id,
    )
    return {"status": "success", "saved_count": len(saved), "saved_records_count": len(saved), "records": saved}


@router.get("/api/customer-voice/feedback")
def get_customer_feedback_endpoint(
    company_name: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    sentiment: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(_get_tenant),
):
    """Retrieve customer feedback records filtered by category and sentiment."""
    items = batch2_storage.list_feedback_records(
        tenant_id=tenant_id,
        company_name=company_name,
        category=category,
        sentiment=sentiment,
        limit=limit,
        offset=offset,
    )
    return {"feedback": items, "count": len(items)}


@router.get("/api/customer-voice/themes")
def get_customer_voice_themes_endpoint(
    company_name: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    only_opportunities: bool = Query(False),
    tenant_id: str = Depends(_get_tenant),
):
    """Retrieve synthesized customer feedback themes with empirical sample sizes."""
    themes = batch2_storage.list_feedback_themes(
        tenant_id=tenant_id,
        company_name=company_name,
        category=category,
        only_opportunities=only_opportunities,
    )
    return {"themes": themes, "count": len(themes)}


@router.get("/api/customer-voice/competitive-comparison")
def get_competitive_comparison_endpoint(
    target_company: str = Query(...),
    competitor_name: str = Query(...),
    tenant_id: str = Depends(_get_tenant),
):
    """
    Compare competitor complaints against our customer sentiment/claims
    to discover high-leverage competitive opportunities.
    """
    svc = CustomerVoiceService(tenant_id)
    res = svc.generate_competitive_opportunities(target_company, competitor_name)
    return res


# ============================================================================
# 3. Next Best Action Engine Routes
# ============================================================================

@router.post("/api/next-best-actions/generate", status_code=status.HTTP_201_CREATED)
def generate_next_best_actions_endpoint(
    payload: Optional[GenerateActionsRequest] = None,
    competitor_name: Optional[str] = Query(None),
    target_company: str = Query("Our Company"),
    force_refresh: bool = Query(False),
    tenant_id: str = Depends(_get_tenant),
):
    """
    Synthesize cross-persona recommendations across Sales, Product, Marketing, Leadership.
    """
    eff_comp = (payload.competitor_name if payload and payload.competitor_name else competitor_name)
    eff_target = (payload.target_company if payload and payload.target_company else target_company)
    eff_refresh = bool(payload.force_refresh) if payload and payload.force_refresh is not None else force_refresh
    engine = NextBestActionEngine(tenant_id)
    actions = engine.generate_recommendations(
        competitor_name=eff_comp,
        target_company=eff_target,
        force_refresh=eff_refresh,
    )
    return {"status": "success", "actions_generated": len(actions), "count": len(actions), "actions": actions}


@router.get("/api/next-best-actions")
def list_next_best_actions_endpoint(
    team: Optional[str] = Query(None, description="Sales, Product, Marketing, Leadership"),
    urgency: Optional[str] = Query(None, description="Critical, High, Medium, Low"),
    status: Optional[str] = Query(None, description="pending, accepted, dismissed, completed, irrelevant"),
    related_competitor: Optional[str] = Query(None),
    competitor_name: Optional[str] = Query(None),
    target_company: Optional[str] = Query(None),
    company: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(_get_tenant),
):
    """List Next Best Actions with filters; synthesizes from tenant events when workspace has 0 actions."""
    eff_comp = related_competitor or competitor_name
    eff_target = target_company or company or "Our Company"
    existing_any = batch2_storage.list_next_best_actions(tenant_id=tenant_id, limit=1)
    if not existing_any:
        try:
            from . import storage
            has_events = bool(storage.load_events(tenant_id=tenant_id))
            has_findings = (storage._get_data_dir() / f"findings_{tenant_id}.json").exists()
            if has_events or has_findings:
                NextBestActionEngine(tenant_id).generate_recommendations(target_company=eff_target)
        except Exception as exc:
            logger.warning(f"Auto-synthesis of Next Best Actions skipped for {tenant_id}: {exc}")

    actions = batch2_storage.list_next_best_actions(
        tenant_id=tenant_id,
        team=team,
        urgency=urgency,
        status=status,
        related_competitor=eff_comp,
        limit=limit,
        offset=offset,
    )
    return {"actions": actions, "count": len(actions)}


@router.patch("/api/next-best-actions/{action_id}/status")
def update_action_status_endpoint(
    action_id: str,
    payload: UpdateActionStatusRequest,
    tenant_id: str = Depends(_get_tenant),
):
    """Transition recommendation status with audit logging."""
    engine = NextBestActionEngine(tenant_id)
    try:
        updated = engine.update_action_review_status(
            action_id=action_id,
            new_status=payload.status,
            user_id=payload.changed_by or payload.user_id or "analyst",
            notes=payload.notes,
        )
        if not updated:
            raise HTTPException(status_code=404, detail="Action not found.")
        return {"status": "success", "action": updated}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/api/next-best-actions/{action_id}/audits")
def get_action_audits_endpoint(
    action_id: str,
    tenant_id: str = Depends(_get_tenant),
):
    """Retrieve audit history of user reviews for an action."""
    audits = batch2_storage.list_action_audits(action_id, tenant_id)
    return {"action_id": action_id, "audits": audits, "count": len(audits)}


# ============================================================================
# 4. CRM Win/Loss Attribution Routes (Phase 4)
# ============================================================================

@router.post("/api/crm/deals/import", status_code=status.HTTP_202_ACCEPTED)
async def import_crm_deals_endpoint(
    request: Request,
    background_tasks: BackgroundTasks,
    file: Optional[UploadFile] = File(None),
    crm_provider: str = Form("csv"),
    tenant_id: str = Depends(_get_tenant),
):
    """
    Import CRM competitive deals via CSV/TSV upload or JSON payload (`{"deals": [...]}`).
    Queues an async ingestion job and returns 202 Accepted with job_id.
    """
    rows: List[Dict[str, Any]] = []
    filename = "crm_deals.json"
    provider = (crm_provider or "csv").strip().lower()

    if file is not None:
        try:
            content_bytes = await file.read()
            parsed = DocumentIngestionService.parse_file(
                file_bytes=content_bytes,
                filename=file.filename or "crm_deals.csv",
                source_type="crm_deals",
            )
            batch2_storage.save_document(parsed, tenant_id)
            rows = parsed.get("parsed_records") or []
            filename = file.filename or "crm_deals.csv"
        except DocumentIngestionError as e:
            raise HTTPException(status_code=400, detail=str(e))
    else:
        content_type = (request.headers.get("content-type") or "").lower()
        if "application/json" in content_type:
            body = await request.json()
            if isinstance(body, dict):
                rows = body.get("deals") or body.get("records") or []
                provider = str(body.get("crm_provider") or provider).strip().lower()
            elif isinstance(body, list):
                rows = body
        if not rows:
            raise HTTPException(
                status_code=400,
                detail="Provide a non-empty CSV/TSV file or JSON payload with 'deals'.",
            )

    job = batch2_storage.create_ingestion_job(
        tenant_id=tenant_id,
        job_type="crm_csv",
        total_rows=len(rows),
        metadata={"filename": filename, "crm_provider": provider},
    )
    background_tasks.add_task(
        crm_intelligence_service.run_crm_import_job,
        tenant_id=tenant_id,
        rows=rows,
        crm_provider=provider,
        job_id=job["id"],
    )

    return {
        "status": "queued",
        "job_id": job["id"],
        "total_rows": len(rows),
    }


@router.get("/api/crm/deals/import/{job_id}")
def get_crm_import_job_endpoint(
    job_id: str,
    tenant_id: str = Depends(_get_tenant),
):
    """Retrieve status and counts for a CRM deal import job."""
    job = batch2_storage.get_ingestion_job(job_id, tenant_id)
    if not job:
        raise HTTPException(status_code=404, detail="Ingestion job not found.")
    return {"job": job}


@router.get("/api/crm/win-loss/summary")
def get_crm_win_loss_summary_endpoint(
    segment: Optional[str] = Query(None),
    days: Optional[int] = Query(None, ge=1, le=3650),
    tenant_id: str = Depends(_get_tenant),
):
    """Compute workspace-wide competitive win/loss and ARR-at-risk rollup."""
    return crm_intelligence_service.compute_win_loss_summary(
        tenant_id=tenant_id,
        segment=segment,
        days=days,
    )


@router.get("/api/crm/win-loss/{competitor}")
def get_crm_competitor_win_loss_endpoint(
    competitor: str,
    segment: Optional[str] = Query(None),
    days: Optional[int] = Query(None, ge=1, le=3650),
    tenant_id: str = Depends(_get_tenant),
):
    """Compute detailed competitive win/loss metrics for a single competitor."""
    return crm_intelligence_service.compute_competitor_win_loss(
        tenant_id=tenant_id,
        competitor=competitor,
        segment=segment,
        days=days,
    )


# ============================================================================
# 5. Ingestion Jobs & Free Review Collection Routes (Phase 5)
# ============================================================================

@router.get("/api/ingest/jobs")
def list_ingestion_jobs_endpoint(
    job_type: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(_get_tenant),
):
    """List async ingestion jobs for the authenticated tenant."""
    jobs = batch2_storage.list_ingestion_jobs(
        tenant_id=tenant_id,
        job_type=job_type,
        status=status_filter,
        limit=limit,
        offset=offset,
    )
    return {"jobs": jobs, "count": len(jobs)}


@router.get("/api/ingest/jobs/{job_id}")
def get_ingestion_job_endpoint(
    job_id: str,
    tenant_id: str = Depends(_get_tenant),
):
    """Retrieve tenant-scoped status and counts for any ingestion job."""
    job = batch2_storage.get_ingestion_job(job_id, tenant_id)
    if not job:
        raise HTTPException(status_code=404, detail="Ingestion job not found.")
    return {"job": job}


@router.post("/api/reviews/collect", status_code=status.HTTP_202_ACCEPTED)
def collect_reviews_endpoint(
    background_tasks: BackgroundTasks,
    payload: Optional[ReviewCollectRequest] = None,
    tenant_id: str = Depends(_get_tenant),
):
    """
    Trigger free automated review collection (Reddit public JSON + Tavily snippets)
    for tracked competitors.
    """
    req = payload or ReviewCollectRequest()
    job = batch2_storage.create_ingestion_job(
        tenant_id=tenant_id,
        job_type="review_collect",
        total_rows=0,
        metadata={"competitors": req.competitors, "sources": req.sources},
    )

    if req.sync:
        result = review_collector_service.run_review_collection_job(
            tenant_id=tenant_id,
            competitors=req.competitors,
            sources=req.sources,
            job_id=job["id"],
        )
        return result

    background_tasks.add_task(
        review_collector_service.run_review_collection_job,
        tenant_id=tenant_id,
        competitors=req.competitors,
        sources=req.sources,
        job_id=job["id"],
    )
    return {
        "status": "queued",
        "job_id": job["id"],
        "sources": req.sources,
    }


# ============================================================================
# 6. Cross-Source Triangulation Route (Phase 6)
# ============================================================================

@router.get("/api/intelligence/triangulation/{competitor}")
def get_competitor_triangulation_endpoint(
    competitor: str,
    tenant_id: str = Depends(_get_tenant),
):
    """Return cross-source triangulated intelligence for a competitor."""
    return triangulation_service.build_competitor_triangulation(
        tenant_id=tenant_id,
        competitor_name=competitor,
    )


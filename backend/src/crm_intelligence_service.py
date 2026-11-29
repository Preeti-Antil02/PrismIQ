"""
CRM Win/Loss Attribution Service for PrismIQ (CSV-First, HubSpot-Ready).

Provides:
- Pluggable CRMConnector interface (with CSVCRMConnector)
- Flexible CRM row validation, normalization, and PII redaction
- Async batch import runner with ingestion_jobs tracking & unknown-competitor staging
- Deterministic per-competitor & workspace-wide Win/Loss and ARR-at-risk analytics
"""

from abc import ABC, abstractmethod
from datetime import datetime, timedelta, timezone
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

from . import batch2_storage, pii_sanitizer
from .customer_voice_service import CustomerVoiceService
from .emerging_competitor_service import EmergingCompetitorService, normalize_company_name
from .voice_classifier import get_voice_classifier

logger = logging.getLogger(__name__)


def _first_present(row: Dict[str, Any], keys: Tuple[str, ...]) -> Any:
    for k in keys:
        if k in row and row[k] is not None and str(row[k]).strip() != "":
            return row[k]
    # Case-insensitive fallback
    lower_map = {str(k).strip().lower(): v for k, v in row.items()}
    for k in keys:
        val = lower_map.get(k.lower())
        if val is not None and str(val).strip() != "":
            return val
    return None


def _normalize_outcome(raw_outcome: Any) -> str:
    val = re.sub(r"[\s_-]+", " ", str(raw_outcome or "").strip().lower())
    if val in ("won", "win", "closed won", "closedwon"):
        return "won"
    if val in ("lost", "loss", "closed lost", "closedlost"):
        return "lost"
    return "open"


def _parse_amount(raw_amount: Any) -> float:
    if raw_amount is None or str(raw_amount).strip() == "":
        return 0.0
    cleaned = re.sub(r"[$,\s]", "", str(raw_amount).strip())
    val = float(cleaned)
    if val < 0:
        raise ValueError("deal_amount cannot be negative")
    return round(val, 2)


def _parse_datetime(raw_dt: Any) -> Optional[datetime]:
    if not raw_dt:
        return None
    if isinstance(raw_dt, datetime):
        return raw_dt if raw_dt.tzinfo else raw_dt.replace(tzinfo=timezone.utc)
    s = str(raw_dt).strip()
    if not s:
        return None
    try:
        iso = s.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


class CRMConnector(ABC):
    """Pluggable connector interface for CRM deal ingestion (CSV, HubSpot, etc.)."""

    provider_name: str = "unknown"

    @abstractmethod
    def fetch_deals(self, tenant_id: str, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        """Fetch raw deal rows from the CRM source."""


class CSVCRMConnector(CRMConnector):
    """Normalizes tabular CSV/JSON deal rows into canonical CRM deal payloads."""

    provider_name: str = "csv"

    def __init__(self, rows: Optional[List[Dict[str, Any]]] = None):
        self._rows = rows or []

    def fetch_deals(self, tenant_id: str, since: Optional[datetime] = None) -> List[Dict[str, Any]]:
        return list(self._rows)


def parse_and_validate_crm_rows(
    rows: List[Dict[str, Any]],
    crm_provider: str = "csv",
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    Normalize, validate, and PII-scrub raw CRM rows.
    Returns (valid_deals, error_messages).
    """
    valid: List[Dict[str, Any]] = []
    errors: List[str] = []

    for idx, row in enumerate(rows):
        if not isinstance(row, dict):
            errors.append(f"Row {idx}: expected object/dict")
            continue

        ext_id = _first_present(row, ("external_deal_id", "deal_id", "opportunity_id", "id"))
        if not ext_id:
            errors.append(f"Row {idx}: missing required external_deal_id / deal_id")
            continue

        raw_amount = _first_present(row, ("deal_amount", "amount", "arr", "value"))
        try:
            amount = _parse_amount(raw_amount)
        except (ValueError, TypeError) as e:
            errors.append(f"Row {idx} ({ext_id}): invalid deal_amount '{raw_amount}': {e}")
            continue

        deal_name = _first_present(row, ("deal_name", "name", "opportunity", "account_name"))
        raw_comp = _first_present(row, ("raw_competitor_name", "competitor_name", "competitor", "primary_competitor"))
        outcome = _normalize_outcome(_first_present(row, ("outcome", "stage", "status")))
        currency = str(_first_present(row, ("currency",)) or "USD").strip().upper()
        segment = str(_first_present(row, ("customer_segment", "segment", "tier")) or "general").strip()
        loss_cat = _first_present(row, ("loss_reason_category", "loss_reason", "reason"))
        raw_notes = _first_present(row, ("loss_reason_detail", "notes", "description", "comments"))
        closed_raw = _first_present(row, ("closed_at", "close_date", "closed_date"))

        sanitized_notes = (
            pii_sanitizer.sanitize_text(str(raw_notes))["sanitized_text"]
            if raw_notes
            else None
        )
        closed_dt = _parse_datetime(closed_raw)

        valid.append({
            "crm_provider": crm_provider,
            "external_deal_id": str(ext_id).strip(),
            "deal_name": str(deal_name).strip() if deal_name else None,
            "raw_competitor_name": str(raw_comp).strip() if raw_comp else None,
            "canonical_company_name": None,
            "outcome": outcome,
            "deal_amount": amount,
            "currency": currency,
            "customer_segment": segment or "general",
            "loss_reason_category": str(loss_cat).strip() if loss_cat else None,
            "loss_reason_detail": sanitized_notes,
            "closed_at": closed_dt.isoformat() if closed_dt else None,
            "metadata": {"source_row_index": idx},
        })

    return valid, errors


def run_crm_import_job(
    tenant_id: str,
    rows: List[Dict[str, Any]],
    crm_provider: str = "csv",
    job_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Validate, resolve competitors, stage unknown competitors, batch-classify
    missing loss_reason_category on lost deals, and upsert into crm_competitive_deals.
    """
    tid = str(tenant_id).strip()
    if job_id:
        batch2_storage.update_ingestion_job(job_id=job_id, tenant_id=tid, status="processing")

    valid_deals, errors = parse_and_validate_crm_rows(rows, crm_provider=crm_provider)
    failed_rows = len(errors)

    cv_svc = CustomerVoiceService(tid)
    tracked_names, tracked_lookup, target_name = cv_svc._get_tracked_companies_lookup()
    emerging_svc = EmergingCompetitorService(tid)
    staged_candidates: List[Dict[str, Any]] = []

    # Resolve competitors & stage unknown competitors
    to_classify_indices: List[int] = []
    to_classify_payload: List[Dict[str, Any]] = []

    for idx, deal in enumerate(valid_deals):
        raw_comp = deal.get("raw_competitor_name")
        if raw_comp:
            comp_name, canonical_name, is_tracked = cv_svc.resolve_competitor_entity(raw_comp, tracked_lookup)
            deal["canonical_company_name"] = canonical_name
            if not is_tracked and (
                not target_name or normalize_company_name(raw_comp) != normalize_company_name(target_name)
            ):
                staged = emerging_svc.stage_unknown_competitor(
                    company_name=comp_name,
                    source_type="crm_deal",
                    quote_summary=deal.get("loss_reason_detail") or f"CRM deal {deal.get('deal_name') or deal['external_deal_id']} ({deal['outcome']})",
                    source_id=f"crm:{crm_provider}:{deal['external_deal_id']}",
                )
                if staged:
                    staged_candidates.append(staged)

        if deal["outcome"] == "lost" and deal.get("loss_reason_detail") and not deal.get("loss_reason_category"):
            to_classify_indices.append(idx)
            to_classify_payload.append({
                "text": deal["loss_reason_detail"],
                "default_company": raw_comp or "",
            })

    if to_classify_payload:
        classifier = get_voice_classifier()
        classified = classifier.classify_batch(to_classify_payload, tracked_companies=tracked_names)
        for idx, cls_res in zip(to_classify_indices, classified):
            valid_deals[idx]["loss_reason_category"] = cls_res.get("aspect") or "General"

    saved_deals = batch2_storage.upsert_crm_deals(valid_deals, tid) if valid_deals else []
    processed_rows = len(saved_deals)

    if failed_rows > 0 and processed_rows > 0:
        final_status = "partial_failed"
    elif failed_rows > 0 and processed_rows == 0 and len(rows) > 0:
        final_status = "failed"
    else:
        final_status = "completed"

    if job_id:
        batch2_storage.update_ingestion_job(
            job_id=job_id,
            tenant_id=tid,
            status=final_status,
            processed_rows=processed_rows,
            duplicate_rows=0,
            failed_rows=failed_rows,
            error_summary=errors[:20],
        )

    return {
        "status": final_status,
        "processed_rows": processed_rows,
        "failed_rows": failed_rows,
        "errors": errors[:20],
        "staged_candidates": staged_candidates,
        "deals": saved_deals,
    }


def _filter_deals(
    deals: List[Dict[str, Any]],
    segment: Optional[str] = None,
    days: Optional[int] = None,
) -> List[Dict[str, Any]]:
    filtered = deals
    if segment:
        seg = segment.strip().lower()
        filtered = [d for d in filtered if str(d.get("customer_segment") or "general").strip().lower() == seg]
    if days is not None and days > 0:
        cutoff = datetime.now(timezone.utc) - timedelta(days=int(days))
        kept: List[Dict[str, Any]] = []
        for d in filtered:
            dt = _parse_datetime(d.get("closed_at") or d.get("created_at"))
            if dt is None or dt >= cutoff:
                kept.append(d)
        filtered = kept
    return filtered


def _aggregate_competitor_bucket(comp_name: str, deals: List[Dict[str, Any]]) -> Dict[str, Any]:
    won_deals = [d for d in deals if d.get("outcome") == "won"]
    lost_deals = [d for d in deals if d.get("outcome") == "lost"]
    open_deals = [d for d in deals if d.get("outcome") == "open"]

    won_count = len(won_deals)
    lost_count = len(lost_deals)
    open_count = len(open_deals)
    decided = won_count + lost_count

    win_rate = round((won_count / decided) * 100.0, 1) if decided > 0 else None
    loss_rate = round((lost_count / decided) * 100.0, 1) if decided > 0 else None

    won_arr = round(sum(float(d.get("deal_amount") or 0.0) for d in won_deals), 2)
    lost_arr = round(sum(float(d.get("deal_amount") or 0.0) for d in lost_deals), 2)
    open_arr = round(sum(float(d.get("deal_amount") or 0.0) for d in open_deals), 2)

    # Top loss reasons
    reason_map: Dict[str, Dict[str, Any]] = {}
    for d in lost_deals:
        cat = str(d.get("loss_reason_category") or "Unspecified").strip()
        if cat not in reason_map:
            reason_map[cat] = {"category": cat, "count": 0, "lost_arr": 0.0}
        reason_map[cat]["count"] += 1
        reason_map[cat]["lost_arr"] = round(reason_map[cat]["lost_arr"] + float(d.get("deal_amount") or 0.0), 2)
    top_loss_reasons = sorted(
        reason_map.values(),
        key=lambda x: (x["count"], x["lost_arr"]),
        reverse=True,
    )

    # Segment breakdown
    seg_buckets: Dict[str, List[Dict[str, Any]]] = {}
    for d in deals:
        seg = str(d.get("customer_segment") or "general").strip()
        seg_buckets.setdefault(seg, []).append(d)

    segment_breakdown: Dict[str, Dict[str, Any]] = {}
    for seg, s_deals in seg_buckets.items():
        s_won = sum(1 for d in s_deals if d.get("outcome") == "won")
        s_lost = sum(1 for d in s_deals if d.get("outcome") == "lost")
        s_open = sum(1 for d in s_deals if d.get("outcome") == "open")
        s_decided = s_won + s_lost
        s_lost_arr = round(sum(float(d.get("deal_amount") or 0.0) for d in s_deals if d.get("outcome") == "lost"), 2)
        segment_breakdown[seg] = {
            "won": s_won,
            "lost": s_lost,
            "open": s_open,
            "win_rate": round((s_won / s_decided) * 100.0, 1) if s_decided > 0 else None,
            "lost_arr": s_lost_arr,
        }

    return {
        "competitor_name": comp_name,
        "total_deals": len(deals),
        "won_deals": won_count,
        "lost_deals": lost_count,
        "open_deals": open_count,
        "decided_deals": decided,
        "win_rate": win_rate,
        "loss_rate": loss_rate,
        "won_arr": won_arr,
        "lost_arr": lost_arr,
        "open_pipeline_at_risk": open_arr,
        "top_loss_reasons": top_loss_reasons,
        "segment_breakdown": segment_breakdown,
    }


def compute_win_loss_summary(
    tenant_id: str,
    segment: Optional[str] = None,
    days: Optional[int] = None,
) -> Dict[str, Any]:
    """Compute workspace-wide competitive win/loss rollup across all CRM deals."""
    tid = str(tenant_id).strip()
    all_deals = _filter_deals(batch2_storage.list_crm_deals(tid, limit=5000), segment=segment, days=days)

    comp_buckets: Dict[str, List[Dict[str, Any]]] = {}
    unattributed_count = 0

    for d in all_deals:
        comp = (d.get("canonical_company_name") or d.get("raw_competitor_name") or "").strip()
        if not comp:
            unattributed_count += 1
            continue
        comp_buckets.setdefault(comp, []).append(d)

    competitor_metrics = [
        _aggregate_competitor_bucket(comp_name, c_deals)
        for comp_name, c_deals in comp_buckets.items()
    ]
    competitor_metrics.sort(key=lambda c: (c["lost_arr"], c["lost_deals"]), reverse=True)

    won_total = sum(1 for d in all_deals if d.get("outcome") == "won")
    lost_total = sum(1 for d in all_deals if d.get("outcome") == "lost")
    decided_total = won_total + lost_total

    return {
        "tenant_id": tid,
        "filters": {"segment": segment, "days": days},
        "total_deals": len(all_deals),
        "decided_deals": decided_total,
        "overall_win_rate": round((won_total / decided_total) * 100.0, 1) if decided_total > 0 else None,
        "total_won_arr": round(sum(float(d.get("deal_amount") or 0.0) for d in all_deals if d.get("outcome") == "won"), 2),
        "total_lost_arr": round(sum(float(d.get("deal_amount") or 0.0) for d in all_deals if d.get("outcome") == "lost"), 2),
        "total_open_pipeline_at_risk": round(sum(float(d.get("deal_amount") or 0.0) for d in all_deals if d.get("outcome") == "open"), 2),
        "unattributed_deals_count": unattributed_count,
        "competitors": competitor_metrics,
    }


def compute_competitor_win_loss(
    tenant_id: str,
    competitor: str,
    segment: Optional[str] = None,
    days: Optional[int] = None,
) -> Dict[str, Any]:
    """Compute detailed win/loss metrics and recent lost deals for one competitor."""
    tid = str(tenant_id).strip()
    cname = str(competitor or "").strip()
    deals = _filter_deals(
        batch2_storage.list_crm_deals(tid, competitor_name=cname, limit=2000),
        segment=segment,
        days=days,
    )
    metrics = _aggregate_competitor_bucket(cname, deals)
    recent_lost = [
        {
            "external_deal_id": d.get("external_deal_id"),
            "deal_name": d.get("deal_name"),
            "deal_amount": d.get("deal_amount"),
            "customer_segment": d.get("customer_segment"),
            "loss_reason_category": d.get("loss_reason_category"),
            "loss_reason_detail": d.get("loss_reason_detail"),
            "closed_at": d.get("closed_at"),
        }
        for d in deals
        if d.get("outcome") == "lost"
    ][:20]
    metrics["recent_lost_deals"] = recent_lost
    return metrics

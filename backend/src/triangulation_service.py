"""
Cross-Source Triangulation Service for PrismIQ (Phase 6).

Correlates strictly tenant-scoped intelligence across:
1. Phase 1 External Signals (consolidated_events)
2. Phase 3 Internal Team Intel (pumble_field, in_app_field)
3. Phase 4 CRM Win/Loss Attribution (crm_competitive_deals)
4. Phase 5 Customer Reviews (g2, capterra, trustradius, reddit, customer_review)
"""

import logging
from typing import Any, Dict, List, Set

from . import batch2_storage, crm_intelligence_service, storage
from .emerging_competitor_service import normalize_company_name
from .voice_classifier import STANDARD_ASPECTS

logger = logging.getLogger(__name__)

FIELD_CHANNELS = {"pumble_field", "in_app_field", "interview", "support_ticket", "notes"}
REVIEW_CHANNELS = {"g2", "capterra", "trustradius", "reddit", "customer_review", "survey"}


def normalize_aspect_label(raw_aspect: str) -> str:
    """Map legacy or free-text aspect/category labels onto the 7 standard aspects."""
    low = (raw_aspect or "").strip().lower()
    if not low or low == "general":
        return "General"
    if any(k in low for k in ("pric", "bill", "cost", "tier", "monetiz", "discount")):
        return "Pricing & Packaging"
    if any(k in low for k in ("onboard", "setup", "ramp", "deploy", "time-to-value")):
        return "Onboarding & Time-to-Value"
    if any(k in low for k in ("integrat", "api", "webhook", "sso", "saml", "sdk", "developer")):
        return "Integrations & API"
    if any(k in low for k in ("stabil", "bug", "reliab", "perform", "secur", "soc2", "outage", "latency")):
        return "Reliability, Performance & Security"
    if any(k in low for k in ("support", "helpdesk", "sla", "account")):
        return "Support & Account Management"
    if any(k in low for k in ("ui", "ux", "ease", "navigat", "design", "usability")):
        return "UX & Ease of Use"
    if any(k in low for k in ("capab", "feature", "product", "analytic", "report", "launch", "model")):
        return "Product Capability & Features"
    for std in STANDARD_ASPECTS:
        if std.lower() == low:
            return std
    return "Product Capability & Features"


def build_competitor_triangulation(
    tenant_id: str,
    competitor_name: str,
) -> Dict[str, Any]:
    """
    Build a unified, tenant-scoped cross-source competitive intelligence view
    for `competitor_name`.
    """
    tid = str(tenant_id).strip()
    cname = str(competitor_name or "").strip()
    norm_target = normalize_company_name(cname)

    # 1. External Signals (Phase 1 consolidated_events)
    all_events = storage.load_events(tenant_id=tid) or []
    comp_events = [
        ev for ev in all_events
        if normalize_company_name(str(ev.get("company_name") or ev.get("company") or "")) == norm_target
    ]

    # 2. Feedback Records (Field Intel + Customer Reviews)
    all_feedback = batch2_storage.list_feedback_records(tid, company_name=cname, limit=500)
    field_records = [r for r in all_feedback if str(r.get("feedback_channel") or "").lower() in FIELD_CHANNELS]
    review_records = [r for r in all_feedback if str(r.get("feedback_channel") or "").lower() in REVIEW_CHANNELS]
    themes = batch2_storage.list_feedback_themes(tid, company_name=cname)

    # 3. CRM Win/Loss Metrics (Phase 4)
    crm_metrics = crm_intelligence_service.compute_competitor_win_loss(tid, cname)
    crm_deals = batch2_storage.list_crm_deals(tid, competitor_name=cname, limit=500)
    lost_deals = [d for d in crm_deals if d.get("outcome") == "lost"]

    # Bucket evidence by standardized aspect
    aspect_buckets: Dict[str, Dict[str, Any]] = {}

    def _bucket(asp: str) -> Dict[str, Any]:
        if asp not in aspect_buckets:
            aspect_buckets[asp] = {
                "aspect": asp,
                "sources_present": set(),
                "external_count": 0,
                "field_count": 0,
                "review_count": 0,
                "crm_lost_count": 0,
                "crm_lost_arr": 0.0,
                "sample_quotes": [],
            }
        return aspect_buckets[asp]

    for ev in comp_events:
        asp = normalize_aspect_label(f"{ev.get('category', '')} {ev.get('title', '')}")
        b = _bucket(asp)
        b["sources_present"].add("external_signal")
        b["external_count"] += 1
        title = str(ev.get("title") or ev.get("what_changed") or "").strip()
        if title and len(b["sample_quotes"]) < 4:
            b["sample_quotes"].append({"source": "external_signal", "text": title[:180]})

    for rec in field_records:
        asp = normalize_aspect_label(rec.get("aspect") or rec.get("category") or "")
        b = _bucket(asp)
        b["sources_present"].add("field_intel")
        b["field_count"] += 1
        q = str(rec.get("raw_quote") or "").strip()
        if q and len(b["sample_quotes"]) < 4:
            b["sample_quotes"].append({"source": rec.get("feedback_channel", "field_intel"), "text": q[:180]})

    for rec in review_records:
        asp = normalize_aspect_label(rec.get("aspect") or rec.get("category") or "")
        b = _bucket(asp)
        b["sources_present"].add("customer_reviews")
        b["review_count"] += 1
        q = str(rec.get("raw_quote") or "").strip()
        if q and len(b["sample_quotes"]) < 4:
            b["sample_quotes"].append({"source": rec.get("feedback_channel", "customer_review"), "text": q[:180]})

    for deal in lost_deals:
        asp = normalize_aspect_label(deal.get("loss_reason_category") or deal.get("loss_reason_detail") or "")
        b = _bucket(asp)
        b["sources_present"].add("crm_deal")
        b["crm_lost_count"] += 1
        b["crm_lost_arr"] = round(b["crm_lost_arr"] + float(deal.get("deal_amount") or 0.0), 2)
        detail = str(deal.get("loss_reason_detail") or "").strip()
        if detail and len(b["sample_quotes"]) < 4:
            b["sample_quotes"].append({"source": "crm_deal", "text": detail[:180]})

    triangulated_signals: List[Dict[str, Any]] = []
    for asp, b in aspect_buckets.items():
        srcs: Set[str] = b["sources_present"]
        src_list = sorted(srcs)
        if len(srcs) >= 3 or ("crm_deal" in srcs and b["crm_lost_arr"] > 0 and len(srcs) >= 2):
            conviction = "High"
        elif len(srcs) == 2:
            conviction = "Medium"
        else:
            conviction = "Low"

        parts = []
        if b["external_count"]:
            parts.append(f"{b['external_count']} external signal(s)")
        if b["field_count"]:
            parts.append(f"{b['field_count']} field intel note(s)")
        if b["review_count"]:
            parts.append(f"{b['review_count']} customer review(s)")
        if b["crm_lost_count"]:
            parts.append(f"{b['crm_lost_count']} lost CRM deal(s) (${b['crm_lost_arr']:,.0f})")

        triangulated_signals.append({
            "aspect": asp,
            "conviction": conviction,
            "sources_present": src_list,
            "source_family_count": len(src_list),
            "external_count": b["external_count"],
            "field_count": b["field_count"],
            "review_count": b["review_count"],
            "crm_lost_count": b["crm_lost_count"],
            "crm_lost_arr": b["crm_lost_arr"],
            "sample_quotes": b["sample_quotes"],
            "summary": f"{cname} — {asp}: corroborated by {', '.join(parts)}.",
        })

    conviction_rank = {"High": 3, "Medium": 2, "Low": 1}
    triangulated_signals.sort(
        key=lambda x: (conviction_rank.get(x["conviction"], 0), x["crm_lost_arr"], x["source_family_count"]),
        reverse=True,
    )

    revenue_at_risk = round(
        float(crm_metrics.get("lost_arr") or 0.0) + float(crm_metrics.get("open_pipeline_at_risk") or 0.0),
        2,
    )

    return {
        "tenant_id": tid,
        "competitor_name": cname,
        "revenue_at_risk": revenue_at_risk,
        "crm_metrics": crm_metrics,
        "source_counts": {
            "external_signals": len(comp_events),
            "field_intel": len(field_records),
            "customer_reviews": len(review_records),
            "feedback_themes": len(themes),
            "crm_deals": crm_metrics.get("total_deals", 0),
        },
        "high_conviction_count": sum(1 for t in triangulated_signals if t["conviction"] == "High"),
        "triangulated_signals": triangulated_signals,
    }

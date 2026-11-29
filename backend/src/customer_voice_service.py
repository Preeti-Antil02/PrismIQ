"""
Customer Voice Intelligence Service for PrismIQ Batch 2.
Ingests, classifies, and clusters customer reviews, support tickets,
interviews, and discussion forum feedback across 8 canonical categories.
Generates evidence-backed sentiment, recurring themes, and competitive gap analyses.
"""

import logging
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple

from . import batch2_storage
from . import battlecard_storage
from . import pii_sanitizer
from . import storage
from .battlecard_drift import DriftDetector
from .emerging_competitor_service import EmergingCompetitorService, normalize_company_name
from .voice_classifier import (
    CANONICAL_CATEGORIES,
    ClassificationProvider,
    RegexFallbackProvider,
    get_voice_classifier,
)

logger = logging.getLogger(__name__)

# Canonical 8 Customer Voice Categories
CUSTOMER_VOICE_CATEGORIES = [
    "love",
    "dislike",
    "feature_request",
    "product_complaint",
    "pricing_complaint",
    "onboarding_issue",
    "reason_for_switching",
    "reason_for_choosing_competitor",
]

# Aspect Heuristics
ASPECT_PATTERNS = {
    "Customer Support": [r"support", r"ticket", r"agent", r"helpdesk", r"sla", r"respons", r"unhelp", r"service"],
    "Pricing & Billing": [r"pric", r"cost", r"expens", r"bill", r"tier", r"fee", r"subscri", r"contract", r"renew", r"charge", r"rate"],
    "Onboarding & Setup": [r"onboard", r"setup", r"deploy", r"install", r"configur", r"learn", r"document", r"integrat", r"ramp"],
    "Integrations & API": [r"api", r"webhook", r"sso", r"saml", r"oauth", r"slack", r"salesforce", r"hubspot", r"connector"],
    "User Interface & UX": [r"ui", r"ux", r"design", r"navigat", r"confus", r"clunky", r"modern", r"intuitiv", r"dashboard"],
    "Analytics & Reporting": [r"report", r"analytic", r"metric", r"export", r"chart", r"visual", r"audit", r"log"],
    "Product Stability & Bugs": [r"bug", r"crash", r"slow", r"down", r"outage", r"latency", r"drop", r"fail", r"error", r"stuck", r"glitch"],
}


class CustomerVoiceService:
    """
    Orchestrates ingestion, classification, thematic aggregation, and competitive comparison.
    """

    def __init__(
        self,
        tenant_id: str = "00000000-0000-0000-0000-000000000000",
        classifier: Optional[ClassificationProvider] = None,
    ):
        self.tenant_id = str(tenant_id).strip()
        self.classifier = classifier or get_voice_classifier()

    def _get_tracked_companies_lookup(self) -> Tuple[List[str], Dict[str, str], Optional[str]]:
        """Return (tracked_names, {normalized_name: canonical_name}, target_company)."""
        try:
            rows = storage.get_tenant_tracked_companies(self.tenant_id) or []
        except Exception:
            rows = []
        names: List[str] = []
        lookup: Dict[str, str] = {}
        target_name: Optional[str] = None
        for r in rows:
            cname = str(r.get("company_name") or "").strip()
            if not cname:
                continue
            norm = normalize_company_name(cname)
            if norm:
                lookup[norm] = cname
            if r.get("is_target"):
                target_name = cname
            else:
                names.append(cname)
        return names, lookup, target_name

    def resolve_competitor_entity(
        self,
        raw_name: str,
        tracked_lookup: Optional[Dict[str, str]] = None,
    ) -> Tuple[str, Optional[str], bool]:
        """
        Resolve raw competitor name against tenant's tracked companies.
        Returns (company_name, canonical_company_name_or_none, is_tracked).
        """
        clean = str(raw_name or "").strip()
        if not clean:
            return "Unknown", None, False
        if tracked_lookup is None:
            _, tracked_lookup, _ = self._get_tracked_companies_lookup()
        norm = normalize_company_name(clean)
        if norm and norm in tracked_lookup:
            canonical = tracked_lookup[norm]
            return canonical, canonical, True
        return clean, None, False

    @classmethod
    def classify_statement(cls, text: str) -> Tuple[str, str, str]:
        """
        Deterministic fallback classification into (category, sentiment, aspect)
        preserving canonical Customer Voice aspect labels.
        """
        category, sentiment, _ = RegexFallbackProvider.classify_statement_tuple(text)
        lower = (text or "").strip().lower()
        detected_aspect = "General"
        for aspect, patterns in ASPECT_PATTERNS.items():
            if any(re.search(pat, lower) for pat in patterns):
                detected_aspect = aspect
                break
        return category, sentiment, detected_aspect

    def ingest_single_statement(
        self,
        raw_text: str,
        default_company: Optional[str] = None,
        feedback_channel: str = "field_intel",
        customer_segment: str = "general",
        publication_date: Optional[str] = None,
        document_id: Optional[str] = None,
        external_id: Optional[str] = None,
        explicit_category: Optional[str] = None,
        explicit_sentiment: Optional[str] = None,
        explicit_aspect: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Synchronously sanitize, classify, resolve competitors, stage unknown competitors,
        persist feedback record(s), and refresh themes for a single field/customer statement.
        """
        sanitized = pii_sanitizer.sanitize_text(str(raw_text or "").strip())["sanitized_text"]
        if len(sanitized) < 5:
            return {"records": [], "staged_candidates": [], "classification": None}

        tracked_names, tracked_lookup, target_name = self._get_tracked_companies_lookup()

        exp_cat = str(explicit_category or "").strip().lower()
        if exp_cat in CANONICAL_CATEGORIES:
            cls_result = {
                "competitors_mentioned": [default_company.strip()] if default_company and default_company.strip() else [],
                "category": exp_cat,
                "aspect": str(explicit_aspect or "General").strip() or "General",
                "sentiment": explicit_sentiment if explicit_sentiment in ("positive", "negative", "neutral") else "neutral",
                "objection_summary": sanitized[:200],
                "confidence": "High",
                "classification_source": "manual",
            }
        else:
            cls_result = self.classifier.classify_one(
                text=sanitized,
                default_company=default_company,
                tracked_companies=tracked_names,
            )

        competitors = cls_result.get("competitors_mentioned") or []
        if not competitors:
            competitors = [default_company.strip()] if default_company and default_company.strip() else ["Unknown"]

        emerging_svc = EmergingCompetitorService(self.tenant_id)
        records_to_save: List[Dict[str, Any]] = []
        staged_candidates: List[Dict[str, Any]] = []

        for idx, raw_comp in enumerate(competitors):
            comp_name, canonical_name, is_tracked = self.resolve_competitor_entity(raw_comp, tracked_lookup)
            rec_ext_id = f"{external_id}:{idx}" if (external_id and len(competitors) > 1) else external_id
            rec_id = str(uuid.uuid4())

            records_to_save.append({
                "id": rec_id,
                "document_id": document_id,
                "company_name": comp_name,
                "raw_competitor_name": raw_comp,
                "canonical_company_name": canonical_name,
                "feedback_channel": feedback_channel,
                "category": cls_result["category"],
                "sentiment": cls_result["sentiment"],
                "raw_quote": sanitized,
                "aspect": cls_result["aspect"],
                "customer_segment": customer_segment or "general",
                "publication_date": publication_date,
                "external_id": rec_ext_id,
                "objection_summary": cls_result.get("objection_summary"),
                "confidence": cls_result.get("confidence", "Medium"),
                "classification_source": cls_result.get("classification_source", "regex"),
            })

            if not is_tracked and (not target_name or normalize_company_name(raw_comp) != normalize_company_name(target_name)):
                staged = emerging_svc.stage_unknown_competitor(
                    company_name=raw_comp,
                    source_type=feedback_channel,
                    quote_summary=sanitized,
                    source_id=rec_id,
                )
                if staged:
                    staged_candidates.append(staged)

        saved = batch2_storage.save_feedback_records(records_to_save, self.tenant_id)
        for comp in {r["company_name"] for r in saved}:
            self.aggregate_themes_for_company(comp)

        return {
            "records": saved,
            "staged_candidates": staged_candidates,
            "classification": cls_result,
        }

    def run_feedback_batch_job(
        self,
        rows: List[Dict[str, Any]],
        default_company: str = "",
        document_id: Optional[str] = None,
        feedback_channel: str = "customer_review",
        job_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Process bulk feedback rows in batches using the configured ClassificationProvider,
        tracking progress in ingestion_jobs and recomputing themes once per company.
        """
        if job_id:
            batch2_storage.update_ingestion_job(job_id=job_id, tenant_id=self.tenant_id, status="processing")

        tracked_names, tracked_lookup, target_name = self._get_tracked_companies_lookup()
        emerging_svc = EmergingCompetitorService(self.tenant_id)

        prepared_rows: List[Dict[str, Any]] = []
        to_classify_indices: List[int] = []
        to_classify_payload: List[Dict[str, Any]] = []
        failed_rows = 0
        errors: List[str] = []

        for idx, row in enumerate(rows):
            raw_text = (
                row.get("review")
                or row.get("feedback")
                or row.get("quote")
                or row.get("comment")
                or row.get("text")
                or row.get("description")
                or row.get("summary")
                or ""
            ).strip()

            if not raw_text or len(raw_text) < 5:
                failed_rows += 1
                errors.append(f"Row {idx}: empty or too short")
                continue

            sanitized = pii_sanitizer.sanitize_text(raw_text)["sanitized_text"]
            comp = (
                row.get("company_name")
                or row.get("company")
                or row.get("competitor")
                or default_company
            ).strip()
            exp_cat = str(row.get("category") or "").strip().lower()
            exp_sent = str(row.get("sentiment") or "").strip().lower()
            exp_aspect = str(row.get("aspect") or "").strip()

            entry = {
                "row": row,
                "text": sanitized,
                "default_comp": comp,
                "explicit_category": exp_cat if exp_cat in CANONICAL_CATEGORIES else None,
                "explicit_sentiment": exp_sent if exp_sent in ("positive", "negative", "neutral") else "neutral",
                "explicit_aspect": exp_aspect or "General",
            }
            p_idx = len(prepared_rows)
            prepared_rows.append(entry)

            if not entry["explicit_category"]:
                to_classify_indices.append(p_idx)
                to_classify_payload.append({"text": sanitized, "default_company": comp})

        if to_classify_payload:
            classified_list = self.classifier.classify_batch(to_classify_payload, tracked_companies=tracked_names)
            for p_idx, cls_res in zip(to_classify_indices, classified_list):
                prepared_rows[p_idx]["classified"] = cls_res

        records_to_save: List[Dict[str, Any]] = []
        staged_candidates: List[Dict[str, Any]] = []

        for entry in prepared_rows:
            row = entry["row"]
            sanitized = entry["text"]
            date_str = (
                row.get("publication_date")
                or row.get("date")
                or row.get("created_at")
                or row.get("timestamp")
                or ""
            ).strip()
            channel = (
                row.get("feedback_channel")
                or row.get("channel")
                or row.get("source")
                or feedback_channel
            ).strip()
            segment = (
                row.get("customer_segment")
                or row.get("segment")
                or row.get("plan")
                or "general"
            ).strip()
            ext_id = str(row.get("external_id") or "").strip() or None

            if entry["explicit_category"]:
                cls_res = {
                    "competitors_mentioned": [entry["default_comp"]] if entry["default_comp"] else [],
                    "category": entry["explicit_category"],
                    "aspect": entry["explicit_aspect"],
                    "sentiment": entry["explicit_sentiment"],
                    "objection_summary": sanitized[:200],
                    "confidence": "High",
                    "classification_source": "manual",
                }
            else:
                cls_res = entry.get("classified") or {}

            comps = cls_res.get("competitors_mentioned") or (
                [entry["default_comp"]] if entry["default_comp"] else ["Unknown"]
            )
            for c_idx, raw_comp in enumerate(comps):
                comp_name, canonical_name, is_tracked = self.resolve_competitor_entity(raw_comp, tracked_lookup)
                rec_id = str(uuid.uuid4())
                rec_ext_id = f"{ext_id}:{c_idx}" if (ext_id and len(comps) > 1) else ext_id
                records_to_save.append({
                    "id": rec_id,
                    "document_id": document_id,
                    "company_name": comp_name,
                    "raw_competitor_name": raw_comp,
                    "canonical_company_name": canonical_name,
                    "feedback_channel": channel,
                    "category": cls_res.get("category", "dislike"),
                    "sentiment": cls_res.get("sentiment", "negative"),
                    "raw_quote": sanitized,
                    "aspect": cls_res.get("aspect", "General"),
                    "customer_segment": segment,
                    "publication_date": date_str,
                    "external_id": rec_ext_id,
                    "objection_summary": cls_res.get("objection_summary"),
                    "confidence": cls_res.get("confidence", "Medium"),
                    "classification_source": cls_res.get("classification_source", "regex"),
                })

                if not is_tracked and (not target_name or normalize_company_name(raw_comp) != normalize_company_name(target_name)):
                    staged = emerging_svc.stage_unknown_competitor(
                        company_name=raw_comp,
                        source_type=channel,
                        quote_summary=sanitized,
                        source_id=rec_id,
                    )
                    if staged:
                        staged_candidates.append(staged)

        saved = batch2_storage.save_feedback_records(records_to_save, self.tenant_id) if records_to_save else []
        duplicate_rows = max(0, len(records_to_save) - len(saved))

        for comp in {r["company_name"] for r in saved}:
            self.aggregate_themes_for_company(comp)

        final_status = "partial_failed" if (failed_rows > 0 and saved) else ("failed" if (failed_rows > 0 and not saved and len(rows) > 0) else "completed")
        if job_id:
            batch2_storage.update_ingestion_job(
                job_id=job_id,
                tenant_id=self.tenant_id,
                status=final_status,
                processed_rows=len(saved),
                duplicate_rows=duplicate_rows,
                failed_rows=failed_rows,
                error_summary=errors[:20],
            )

        return {
            "saved_records": saved,
            "processed_rows": len(saved),
            "duplicate_rows": duplicate_rows,
            "failed_rows": failed_rows,
            "staged_candidates": staged_candidates,
            "status": final_status,
        }

    def ingest_feedback_rows(
        self,
        rows: List[Dict[str, Any]],
        default_company: str,
        document_id: Optional[str] = None,
        feedback_channel: str = "customer_review",
    ) -> List[Dict[str, Any]]:
        """
        Process structured tabular feedback rows (from CSV, G2 exports, survey dumps).
        """
        result = self.run_feedback_batch_job(
            rows=rows,
            default_company=default_company,
            document_id=document_id,
            feedback_channel=feedback_channel,
        )
        return result["saved_records"]

    def ingest_unstructured_text(
        self,
        raw_text: str,
        company_name: str,
        document_id: Optional[str] = None,
        feedback_channel: str = "interview",
    ) -> List[Dict[str, Any]]:
        """
        Segment plain text interviews, discussions, or notes into atomic statements.
        """
        lines = [line.strip() for line in raw_text.splitlines() if line.strip()]
        rows = [{"feedback": l, "company_name": company_name} for l in lines if len(l) >= 15]
        return self.ingest_feedback_rows(rows, default_company=company_name, document_id=document_id, feedback_channel=feedback_channel)

    def aggregate_themes_for_company(self, company_name: str) -> List[Dict[str, Any]]:
        """
        Aggregate customer statements into recurring themes with empirical sample sizes.
        """
        cname = company_name.strip()
        records = batch2_storage.list_feedback_records(
            tenant_id=self.tenant_id,
            company_name=cname,
            limit=500,
        )

        if not records:
            return []

        # Group by (category, aspect)
        clusters: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        for r in records:
            cat = r.get("category", "dislike")
            asp = r.get("aspect", "General")
            key = (cat, asp)
            if key not in clusters:
                clusters[key] = []
            clusters[key].append(r)

        themes_to_save: List[Dict[str, Any]] = []
        for (cat, asp), rec_list in clusters.items():
            count = len(rec_list)
            pos_count = sum(1 for r in rec_list if r.get("sentiment") == "positive")
            neg_count = sum(1 for r in rec_list if r.get("sentiment") == "negative")
            neu_count = count - pos_count - neg_count

            rep_quotes = [
                {"id": r["id"], "quote": r["raw_quote"], "date": r.get("publication_date")}
                for r in rec_list[:3]
            ]

            title = f"{asp} {cat.replace('_', ' ').title()}"
            confidence = "High" if count >= 5 else ("Medium" if count >= 2 else "Low")

            themes_to_save.append({
                "company_name": cname,
                "theme_title": title,
                "aspect": asp,
                "category": cat,
                "occurrence_count": count,
                "sample_size": count,
                "sentiment_breakdown": {
                    "positive": pos_count,
                    "negative": neg_count,
                    "neutral": neu_count,
                },
                "representative_quotes": rep_quotes,
                "is_competitive_opportunity": False,
                "confidence": confidence,
            })

        return batch2_storage.save_feedback_themes(themes_to_save, self.tenant_id)

    def generate_competitive_opportunities(
        self,
        target_company: str,
        competitor_name: str,
    ) -> Dict[str, Any]:
        """
        Compare competitor negative feedback against target company feedback / claims.
        Identifies high-leverage attack opportunities where the competitor is weak
        and we have demonstrated strengths.
        """
        tcomp = target_company.strip()
        rcomp = competitor_name.strip()

        # Get themes for both
        competitor_themes = batch2_storage.list_feedback_themes(self.tenant_id, company_name=rcomp)
        target_themes = batch2_storage.list_feedback_themes(self.tenant_id, company_name=tcomp)

        # Get existing battlecard claims for target company to ground opportunities
        target_claims = battlecard_storage.list_claims(self.tenant_id, company_name=rcomp, status="active")
        our_win_claims = [c for c in target_claims if c.get("claim_type") in ("where_we_win", "strengths_weaknesses")]

        opportunities: List[Dict[str, Any]] = []

        # Find competitor negative themes (complaints, dislikes, switching reasons)
        negative_categories = {
            "dislike", "product_complaint", "pricing_complaint", "onboarding_issue", "reason_for_switching"
        }

        for comp_t in competitor_themes:
            if comp_t.get("category") in negative_categories and comp_t.get("occurrence_count", 0) >= 1:
                aspect = comp_t.get("aspect") or comp_t.get("theme_title", "").replace("Dislike", "").replace("Product Complaint", "").replace("Pricing Complaint", "").strip() or "General"
                
                # Check if target company has positive customer feedback or a verified battlecard claim
                target_counter_evidence = []
                for tt in target_themes:
                    if aspect.lower() in tt.get("theme_title", "").lower() and tt.get("category") == "love":
                        target_counter_evidence.append({
                            "type": "Customer Voice",
                            "theme": tt.get("theme_title"),
                            "sample_size": tt.get("sample_size"),
                        })

                for claim in our_win_claims:
                    if aspect.lower() in (claim.get("statement", "") + claim.get("subject", "")).lower():
                        target_counter_evidence.append({
                            "type": "Battlecard Claim",
                            "claim_id": claim.get("id"),
                            "statement": claim.get("statement"),
                        })

                # Mark as an opportunity
                comp_t["is_competitive_opportunity"] = True
                rep_q = comp_t.get("representative_quotes", [])
                rep_str = ""
                if rep_q:
                    first_q = rep_q[0]
                    if isinstance(first_q, dict):
                        rep_str = first_q.get("quote") or first_q.get("text") or str(first_q)
                    else:
                        rep_str = str(first_q)

                opportunities.append({
                    "aspect": aspect,
                    "competitor": rcomp,
                    "competitor_vulnerability": comp_t.get("theme_title"),
                    "complaint_count": comp_t.get("occurrence_count"),
                    "sample_size": comp_t.get("sample_size"),
                    "representative_complaint": rep_str,
                    "our_counter_strengths": target_counter_evidence,
                    "recommended_action": f"Train sales reps to highlight {aspect} differentiators when competing against {rcomp}."
                })

        return {
            "target_company": tcomp,
            "competitor_name": rcomp,
            "total_competitor_complaints_analyzed": sum(t.get("occurrence_count", 0) for t in competitor_themes if t.get("category") in negative_categories),
            "opportunities_found": len(opportunities),
            "opportunities": opportunities,
        }


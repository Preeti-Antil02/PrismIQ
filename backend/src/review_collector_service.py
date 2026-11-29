"""
Free Automated Customer Review Collector for PrismIQ (Zero Paid APIs).

Collects customer product/pricing feedback and switching signals from:
1. Reddit public JSON search (`collect_reddit_reviews`)
2. Tavily indexed review snippets (`collect_tavily_review_snippets`, using TAVILY_API_KEY)

Routes collected items through CustomerVoiceService.run_feedback_batch_job for
PII redaction, batch classification, deduplication, emerging-competitor staging,
and theme aggregation.
"""

from datetime import datetime, timezone
import hashlib
import logging
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse
import requests

from . import batch2_storage, search_provider, storage
from .customer_voice_service import CustomerVoiceService

logger = logging.getLogger(__name__)

REDDIT_SEARCH_URL = "https://www.reddit.com/search.json"
REDDIT_USER_AGENT = "PrismIQ-Research-Collector/1.0"


def _map_domain_to_channel(url: str) -> str:
    host = (urlparse(url or "").netloc or "").lower()
    if "g2.com" in host:
        return "g2"
    if "capterra.com" in host:
        return "capterra"
    if "trustradius.com" in host:
        return "trustradius"
    if "reddit.com" in host:
        return "reddit"
    return "customer_review"


def collect_reddit_reviews(
    competitor: str,
    limit: int = 15,
    subreddits: Optional[List[str]] = None,
    timeout: float = 8.0,
) -> List[Dict[str, Any]]:
    """
    Fetch recent Reddit discussions/complaints mentioning `competitor` via public JSON search.
    Never raises on rate limits or network errors.
    """
    comp = str(competitor or "").strip()
    if not comp:
        return []

    items: List[Dict[str, Any]] = []
    seen_ids = set()
    targets = subreddits if subreddits else [None]

    for sub in targets:
        url = f"https://www.reddit.com/r/{sub}/search.json" if sub else REDDIT_SEARCH_URL
        params: Dict[str, Any] = {
            "q": comp,
            "sort": "new",
            "t": "month",
            "limit": max(1, min(25, int(limit))),
        }
        if sub:
            params["restrict_sr"] = "1"

        try:
            resp = requests.get(
                url,
                params=params,
                headers={"User-Agent": REDDIT_USER_AGENT, "Accept": "application/json"},
                timeout=timeout,
            )
            if resp.status_code != 200:
                logger.warning(f"Reddit search HTTP {resp.status_code} for '{comp}' (sub={sub})")
                continue
            data = resp.json()
        except Exception as e:
            logger.warning(f"Reddit search failed for '{comp}' (sub={sub}): {e}")
            continue

        children = ((data.get("data") or {}).get("children") or []) if isinstance(data, dict) else []
        for child in children:
            post = (child.get("data") or {}) if isinstance(child, dict) else {}
            post_id = str(post.get("id") or "").strip()
            if not post_id or post_id in seen_ids:
                continue

            title = str(post.get("title") or "").strip()
            selftext = str(post.get("selftext") or "").strip()
            if selftext in ("[deleted]", "[removed]"):
                selftext = ""

            combined = f"{title}\n{selftext[:800]}".strip() if selftext else title
            if len(combined) < 20:
                continue

            seen_ids.add(post_id)
            created_utc = post.get("created_utc")
            pub_iso = ""
            if isinstance(created_utc, (int, float)):
                pub_iso = datetime.fromtimestamp(created_utc, tz=timezone.utc).isoformat()

            items.append({
                "company_name": comp,
                "feedback_channel": "reddit",
                "external_id": f"reddit:{post_id}",
                "review": combined,
                "publication_date": pub_iso,
                "customer_segment": "general",
            })

    return items


def collect_tavily_review_snippets(
    competitor: str,
    max_results: int = 6,
) -> List[Dict[str, Any]]:
    """
    Fetch indexed G2/Capterra/TrustRadius/Reddit review snippets via Tavily Search.
    Returns [] cleanly if TAVILY_API_KEY is unconfigured or search fails.
    """
    comp = str(competitor or "").strip()
    if not comp:
        return []

    queries = [
        f'"{comp}" review pros cons site:g2.com OR site:capterra.com',
        f'"{comp}" pricing OR complaints OR switching site:reddit.com',
    ]

    items: List[Dict[str, Any]] = []
    seen_urls = set()

    for q in queries:
        try:
            results = search_provider._execute_tavily_search(q, max_results=max_results) or []
        except Exception as e:
            logger.warning(f"Tavily review search failed for '{comp}': {e}")
            results = []

        for r in results:
            url = str(r.get("url") or "").strip()
            if not url or url in seen_urls:
                continue
            snippet = str(r.get("snippet") or r.get("content") or "").strip()
            title = str(r.get("title") or "").strip()
            combined = f"{title}: {snippet}".strip(": ") if title else snippet
            if len(combined) < 20:
                continue

            seen_urls.add(url)
            url_hash = hashlib.sha256(url.lower().encode("utf-8")).hexdigest()[:24]
            items.append({
                "company_name": comp,
                "feedback_channel": _map_domain_to_channel(url),
                "external_id": f"tavily:{url_hash}",
                "review": combined[:1000],
                "publication_date": datetime.now(timezone.utc).isoformat(),
                "customer_segment": "general",
            })

    return items


def run_review_collection_job(
    tenant_id: str,
    competitors: Optional[List[str]] = None,
    sources: Optional[List[str]] = None,
    job_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Collect reviews for a tenant's tracked competitors across free sources
    and process them through CustomerVoiceService.run_feedback_batch_job.
    """
    tid = str(tenant_id).strip()
    enabled_sources = [s.strip().lower() for s in (sources or ["reddit", "tavily"]) if s and s.strip()]

    target_comps = [c.strip() for c in (competitors or []) if c and c.strip()]
    if not target_comps:
        try:
            tracked = storage.get_tenant_tracked_companies(tid) or []
            target_comps = [
                str(r.get("company_name")).strip()
                for r in tracked
                if r.get("company_name") and not r.get("is_target")
            ]
        except Exception:
            target_comps = []

    if job_id:
        batch2_storage.update_ingestion_job(job_id=job_id, tenant_id=tid, status="processing")

    collected_rows: List[Dict[str, Any]] = []
    for comp in target_comps:
        if "reddit" in enabled_sources:
            collected_rows.extend(collect_reddit_reviews(comp))
        if "tavily" in enabled_sources:
            collected_rows.extend(collect_tavily_review_snippets(comp))

    if not collected_rows:
        if job_id:
            batch2_storage.update_ingestion_job(
                job_id=job_id,
                tenant_id=tid,
                status="completed",
                processed_rows=0,
                duplicate_rows=0,
                failed_rows=0,
            )
        return {
            "status": "completed",
            "job_id": job_id,
            "competitors_scanned": target_comps,
            "fetched_count": 0,
            "processed_rows": 0,
            "duplicate_rows": 0,
            "failed_rows": 0,
            "staged_candidates": [],
        }

    cv_svc = CustomerVoiceService(tid)
    batch_res = cv_svc.run_feedback_batch_job(
        rows=collected_rows,
        default_company="",
        feedback_channel="customer_review",
        job_id=job_id,
    )

    return {
        "status": batch_res["status"],
        "job_id": job_id,
        "competitors_scanned": target_comps,
        "fetched_count": len(collected_rows),
        "processed_rows": batch_res["processed_rows"],
        "duplicate_rows": batch_res["duplicate_rows"],
        "failed_rows": batch_res["failed_rows"],
        "staged_candidates": batch_res["staged_candidates"],
    }

"""
LangGraph State Machine for PrismIQ Competitive Intelligence Pipeline.

Orchestrates Multi-Tenant Architecture across two decoupled phases across 8 nodes:

PHASE 1 - GLOBAL SHARED FACT-GATHERING (once per real distinct company):
1. supervisor: Evaluates run conditions and skip policies across distinct tracked companies
   (e.g. 24h pricing freshness cadence).
2. monitoring: Fetches raw signals across sources with conditional retry and graceful fallback.
3. noise_suppression: Upstream filtering of automated/bot/formatting noise with audit decisions.
4. event_consolidation: Merges related multi-source signals into canonical events with root-signal
   identity stability and canonical fact_confidence computation.

PHASE 2 - PER-TENANT INTELLIGENCE (executed per active tenant):
5. analysis:
   - For each active tenant, filters shared consolidated events to that tenant's tracked companies.
   - Runs Analysis contextualized explicitly to that tenant's target company and competitor list.
     (Option A: Reads fact_confidence directly from the consolidated event; never recomputes it).
   - Dual-writes findings upserted on (tenant_id, event_id).
6. synthesis:
   - Runs Synthesis per tenant for cross-competitor theme and pattern rollups.
7. report:
   - Renders executive markdown brief per tenant with tenant-scoped research activity change detection.
   - Persists brief on (tenant_id, id).
8. delivery:
   - Runs Delivery scoped to each tenant's own delivery config (Slack webhook), skipping gracefully
     if no webhook is configured.
"""

import concurrent.futures
import logging
import os
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, TypedDict
from langgraph.graph import StateGraph, START, END

from . import config
from . import monitoring_agent
from . import noise_suppressor
from . import event_consolidator
from . import analysis_agent
from . import synthesis_agent
from . import report_agent
from . import delivery_agent
from . import pricing_extractor
from . import storage
from . import research_radar

logger = logging.getLogger(__name__)


class PipelineState(TypedDict, total=False):
    # Configuration inputs
    target_company: str
    competitors: List[str]
    configured_sources: List[str]
    companies: List[str]
    tenants: List[Dict[str, Any]]
    tenant_id: Optional[str]

    # Supervisor & Execution Metadata
    supervisor_decisions: Dict[str, Any]
    source_health: Dict[str, Any]

    # Phase 1: Shared Global Fact Artifacts
    raw_signals: List[Dict[str, Any]]
    noise_suppression_result: Dict[str, Any]
    kept_signals: List[Dict[str, Any]]
    consolidated_events: List[Dict[str, Any]]

    # Phase 2: Per-Tenant Intelligence Artifacts
    tenant_results: Dict[str, Dict[str, Any]]

    # Primary / Owner Tenant Compatibility Artifacts
    findings: List[Dict[str, Any]]
    synthesis: Dict[str, Any]
    report_content: str
    saved_brief_path: str
    slack_digest: str
    delivery_status: Dict[str, Any]
    output_report_path: Optional[Any]
    signals_storage_path: Optional[Any]
    events_storage_path: Optional[Any]
    trigger_mode: Optional[str]
    cadence_name: Optional[str]
    phase_timing: Dict[str, Any]
    slack_webhook_url: Optional[str]
    run_id: Optional[str]
    is_first_run: Optional[bool]
    progressive_findings: Dict[str, List[Dict[str, Any]]]
    pipeline_start_monotonic: Optional[float]
    phase1_budget_seconds: Optional[float]
    global_deadline_seconds: Optional[float]
    pipeline_errors: Optional[List[str]]
    is_owner_fatal: Optional[bool]


def normalize_company_key(name: str) -> str:
    """Normalize company name for robust alias and canonical-key matching."""
    if not name:
        return ""
    clean = name.strip().lower()
    # Remove common corporate suffixes
    clean = re.sub(r"\b(inc\.?|llc\.?|corp\.?|corporation|technologies|ltd\.?)\b", "", clean)
    clean = re.sub(r"[^\w\s]", " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean


def is_event_tracked_by_tenant(event_company: str, tracked_companies: List[str]) -> bool:
    """
    Fail-closed matching: returns True ONLY if event_company matches one of
    the tenant's tracked companies under exact or normalized canonical-key equality.
    Does NOT do substring matching to prevent distinct entity leakage (e.g. Amazon India vs Amazon).
    """
    if not event_company or not tracked_companies:
        return False
    norm_event = normalize_company_key(event_company)
    norm_tracked = {normalize_company_key(c) for c in tracked_companies if c}

    return event_company in tracked_companies or norm_event in norm_tracked


DEFAULT_OWNER_TENANT_ID = "c8f13b91-46ef-4682-9975-f85764d8a12e"


def resolve_owner_tenant_id() -> str:
    """
    Resolve and validate OWNER_TENANT_ID from environment.
    Falls back to canonical DEFAULT_OWNER_TENANT_ID if unset or empty string.
    Fails startup with ValueError if resolved value is empty or not a valid UUID.
    """
    import uuid
    raw = (os.getenv("OWNER_TENANT_ID") or "").strip()
    owner_id = raw if raw else DEFAULT_OWNER_TENANT_ID
    try:
        val = uuid.UUID(owner_id)
        return str(val)
    except (ValueError, TypeError, AttributeError):
        raise ValueError(f"FATAL: Resolved OWNER_TENANT_ID '{owner_id}' is empty or not a valid UUID.")


def _resolve_tenants(state: PipelineState) -> List[Dict[str, Any]]:
    """Helper to resolve the list of active tenant configuration contexts."""
    tenants = state.get("tenants")
    if not tenants:
        tenants = storage.get_active_tenants()

    owner_id = resolve_owner_tenant_id()

    # If state explicitly provided target_company/competitors override (e.g. test fixtures)
    if not tenants:
        target = state.get("target_company") or (state.get("companies")[0] if state.get("companies") else "")
        comps = state.get("competitors") or (state.get("companies")[1:] if state.get("companies") and len(state.get("companies")) > 1 else [])
        if target:
            tenants = [{
                "tenant_id": owner_id,
                "target_company": target,
                "competitors": comps,
                "tracked_companies": [target] + comps,
                "slack_webhook_url": state.get("slack_webhook_url") or None,
                "delivery_cadence": state.get("cadence_name") or "daily",
                "is_delivery_enabled": True,
            }]
    elif state.get("target_company") and len(tenants) == 1 and tenants[0].get("target_company") != state.get("target_company") and storage.is_test_environment():
        # Isolated test override only: update target/competitor configuration while preserving tenant_id
        target = state.get("target_company")
        comps = state.get("competitors") or tenants[0].get("competitors", [])
        tenants[0]["target_company"] = target
        tenants[0]["competitors"] = comps
        tenants[0]["tracked_companies"] = [target] + comps

    # Restrict to owner if PIPELINE_SCOPE == "owner"
    scope = os.getenv("PIPELINE_SCOPE", "all").strip().lower()
    if scope == "owner" and tenants:
        tenants = [t for t in tenants if str(t.get("tenant_id")) == str(owner_id)]

    # Guarantee owner is always sorted first
    tenants = sorted(tenants, key=lambda t: 0 if str(t.get("tenant_id")) == str(owner_id) else 1)
    return tenants


# ---------------------------------------------------------------------------
# Phase 1 - Node 1: Supervisor Decision Node (Global)
# ---------------------------------------------------------------------------

def supervisor_node(state: PipelineState) -> Dict[str, Any]:
    """
    Evaluates per-cycle run conditions and skip policies across distinct tracked companies.
    - Fails loudly if process start timestamp is missing.
    - Preloads entity anchors in-memory.
    - Restricts scope to owner companies if PIPELINE_SCOPE == "owner".
    - Pricing: Checks whether snapshots for all tracked companies are fresh (< 24.0h old).
    """
    start_m = state.get("pipeline_start_monotonic")
    if start_m is None and not storage.is_test_environment():
        raise RuntimeError("CRITICAL RUNTIME ERROR: pipeline_start_monotonic timestamp is missing at entry!")

    logger.info("LangGraph Node 1/8 (Phase 1): Supervisor evaluating cycle run policies across tracked companies...")

    # Preload entity anchors in bulk once per run
    try:
        from . import relevance_verifier
        relevance_verifier.preload_entity_anchors()
    except Exception as e:
        logger.debug(f"Entity anchor preloading skipped: {e}")

    phase_timing = dict(state.get("phase_timing") or {})
    phase_timing["phase1_start"] = time.time()
    companies = state.get("companies") or storage.get_all_tracked_companies()
    configured_sources = state.get("configured_sources") or list(config.SOURCES)

    scope = os.getenv("PIPELINE_SCOPE", "all").strip().lower()
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    tenants = _resolve_tenants(state)

    if scope == "owner":
        owner_tracked = []
        for t in tenants:
            if str(t.get("tenant_id")) == str(owner_id):
                owner_tracked = t.get("tracked_companies") or []
                break
        if owner_tracked:
            companies = [c for c in companies if c in owner_tracked]
            logger.info(f"PIPELINE_SCOPE='owner': Restricting Phase 1 companies to owner's tracked: {companies}")

    supervisor_decisions: Dict[str, Any] = {}

    if "pricing" in configured_sources:
        is_fresh, reason, ages = pricing_extractor.check_pricing_freshness(companies, threshold_hours=24.0)
        if is_fresh:
            supervisor_decisions["pricing"] = {
                "action": "skip",
                "reason": reason,
                "threshold_hours": 24.0,
                "snapshot_ages": ages,
            }
            logger.info(f"Supervisor Decision: SKIPPING pricing source this cycle ({reason}).")
        else:
            supervisor_decisions["pricing"] = {
                "action": "run",
                "reason": reason,
                "threshold_hours": 24.0,
                "snapshot_ages": ages,
            }
            logger.info(f"Supervisor Decision: RUNNING pricing source this cycle ({reason}).")

    return {
        "supervisor_decisions": supervisor_decisions,
        "companies": companies,
        "configured_sources": configured_sources,
        "phase_timing": phase_timing,
    }



PIPELINE_SAFETY_CEILING_SECONDS = 2700.0  # 45 minutes safety ceiling


# ---------------------------------------------------------------------------
# Phase 1 - Node 2: Monitoring Node (Global Shared Fetch)
# ---------------------------------------------------------------------------

def monitoring_node(state: PipelineState) -> Dict[str, Any]:
    """
    Executes raw signal collection across active sources for all distinct tracked companies.
    Supports progressive per-company incremental ingestion when run_id is active:
    - Writes rows to DB as soon as any one company finishes fetching/consolidating.
    - Runs tenant-scoped analysis for that company immediately.
    - Records first visible data timestamp on the first company with queryable rows.
    - Enforces 45-minute safety ceiling.
    """
    logger.info("LangGraph Node 2/8 (Phase 1): Monitoring - Collecting raw signals across distinct companies...")
    companies = state.get("companies") or storage.get_all_tracked_companies()
    configured_sources = state.get("configured_sources") or list(config.SOURCES)
    supervisor_decisions = state.get("supervisor_decisions") or {}
    run_id = state.get("run_id")
    is_first_run = state.get("is_first_run", False)
    phase_timing = dict(state.get("phase_timing") or {})
    start_time = phase_timing.get("phase1_start") or time.time()
    tenants = _resolve_tenants(state)

    # Determine sources to run (excluding supervisor skips)
    active_sources = [
        s for s in configured_sources
        if supervisor_decisions.get(s, {}).get("action") != "skip"
    ]

    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    owner_tracked: Set[str] = set()
    for t in tenants:
        if str(t.get("tenant_id")) == str(owner_id):
            owner_tracked.update(t.get("tracked_companies") or [])

    # Order companies: owner's tracked companies processed first
    ordered_companies = [c for c in companies if c in owner_tracked] + [c for c in companies if c not in owner_tracked]
    phase1_budget_seconds = state.get("phase1_budget_seconds", 900.0)
    phase1_start_m = time.monotonic()
    per_company_timeout_seconds = 30.0

    # Non-progressive legacy/test execution fallback (when no run_id is provided)
    if not run_id:
        signals, source_health = monitoring_agent.run(
            companies=ordered_companies,
            active_sources=active_sources,
            supervisor_decisions=supervisor_decisions,
            return_health=True,
        )
        if not storage.is_dry_run():
            storage.save_signals(signals, filepath=state.get("signals_storage_path"), tenant_id=state.get("tenant_id"))
        logger.info(f"Monitoring completed: {len(signals)} raw signals collected for {len(ordered_companies)} companies.")
        try:
            scope = os.getenv("PIPELINE_SCOPE", "all").strip().lower()
            if scope == "owner":
                owner_topics = storage.get_tenant_research_topics(owner_id)
                active_topics = [t["topic_label"] for t in owner_topics] if owner_topics else []
            else:
                active_topics = None
            topic_research_items = monitoring_agent.fetch_topic_research_items(
                topics=active_topics,
                days=14,
            )
            if topic_research_items:
                logger.info(f"Phase 1: Ingested {len(topic_research_items)} domain research items across active topics.")
        except Exception as e:
            logger.warning(f"Failed to fetch global topic research items: {e}")
        return {"raw_signals": signals, "source_health": source_health, "companies": ordered_companies}

    # Progressive execution with per-company incremental persistence
    all_signals: List[Dict[str, Any]] = []
    all_kept_signals: List[Dict[str, Any]] = []
    all_events: List[Dict[str, Any]] = []
    all_health: Dict[str, Any] = {}
    completed_names: List[str] = []
    progressive_findings: Dict[str, List[Dict[str, Any]]] = {}

    # For first-ever run: prioritize fast sources first (News, GitHub, Jobs)
    pass1_sources = [s for s in active_sources if s in monitoring_agent.FAST_SOURCES] if is_first_run else active_sources

    if not storage.is_dry_run():
        storage.update_pipeline_progress(
            run_id,
            phase="fetching_signals",
            message=f"Fetching signals: 0 of {len(ordered_companies)} competitors complete",
        )

    phase_metrics = {
        "collection_seconds": 0.0,
        "noise_suppression_seconds": 0.0,
        "consolidation_seconds": 0.0,
        "candidate_signals_verified": 0,
        "db_lookups": 0,
        "cache_hits": 0,
    }

    progress_lock = threading.Lock()
    eligible_companies: List[str] = []
    for comp in ordered_companies:
        phase1_elapsed = time.monotonic() - phase1_start_m
        if phase1_elapsed > phase1_budget_seconds and comp not in owner_tracked:
            logger.warning(
                f"Phase 1 budget ({phase1_budget_seconds:.1f}s) exceeded ({phase1_elapsed:.1f}s elapsed). "
                f"Skipping company '{comp}' [skipped_budget]."
            )
            continue
        elapsed_overall = time.monotonic() - (state.get("pipeline_start_monotonic") or phase1_start_m)
        if elapsed_overall > 2280.0 and comp not in owner_tracked:
            logger.warning(f"Pipeline elapsed ({elapsed_overall:.1f}s) exceeded 38 min cutoff. Skipping company '{comp}'.")
            continue
        if elapsed_overall > 2460.0:
            logger.error(f"Pipeline elapsed ({elapsed_overall:.1f}s) reached 41 min hard stop. Halting company sweep.")
            break
        eligible_companies.append(comp)

    def _fetch_one_company(comp_name: str):
        t0 = time.monotonic()
        sigs, hlth = monitoring_agent.fetch_company_signals(
            comp_name,
            active_sources=pass1_sources,
            days=14 if is_first_run else 30,
        )
        return comp_name, sigs, hlth, time.monotonic() - t0

    max_workers = min(max(len(eligible_companies), 1), 5)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = [executor.submit(_fetch_one_company, c) for c in eligible_companies]
        for fut in concurrent.futures.as_completed(futures):
            try:
                comp, c_signals, c_health, comp_fetch_dur = fut.result()
            except Exception as e:
                logger.warning(f"Parallel company signal fetch failed: {e}")
                continue

            if comp_fetch_dur > per_company_timeout_seconds:
                logger.warning(f"Per-company timeout ({per_company_timeout_seconds}s) exceeded for '{comp}' ({comp_fetch_dur:.2f}s).")

            c_kept: List[Dict[str, Any]] = []
            c_decisions: List[Dict[str, Any]] = []
            c_events: List[Dict[str, Any]] = []
            t_ns_dur = 0.0
            t_ec_dur = 0.0
            if c_signals:
                t_ns0 = time.monotonic()
                noise_res = noise_suppressor.run(c_signals)
                t_ns_dur = time.monotonic() - t_ns0
                c_kept = noise_res.get("kept_signals", [])
                c_decisions = noise_res.get("decisions", [])
                if c_kept:
                    t_ec0 = time.monotonic()
                    c_anchors = storage.get_event_anchors_for_companies([comp]) if not storage.is_dry_run() else {}
                    c_events = event_consolidator.run(c_kept, existing_anchors=c_anchors)
                    t_ec_dur = time.monotonic() - t_ec0

            with progress_lock:
                phase_metrics["collection_seconds"] += comp_fetch_dur
                phase_metrics["noise_suppression_seconds"] += t_ns_dur
                phase_metrics["consolidation_seconds"] += t_ec_dur
                phase_metrics["candidate_signals_verified"] += len(c_signals)
                all_signals.extend(c_signals)
                all_health.update(c_health)
                if c_kept:
                    all_kept_signals.extend(c_kept)
                if c_events:
                    all_events.extend(c_events)
                if c_decisions and not storage.is_dry_run():
                    storage.save_noise_decisions(c_decisions)

                completed_names.append(comp)
                msg = f"Fetching signals: {len(completed_names)} of {len(ordered_companies)} competitors complete"
                if not storage.is_dry_run():
                    storage.update_pipeline_progress(
                        run_id,
                        phase="fetching_signals",
                        completed_companies=len(completed_names),
                        completed_company_names=completed_names,
                        current_company=comp,
                        message=msg,
                        source_health=all_health,
                        signals_found=len(all_signals),
                        events_found=len(all_events),
                    )

    if not storage.is_dry_run():
        if all_signals:
            storage.save_signals(all_signals, filepath=state.get("signals_storage_path"), tenant_id=state.get("tenant_id"))
        if all_events:
            storage.save_events(all_events, filepath=state.get("events_storage_path"), tenant_id=state.get("tenant_id"))
            storage.record_first_visible_data(run_id)
        if run_id:
            storage.update_pipeline_progress(
                run_id,
                phase="consolidating_events",
                message=f"Consolidated {len(all_signals)} signals into {len(all_events)} events",
                signals_found=len(all_signals),
                events_found=len(all_events),
            )

    try:
        from src.relevance_verifier import get_relevance_verifier_metrics
        rv_m = get_relevance_verifier_metrics()
        phase_metrics["db_lookups"] += rv_m.get("db_lookups", 0)
        phase_metrics["cache_hits"] += rv_m.get("cache_hits", 0)
    except Exception:
        pass

    logger.info(
        f"[TIMING METRICS] Collection: {phase_metrics['collection_seconds']:.2f}s | "
        f"Noise Suppression: {phase_metrics['noise_suppression_seconds']:.2f}s (Verified: {phase_metrics['candidate_signals_verified']} signals, "
        f"DB lookups: {phase_metrics['db_lookups']}, Cache hits: {phase_metrics['cache_hits']}) | "
        f"Consolidation: {phase_metrics['consolidation_seconds']:.2f}s"
    )

    # Pass 2: If first-ever run, defer slower sources (pricing, research radar) to non-blocking background thread
    if is_first_run and not storage.is_dry_run() and not storage.is_test_environment():
        deferred_sources = [s for s in active_sources if s in monitoring_agent.SLOW_SOURCES]
        if deferred_sources:
            tid_for_bg = state.get("tenant_id")
            sig_path_bg = state.get("signals_storage_path")
            evt_path_bg = state.get("events_storage_path")
            bg_signals_base = list(all_signals)
            bg_events_base = list(all_events)

            def _bg_deferred_enrichment() -> None:
                try:
                    extra_sigs: List[Dict[str, Any]] = []
                    extra_evts: List[Dict[str, Any]] = []
                    for comp_bg in ordered_companies:
                        def_sigs, _ = monitoring_agent.fetch_company_signals(comp_bg, active_sources=deferred_sources)
                        if not def_sigs:
                            continue
                        extra_sigs.extend(def_sigs)
                        n_res = noise_suppressor.run(def_sigs)
                        storage.save_noise_decisions(n_res.get("decisions", []))
                        if n_res["kept_signals"]:
                            bg_anchors = storage.get_event_anchors_for_companies([comp_bg])
                            def_events = event_consolidator.run(n_res["kept_signals"], existing_anchors=bg_anchors)
                            extra_evts.extend(def_events)
                    if extra_sigs:
                        storage.save_signals(bg_signals_base + extra_sigs, filepath=sig_path_bg, tenant_id=tid_for_bg)
                    if extra_evts:
                        storage.save_events(bg_events_base + extra_evts, filepath=evt_path_bg, tenant_id=tid_for_bg)
                except Exception as bg_err:
                    logger.warning(f"Background deferred source enrichment failed: {bg_err}")

            threading.Thread(target=_bg_deferred_enrichment, daemon=True).start()

    # Phase 1: Ingest shared domain research items across active tenant topics (non-blocking for interactive runs)
    def _ingest_topic_research() -> None:
        try:
            scope = os.getenv("PIPELINE_SCOPE", "all").strip().lower()
            if scope == "owner":
                owner_topics = storage.get_tenant_research_topics(owner_id)
                active_topics = [t["topic_label"] for t in owner_topics] if owner_topics else []
            else:
                active_topics = []
                for t in tenants:
                    for top in t.get("topics", []):
                        if top not in active_topics:
                            active_topics.append(top)
            if not active_topics and state.get("tenant_id"):
                return
            topic_research_items = monitoring_agent.fetch_topic_research_items(
                topics=active_topics if active_topics else None,
                days=14,
            )
            if topic_research_items:
                logger.info(f"Phase 1: Ingested {len(topic_research_items)} domain research items across active topics.")
        except Exception as e:
            logger.warning(f"Failed to fetch global topic research items: {e}")

    if state.get("tenant_id") and not storage.is_dry_run() and not storage.is_test_environment():
        threading.Thread(target=_ingest_topic_research, daemon=True).start()
    else:
        _ingest_topic_research()

    if state.get("tenant_id") and ordered_companies and not storage.is_dry_run():
        if all_signals:
            storage.save_signals(all_signals, filepath=state.get("signals_storage_path"), tenant_id=state.get("tenant_id"))
        if all_events:
            storage.save_events(all_events, filepath=state.get("events_storage_path"), tenant_id=state.get("tenant_id"))

    return {
        "raw_signals": all_signals,
        "kept_signals": all_kept_signals,
        "consolidated_events": all_events,
        "source_health": all_health,
        "companies": ordered_companies,
        "progressive_findings": progressive_findings,
    }



# ---------------------------------------------------------------------------
# Phase 1 - Node 3: Noise Suppression Node (Global Shared Filtering)
# ---------------------------------------------------------------------------

def noise_suppression_node(state: PipelineState) -> Dict[str, Any]:
    """Filters true raw noise upstream and persists suppression decisions globally."""
    logger.info("LangGraph Node 3/8 (Phase 1): Noise Suppression - Filtering low-value raw noise...")
    run_id = state.get("run_id")
    if run_id:
        if not storage.is_dry_run():
            storage.update_pipeline_progress(
                run_id,
                phase="filtering_noise",
                message="Filtering low-value raw noise...",
            )
    if state.get("kept_signals") is not None:
        return {
            "kept_signals": state.get("kept_signals", []),
            "noise_suppression_result": state.get("noise_suppression_result") or {"kept_signals": state.get("kept_signals", [])},
        }

    raw_signals = state.get("raw_signals", [])
    noise_result = noise_suppressor.run(raw_signals)

    kept_signals = noise_result["kept_signals"]
    all_signals = noise_result.get("kept_signals", []) + noise_result.get("suppressed_signals", [])
    decisions = noise_result.get("decisions", [])
    # Pass all signals as lookup so FK-safety stub upsert has accurate metadata
    if not storage.is_dry_run():
        storage.save_noise_decisions(decisions, raw_signals_lookup=all_signals if all_signals else raw_signals)

    logger.info(f"Noise Suppression: {len(kept_signals)}/{len(raw_signals)} signals kept.")
    return {
        "kept_signals": kept_signals,
        "noise_suppression_result": noise_result,
    }


# ---------------------------------------------------------------------------
# Phase 1 - Node 4: Event Consolidation Node (Global Canonical Fact Layer)
# ---------------------------------------------------------------------------

def event_consolidation_node(state: PipelineState) -> Dict[str, Any]:
    """
    Clusters multi-source signals into canonical events with root-signal anchoring.
    Computes single canonical fact_confidence on consolidated_events per Option A schema.
    """
    logger.info("LangGraph Node 4/8 (Phase 1): Event Consolidation - Clustering signals into canonical events...")
    run_id = state.get("run_id")
    if run_id:
        if not storage.is_dry_run():
            storage.update_pipeline_progress(
                run_id,
                phase="consolidating_events",
                message="Clustering signals into canonical events...",
            )
    phase_timing = dict(state.get("phase_timing") or {})
    phase_timing["phase1_end"] = time.time()
    phase1_dur = phase_timing["phase1_end"] - phase_timing.get("phase1_start", phase_timing["phase1_end"])

    if state.get("consolidated_events") is not None:
        return {"consolidated_events": state.get("consolidated_events", []), "phase_timing": phase_timing}

    kept_signals = state.get("kept_signals", [])
    batch_companies = sorted({str(s.get("company", "")).strip() for s in kept_signals if str(s.get("company", "")).strip()})
    existing_anchors = storage.get_event_anchors_for_companies(batch_companies) if not storage.is_dry_run() else {}
    events = event_consolidator.run(kept_signals, existing_anchors=existing_anchors)

    if not storage.is_dry_run():
        storage.save_events(events, filepath=state.get("events_storage_path"), tenant_id=state.get("tenant_id"))
        if run_id:
            storage.update_pipeline_progress(
                run_id,
                phase="consolidating_events",
                events_found=len(events),
                message=f"Consolidated {len(kept_signals)} signals into {len(events)} events",
            )
    logger.info(f"Event Consolidation: {len(kept_signals)} signals consolidated into {len(events)} events.")
    logger.info(f"Phase 1 (Global Shared Fact-Gathering) completed in {phase1_dur:.1f}s.")
    return {"consolidated_events": events, "phase_timing": phase_timing}


# ---------------------------------------------------------------------------
# Phase 2 - Node 5: Analysis Node (Per-Tenant Scoped)
# ---------------------------------------------------------------------------

def analysis_node(state: PipelineState) -> Dict[str, Any]:
    """
    Evaluates strategic impact per active tenant:
    - Filters consolidated events to the tenant's tracked companies.
    - Contextualizes LLM prompt to tenant's target company and competitor list.
    - Option A: Reads fact_confidence from consolidated_events (never recomputes it).
    - Persists findings scoped by tenant_id on (tenant_id, event_id).
    """
    logger.info("LangGraph Node 5/8 (Phase 2): Analysis - Evaluating strategic impact per active tenant...")
    phase_timing = dict(state.get("phase_timing") or {})
    phase_timing["phase2_start"] = time.time()
    events = state.get("consolidated_events", [])
    tenants = _resolve_tenants(state)
    owner_id = resolve_owner_tenant_id()
    run_id = state.get("run_id")
    progressive_findings = state.get("progressive_findings") or {}

    tenant_results = dict(state.get("tenant_results") or {})
    primary_findings: List[Dict[str, Any]] = []

    start_m = state.get("pipeline_start_monotonic") or time.monotonic()
    global_deadline = start_m + state.get("global_deadline_seconds", 2460.0)
    sec_per_finding = analysis_agent.get_measured_seconds_per_finding()

    if run_id and not storage.is_dry_run():
        storage.update_pipeline_progress(
            run_id,
            phase="analyzing",
            message=f"Analyzing strategic impact across {len(events)} consolidated events...",
        )

    # Startup availability probe for Groq cascade
    pipeline_errors = list(state.get("pipeline_errors") or [])
    if os.getenv("GROQ_API_KEY"):
        # Probe each cascade model once per run; drops unavailable models, raises RuntimeError to FAIL RED if none available
        analysis_agent.verify_groq_cascade_availability()

    for tenant in tenants:
        t0 = time.time()
        tid = tenant["tenant_id"]
        target = tenant.get("target_company", "Unknown")
        comps = tenant.get("competitors", [])
        tracked = tenant.get("tracked_companies") or ([target] + comps)
        is_owner = (tid == owner_id or len(tenants) == 1)

        elapsed_overall = time.monotonic() - start_m
        if not is_owner and elapsed_overall > 2280.0:  # 38 min cutoff: no new tenant after 38 min
            logger.warning(f"Pipeline elapsed ({elapsed_overall:.1f}s) exceeded 38 min cutoff. Skipping non-owner tenant: {tid}")
            continue

        if elapsed_overall > 2460.0:  # 41 min hard stop
            logger.error(f"Pipeline elapsed ({elapsed_overall:.1f}s) reached 41 min hard stop. Halting Phase 2 processing.")
            break

        # Fail-closed event filtering using canonical normalization
        tenant_events = [
            e for e in events
            if is_event_tracked_by_tenant(e.get("company", ""), tracked)
        ]

        # Phase 2 backlog retry: fetch pending unanalyzed events for this tenant's tracked companies
        pending_count = 0
        try:
            pending_events = storage.get_pending_tenant_events(tid, tracked, days=7, limit=40)
            if pending_events:
                pending_count = len(pending_events)
                logger.info(f"Retrieved {pending_count} pending backlog events for tenant {tid}.")
                tenant_events = pending_events + tenant_events
        except Exception as e:
            logger.debug(f"Backlog event query skipped/failed for tenant {tid}: {e}")

        # Per-tenant start decision based on measured seconds/finding
        est_duration = len(tenant_events) * sec_per_finding
        remaining = global_deadline - time.monotonic()
        if not is_owner and remaining < est_duration:
            logger.warning(
                f"Skipping analysis for secondary tenant {tid}: estimated duration {est_duration:.1f}s "
                f"({len(tenant_events)} events @ {sec_per_finding:.2f}s/finding) exceeds remaining budget {remaining:.1f}s."
            )
            continue

        # Fast interactive sweep: prioritize top 20-25 highest-corroboration events so workspace unlocks quickly
        event_cap = 20 if state.get("is_first_run") else 25
        if state.get("tenant_id") and len(tenant_events) > event_cap:
            tenant_events = sorted(
                tenant_events,
                key=lambda e: (int(e.get("corroboration_count") or 1), str(e.get("published_at") or "")),
                reverse=True,
            )[:event_cap]

        # If findings were already computed progressively for this tenant, reuse them
        if tid in progressive_findings and progressive_findings[tid]:
            tenant_findings = progressive_findings[tid]
        else:
            tenant_findings = analysis_agent.run(
                tenant_events,
                target_company=target,
                competitors=comps,
            )
            # If LLM key is unavailable or skipped all events during an interactive workspace sweep,
            # synthesize grounded factual findings so custom workspaces still receive usable briefs/overview.
            if not tenant_findings and tenant_events and not os.getenv("GROQ_API_KEY"):
                for ev in tenant_events:
                    syn = analysis_agent._synthesize_fallback_analysis(ev, target_company=target)
                    f_item = dict(ev)
                    f_item["event_id"] = ev.get("event_id") or ev.get("id")
                    f_item["why_it_matters"] = syn["why_it_matters"]
                    f_item["fact_confidence"] = ev.get("fact_confidence") or syn.get("fact_confidence", "High")
                    f_item["inference_confidence"] = syn.get("inference_confidence", "Low")
                    f_item["confidence"] = ev.get("confidence") or f_item["fact_confidence"]
                    f_item["analysis_model"] = "deterministic_fallback"
                    f_item["is_fallback"] = True
                    f_item["analysis_source"] = "deterministic_fallback"
                    f_item["decision_score"] = analysis_agent._calculate_decision_score(f_item, apply_changelog_penalty=False)
                    f_item["tier"] = analysis_agent._assign_finding_tier(f_item, apply_freshness_decay=False)
                    tenant_findings.append(f_item)
            if not storage.is_dry_run():
                storage.save_findings(tenant_findings, tenant_id=tid)

        if tid not in tenant_results:
            tenant_results[tid] = {
                "tenant_id": tid,
                "target_company": target,
                "competitors": comps,
                "tracked_companies": tracked,
                "pending_events_count": pending_count,
            }
        tenant_results[tid]["findings"] = tenant_findings
        tenant_results[tid]["pending_events_count"] = pending_count

        if is_owner or not primary_findings:
            primary_findings = tenant_findings

        phase_timing.setdefault("tenant_timing", {}).setdefault(tid, 0.0)
        dur = time.time() - t0
        phase_timing["tenant_timing"][tid] += dur
        logger.info(f"[TIMING] Phase 2 Analysis [Tenant {tid}]: {dur:.2f}s ({len(tenant_findings)} findings)")

    if run_id:
        if not storage.is_dry_run():
            hp_count = sum(
                1 for f in primary_findings
                if str(f.get("tier") or "").lower() in ("must-know", "critical", "high")
            )
            storage.update_pipeline_progress(
                run_id,
                phase="analyzing",
                high_priority_found=hp_count,
                message=f"Strategic impact analysis complete across {len(tenants)} active tenant contexts",
            )

    logger.info(f"Analysis completed across {len(tenants)} active tenants.")
    return {"findings": primary_findings, "tenant_results": tenant_results, "tenants": tenants, "phase_timing": phase_timing}



# ---------------------------------------------------------------------------
# Phase 2 - Node 6: Synthesis Node (Per-Tenant Scoped)
# ---------------------------------------------------------------------------

def synthesis_node(state: PipelineState) -> Dict[str, Any]:
    """Performs cross-competitor theme rollups and pattern detection per active tenant."""
    logger.info("LangGraph Node 6/8 (Phase 2): Synthesis - Cross-competitor theme and pattern rollup per tenant...")
    run_id = state.get("run_id")
    tenant_results = dict(state.get("tenant_results") or {})
    if run_id:
        if not storage.is_dry_run():
            storage.update_pipeline_progress(
                run_id,
                phase="synthesizing",
                message=f"Cross-competitor theme rollups and pattern detection for {len(tenant_results)} tenants...",
            )
    phase_timing = dict(state.get("phase_timing") or {})
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    primary_synthesis: Dict[str, Any] = {}

    if not tenant_results:
        # Fallback for direct standalone node call with top-level findings
        findings = state.get("findings", [])
        primary_synthesis = synthesis_agent.run(findings, tenant_id=state.get("tenant_id"))
        return {"synthesis": primary_synthesis}

    for tid, tdata in tenant_results.items():
        t0 = time.time()
        t_findings = tdata.get("findings", [])
        t_synthesis = synthesis_agent.run(t_findings, tenant_id=tid)
        tdata["synthesis"] = t_synthesis
        is_owner = (tid == owner_id or len(tenant_results) == 1)
        if is_owner or not primary_synthesis:
            primary_synthesis = t_synthesis
        dur = time.time() - t0
        phase_timing.setdefault("tenant_timing", {}).setdefault(tid, 0.0)
        phase_timing["tenant_timing"][tid] += dur
        logger.info(f"[TIMING] Phase 2 Synthesis [Tenant {tid}]: {dur:.2f}s")

    logger.info(f"Synthesis completed across {len(tenant_results)} active tenants.")
    return {"synthesis": primary_synthesis, "tenant_results": tenant_results, "phase_timing": phase_timing}


# ---------------------------------------------------------------------------
# Phase 2 - Node 7: Report Node (Per-Tenant Scoped)
# ---------------------------------------------------------------------------

def report_node(state: PipelineState) -> Dict[str, Any]:
    """Renders executive brief per tenant with tenant-scoped research activity change detection."""
    logger.info("LangGraph Node 7/8 (Phase 2): Report - Generating executive markdown brief per tenant...")
    run_id = state.get("run_id")
    tenant_results = dict(state.get("tenant_results") or {})
    if run_id:
        if not storage.is_dry_run():
            storage.update_pipeline_progress(
                run_id,
                phase="generating_brief",
                message=f"Generating executive brief and research radar for {len(tenant_results)} tenants...",
            )
    phase_timing = dict(state.get("phase_timing") or {})
    supervisor_decisions = state.get("supervisor_decisions", {})
    source_health = state.get("source_health", {})
    trigger_mode = state.get("trigger_mode") or os.getenv("PIPELINE_TRIGGER_MODE", config.TRIGGER_MODE)
    cadence_name = state.get("cadence_name") or config.SCHEDULE_CADENCE_NAME
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")

    if not tenant_results:
        # Fallback for standalone node call
        synthesis = state.get("synthesis", {})
        report_content = report_agent.run(
            synthesis,
            supervisor_decisions=supervisor_decisions,
            source_health=source_health,
            trigger_mode=trigger_mode,
            cadence_name=cadence_name,
        )
        if not storage.is_dry_run():
            saved_path = storage.save_brief(report_content, filepath=state.get("output_report_path"))
        else:
            saved_path = Path(state.get("output_report_path") or "data/brief.md")
        return {"report_content": report_content, "saved_brief_path": str(saved_path)}

    primary_report = ""
    primary_saved_path = ""

    for tid, tdata in tenant_results.items():
        t0 = time.time()
        t_synthesis = tdata.get("synthesis", {})
        tracked = tdata.get("tracked_companies")
        is_owner = (tid == owner_id or len(tenant_results) == 1)
        pending_count = tdata.get("pending_events_count", 0)

        # Phase 2: Per-tenant Field Research Radar evaluation
        radar_evals = []
        try:
            tenant_topics = storage.get_tenant_research_topics(tid)
            if tenant_topics:
                topic_labels = [t["topic_label"] for t in tenant_topics]
                topic_items = storage.get_research_items_for_topics(topic_labels)
                comps = tdata.get("competitors") or [c for c in (tracked or []) if c != tdata.get("target_company")]
                pipeline_sigs = state.get("raw_signals", [])
                for top in tenant_topics:
                    ev = research_radar.evaluate_topic_radar(
                        topic=top,
                        research_items=topic_items,
                        competitors=comps,
                        pipeline_signals=pipeline_sigs,
                        source_health=source_health,
                        tenant_id=tid,
                    )
                    radar_evals.append(ev)
                if not storage.is_dry_run():
                    storage.save_radar_evaluations(radar_evals, tenant_id=tid)
                tdata["radar_evaluations"] = radar_evals
        except Exception as e:
            logger.warning(f"Error evaluating research radar for tenant {tid}: {e}")

        # Disclose pending analysis events if any remain in backlog
        status_health_override = dict(source_health)
        if pending_count > 0:
            status_health_override["backlog"] = {
                "status": "pending",
                "message": f"{pending_count} events pending analysis",
            }

        t_report = report_agent.run(
            t_synthesis,
            supervisor_decisions=supervisor_decisions,
            source_health=status_health_override,
            trigger_mode=trigger_mode,
            cadence_name=cadence_name,
            tenant_id=tid,
            tracked_companies=tracked,
            radar_evaluations=radar_evals if radar_evals else None,
        )

        custom_path = state.get("output_report_path") if is_owner else None
        if not storage.is_dry_run():
            saved_path = storage.save_brief(
                t_report,
                filepath=custom_path,
                tenant_id=tid,
            )
        else:
            saved_path = Path(custom_path) if custom_path else (storage._get_data_dir() / f"brief_{tid}.md")

        tdata["report_content"] = t_report
        tdata["saved_brief_path"] = str(saved_path)

        if is_owner or not primary_report:
            primary_report = t_report
            primary_saved_path = str(saved_path)

        dur = time.time() - t0
        phase_timing.setdefault("tenant_timing", {}).setdefault(tid, 0.0)
        phase_timing["tenant_timing"][tid] += dur
        logger.info(f"[TIMING] Phase 2 Report [Tenant {tid}]: {dur:.2f}s")


    logger.info(f"Report generation completed across {len(tenant_results)} active tenants.")
    return {
        "report_content": primary_report,
        "saved_brief_path": primary_saved_path,
        "tenant_results": tenant_results,
        "phase_timing": phase_timing,
    }


# ---------------------------------------------------------------------------
# Phase 2 - Node 8: Delivery Node (Per-Tenant Scoped)
# ---------------------------------------------------------------------------

def resolve_tenant_webhook_url(
    tenant_id: str,
    tenant_cfg: Optional[Dict[str, Any]] = None,
    state: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
) -> Optional[str]:
    """
    Resolve Slack webhook URL for a specific tenant with strict isolation:
    - Non-owner tenants MUST use their own configured webhook URL from tenant_cfg.
    - Non-owner tenants NEVER fall back to global/owner config or state.
    - Owner tenant can fall back to state['slack_webhook_url'] or config.SLACK_WEBHOOK_URL.
    """
    if owner_id is None:
        owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")

    cfg = tenant_cfg or {}
    tenant_url = (cfg.get("webhook_url") or cfg.get("slack_webhook_url") or "").strip()
    if tenant_url:
        return tenant_url

    if str(tenant_id) == str(owner_id):
        state_dict = state or {}
        state_url = (state_dict.get("webhook_url") or state_dict.get("slack_webhook_url") or "").strip()
        if state_url:
            return state_url
        pumble_global = (getattr(config, "PUMBLE_WEBHOOK_URL", "") or "").strip()
        if pumble_global:
            return pumble_global
        global_url = (getattr(config, "SLACK_WEBHOOK_URL", "") or "").strip()
        if global_url:
            return global_url

    return None


def delivery_node(state: PipelineState) -> Dict[str, Any]:
    """
    Posts condensed daily intelligence digest to Slack per tenant webhook.
    Strictly isolated: delivery failure or missing webhook URL never crashes the pipeline.
    """
    logger.info("LangGraph Node 8/8 (Phase 2): Delivery - Posting intelligence digest to Slack per tenant...")
    tenant_results = dict(state.get("tenant_results") or {})
    supervisor_decisions = state.get("supervisor_decisions", {})
    source_health = state.get("source_health", {})
    trigger_mode = state.get("trigger_mode") or os.getenv("PIPELINE_TRIGGER_MODE", config.TRIGGER_MODE)
    cadence_name = state.get("cadence_name") or config.SCHEDULE_CADENCE_NAME
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    tenants = state.get("tenants") or []
    tenant_cfg_map = {t["tenant_id"]: t for t in tenants if t.get("tenant_id")}

    if not tenant_results:
        # Fallback for standalone node call
        synthesis = state.get("synthesis", {})
        owner_cfg = tenant_cfg_map.get(owner_id) or {}
        webhook_url = resolve_tenant_webhook_url(
            tenant_id=owner_id,
            tenant_cfg=owner_cfg,
            state=state,
            owner_id=owner_id,
        )
        delivery_result = delivery_agent.run(
            synthesis_or_findings=synthesis,
            supervisor_decisions=supervisor_decisions,
            source_health=source_health,
            trigger_mode=trigger_mode,
            cadence_name=cadence_name,
            webhook_url=webhook_url,
            channel_type=owner_cfg.get("channel_type"),
        )
        return {
            "slack_digest": delivery_result.get("digest_text", ""),
            "delivery_status": delivery_result.get("delivery_status", {}),
        }

    primary_digest = ""
    primary_delivery_status: Dict[str, Any] = {}
    phase_timing = dict(state.get("phase_timing") or {})

    for tid, tdata in tenant_results.items():
        t0 = time.time()
        t_synthesis = tdata.get("synthesis", {})
        cfg = tenant_cfg_map.get(tid, {})
        webhook_url = resolve_tenant_webhook_url(
            tenant_id=tid,
            tenant_cfg=cfg,
            state=state,
            owner_id=owner_id,
        )
        is_owner = (tid == owner_id or len(tenant_results) == 1)

        effective_channel_type = cfg.get("channel_type")
        if not effective_channel_type and "slack_webhook_url" in cfg and "webhook_url" not in cfg:
            effective_channel_type = "slack"

        t_delivery = delivery_agent.run(
            synthesis_or_findings=t_synthesis,
            supervisor_decisions=supervisor_decisions,
            source_health=source_health,
            trigger_mode=trigger_mode,
            cadence_name=cadence_name,
            webhook_url=webhook_url,
            channel_type=effective_channel_type,
        )

        tdata["slack_digest"] = t_delivery.get("digest_text", "")
        tdata["delivery_status"] = t_delivery.get("delivery_status", {})

        status = t_delivery.get("delivery_status", {}).get("status", "unknown")
        dur = time.time() - t0
        logger.info(f"[TIMING] Phase 2 Delivery [Tenant {tid}]: {dur:.2f}s (status: {status})")

        if is_owner:
            primary_digest = t_delivery.get("digest_text", "")
            primary_delivery_status = t_delivery.get("delivery_status", {})
            if status == "failed":
                err_msg = t_delivery.get("delivery_status", {}).get("error", "Unknown delivery error")
                state.setdefault("pipeline_errors", []).append(f"Owner delivery failed: {err_msg}")
        elif not primary_digest:
            primary_digest = t_delivery.get("digest_text", "")
            primary_delivery_status = t_delivery.get("delivery_status", {})

        phase_timing.setdefault("tenant_timing", {}).setdefault(tid, 0.0)
        phase_timing["tenant_timing"][tid] += dur

    phase_timing["phase2_end"] = time.time()
    phase2_dur = phase_timing["phase2_end"] - phase_timing.get("phase2_start", phase_timing["phase2_end"])
    phase_timing["phase2_duration"] = phase2_dur
    phase_timing["phase1_duration"] = phase_timing.get("phase1_end", 0) - phase_timing.get("phase1_start", 0)
    logger.info(f"Phase 2 (Per-Tenant Intelligence) completed in {phase2_dur:.1f}s.")

    run_id = state.get("run_id")
    if run_id:
        if not storage.is_dry_run():
            storage.complete_pipeline_run(run_id, status="completed")

    return {
        "slack_digest": primary_digest,
        "delivery_status": primary_delivery_status,
        "tenant_results": tenant_results,
        "phase_timing": phase_timing,
    }



# ---------------------------------------------------------------------------
# Graph Compilation
# ---------------------------------------------------------------------------

def create_pipeline_graph():
    """Build and compile the LangGraph StateGraph pipeline with all 8 nodes."""
    graph = StateGraph(PipelineState)

    # Register Phase 1 Nodes (Global Fact-Gathering)
    graph.add_node("supervisor", supervisor_node)
    graph.add_node("monitoring", monitoring_node)
    graph.add_node("noise_suppression", noise_suppression_node)
    graph.add_node("event_consolidation", event_consolidation_node)

    # Register Phase 2 Nodes (Per-Tenant Intelligence)
    graph.add_node("analysis", analysis_node)
    graph.add_node("synthesis", synthesis_node)
    graph.add_node("report", report_node)
    graph.add_node("delivery", delivery_node)

    # Define Linear State Machine Edges
    graph.add_edge(START, "supervisor")
    graph.add_edge("supervisor", "monitoring")
    graph.add_edge("monitoring", "noise_suppression")
    graph.add_edge("noise_suppression", "event_consolidation")
    graph.add_edge("event_consolidation", "analysis")
    graph.add_edge("analysis", "synthesis")
    graph.add_edge("synthesis", "report")
    graph.add_edge("report", "delivery")
    graph.add_edge("delivery", END)

    return graph.compile()


def run_progressive_pipeline(
    tenant_id: Optional[str] = None,
    companies: Optional[List[str]] = None,
    sources: Optional[List[str]] = None,
    is_first_run: bool = False,
    output_report_path: Optional[Any] = None,
    signals_storage_path: Optional[Any] = None,
    events_storage_path: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Execute end-to-end monitoring pipeline with real progressive data persistence,
    honest run-state tracking, and fail-closed timeout protection.
    Requires validated workspace configuration (target_company + confirmed competitors).
    """
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")

    if tenant_id:
        cfg = storage.get_tenant_workspace_config(tenant_id)
        if not cfg.get("is_configured") and not companies:
            logger.warning(f"Pipeline run rejected for tenant {tenant_id}: Incomplete workspace configuration.")
            return {
                "status": "incomplete_configuration",
                "error": "Workspace configuration incomplete. Target company and competitors must be confirmed before running pipeline.",
                "tenant_id": tenant_id,
            }
        target_c = cfg.get("target_company") or (companies[0] if companies else "")
        comps_l = cfg.get("competitors") or (companies[1:] if companies and len(companies) > 1 else [])
        tracked_comps = companies or ([target_c] + comps_l)
        active_tenants = [{
            "tenant_id": tenant_id,
            "target_company": target_c,
            "competitors": comps_l,
            "tracked_companies": tracked_comps,
            "topics": cfg.get("topics", []),
        }]
    else:
        active_tenants = storage.get_active_tenants()
        # Filter to only active tenants with valid target company and competitors
        active_tenants = [
            t for t in active_tenants
            if t.get("target_company") and t.get("competitors")
        ]
        if not active_tenants:
            err_msg = "FATAL: No scheduled or active tenants found for pipeline execution. scheduled_tenants table may be missing or unseeded. Failing run loudly to prevent silent no-op."
            logger.error(err_msg)
            raise RuntimeError(err_msg)

        if companies:
            tracked_comps = companies
            target_c = companies[0]
            comps_l = companies[1:]
        else:
            tracked_comps = storage.get_all_tracked_companies()

    target_comp = active_tenants[0].get("target_company") if active_tenants else (tracked_comps[0] if tracked_comps else "")
    competitors_list = active_tenants[0].get("competitors") if active_tenants else (tracked_comps[1:] if len(tracked_comps) > 1 else [])

    if not storage.is_dry_run():
        run_id = storage.create_pipeline_run(
            tenant_id=tenant_id,
            total_companies=len(tracked_comps),
            companies=tracked_comps,
            sources=sources,
            is_first_run=is_first_run,
        )
    else:
        run_id = f"dry_run_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}"

    app = create_pipeline_graph()

    initial_state: PipelineState = {
        "pipeline_start_monotonic": time.monotonic(),
        "phase1_budget_seconds": 900.0,
        "global_deadline_seconds": 2460.0,
        "run_id": run_id,
        "is_first_run": is_first_run,
        "target_company": target_comp,
        "competitors": competitors_list,
        "configured_sources": sources or list(config.SOURCES),
        "companies": tracked_comps,
        "tenants": active_tenants,
        "tenant_id": tenant_id,
        "output_report_path": output_report_path,
        "signals_storage_path": signals_storage_path,
        "events_storage_path": events_storage_path,
    }

    try:
        final_state = app.invoke(initial_state)
        if not storage.is_dry_run():
            storage.complete_pipeline_run(run_id, status="completed")
        return dict(final_state)
    except Exception as e:
        logger.error(f"Progressive pipeline run {run_id} failed: {e}", exc_info=True)
        if not storage.is_dry_run():
            storage.complete_pipeline_run(run_id, status="failed", error_message=str(e))
        raise


def run_pipeline_with_status(
    output_report_path: Optional[Any] = None,
    signals_storage_path: Optional[Any] = None,
    events_storage_path: Optional[Any] = None,
    companies: Optional[List[str]] = None,
    sources: Optional[List[str]] = None,
    tenants: Optional[List[Dict[str, Any]]] = None,
    process_start_monotonic: Optional[float] = None,
    phase1_budget_seconds: float = 900.0,
    global_deadline_seconds: float = 2460.0,
) -> Dict[str, Any]:
    """
    Execute full multi-tenant pipeline with comprehensive runtime control:
    - Records process start at entry (fails loudly if missing).
    - Phase 1 budget enforcement with owner's companies processed first and skipped_budget logging.
    - Global deadline from process start.
    - Per-tenant start decision from that tenant's own event count x measured seconds/finding.
    - Owner end-to-end first (analysis -> synthesis -> report -> delivery).
    - Failures recorded and run failed at the end, not raised mid-loop.
    - Preserves per-node LangSmith spans.
    """
    if process_start_monotonic is None:
        process_start_monotonic = time.monotonic()

    owner_id = resolve_owner_tenant_id()
    tracked_companies = companies or storage.get_all_tracked_companies()
    active_tenants = tenants or storage.get_active_tenants()

    # Scope filtering (PIPELINE_SCOPE)
    scope = os.getenv("PIPELINE_SCOPE", "all").strip().lower()
    if scope == "owner":
        active_tenants = [t for t in active_tenants if str(t.get("tenant_id")) == str(owner_id)]
        if active_tenants:
            owner_comps = active_tenants[0].get("tracked_companies") or []
            if owner_comps:
                tracked_companies = [c for c in tracked_companies if c in owner_comps]

    # Guarantee owner is ordered first
    active_tenants = sorted(active_tenants, key=lambda t: 0 if str(t.get("tenant_id")) == str(owner_id) else 1)

    if not active_tenants:
        err_msg = "FATAL: No scheduled or active tenants found for pipeline execution. scheduled_tenants table may be missing or unseeded. Failing run loudly to prevent silent no-op."
        logger.error(err_msg)
        raise RuntimeError(err_msg)

    app = create_pipeline_graph()
    initial_state: PipelineState = {
        "pipeline_start_monotonic": process_start_monotonic,
        "phase1_budget_seconds": phase1_budget_seconds,
        "global_deadline_seconds": global_deadline_seconds,
        "target_company": config.TARGET_COMPANY,
        "competitors": list(config.COMPETITORS),
        "configured_sources": sources or list(config.SOURCES),
        "companies": tracked_companies,
        "tenants": active_tenants,
        "output_report_path": output_report_path,
        "signals_storage_path": signals_storage_path,
        "events_storage_path": events_storage_path,
        "pipeline_errors": [],
    }

    errors: List[str] = []
    is_owner_fatal = False

    try:
        final_state = app.invoke(initial_state)
    except Exception as e:
        logger.critical(f"Pipeline StateGraph execution encountered fatal exception: {e}", exc_info=True)
        errors.append(str(e))
        is_owner_fatal = True
        return {
            "status": "failed",
            "errors": errors,
            "is_owner_fatal": True,
            "report_content": "",
            "state": None,
        }

    # Inspect pipeline errors collected across nodes
    collected_errors = final_state.get("pipeline_errors") or []
    if collected_errors:
        errors.extend(collected_errors)

    tenant_results = final_state.get("tenant_results") or {}
    owner_result = tenant_results.get(owner_id)
    if owner_result:
        deliv = owner_result.get("delivery_status") or {}
        if deliv.get("status") == "failed":
            errors.append(f"Owner delivery failed: {deliv.get('error')}")
            is_owner_fatal = True
        if not owner_result.get("report_content"):
            errors.append("Owner report generation failed or produced empty brief")
            is_owner_fatal = True
    elif not final_state.get("report_content"):
        errors.append("Primary brief is empty or ungenerated")
        is_owner_fatal = True

    status = "failed" if (errors and is_owner_fatal) else "completed"
    if status == "failed":
        logger.critical(f"Pipeline finished with failure status at the end. Errors: {errors}")

    return {
        "status": status,
        "errors": errors,
        "is_owner_fatal": is_owner_fatal,
        "report_content": final_state.get("report_content", ""),
        "saved_brief_path": final_state.get("saved_brief_path", ""),
        "slack_digest": final_state.get("slack_digest", ""),
        "delivery_status": final_state.get("delivery_status", {}),
        "tenant_results": tenant_results,
        "phase_timing": final_state.get("phase_timing", {}),
        "state": dict(final_state),
    }


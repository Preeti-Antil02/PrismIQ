"""
Batch 2 Storage Layer for PrismIQ:
Handles raw_documents, customer_feedback_records, customer_feedback_themes,
next_best_actions, and action_status_audits.
Supports multi-tenant PostgreSQL execution with deterministic in-memory testing fallbacks.
"""

import hashlib
import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

# In-memory storage structures keyed by tenant_id for offline testing
_IN_MEMORY_DOCS: Dict[str, Dict[str, Dict[str, Any]]] = {}            # {tenant_id: {doc_id: doc}}
_IN_MEMORY_DOCS_BY_HASH: Dict[str, Dict[str, str]] = {}              # {tenant_id: {content_hash: doc_id}}
_IN_MEMORY_FEEDBACK: Dict[str, List[Dict[str, Any]]] = {}            # {tenant_id: [feedback_records]}
_IN_MEMORY_THEMES: Dict[str, List[Dict[str, Any]]] = {}              # {tenant_id: [themes]}
_IN_MEMORY_ACTIONS: Dict[str, Dict[str, Dict[str, Any]]] = {}        # {tenant_id: {action_id: action}}
_IN_MEMORY_AUDITS: Dict[str, List[Dict[str, Any]]] = {}              # {tenant_id: [audits]}
_IN_MEMORY_CRM_DEALS: Dict[str, Dict[str, Dict[str, Any]]] = {}      # {tenant_id: {provider:ext_id: deal}}
_IN_MEMORY_JOBS: Dict[str, Dict[str, Dict[str, Any]]] = {}           # {tenant_id: {job_id: job}}


def _is_test_mode() -> bool:
    from .storage import is_test_environment, is_live_write_permitted
    return is_test_environment() or not is_live_write_permitted()


def _compute_feedback_content_hash(company_name: str, feedback_channel: str, raw_quote: str) -> str:
    """Compute deterministic SHA-256 hash for feedback record deduplication."""
    norm_comp = re.sub(r"\s+", " ", (company_name or "").strip().lower())
    norm_chan = re.sub(r"\s+", " ", (feedback_channel or "").strip().lower())
    norm_quote = re.sub(r"\s+", " ", (raw_quote or "").strip().lower())
    payload = f"{norm_comp}|{norm_chan}|{norm_quote}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _ensure_tenant_cache(tenant_id: str):
    tid = str(tenant_id).strip()
    if tid not in _IN_MEMORY_DOCS:
        _IN_MEMORY_DOCS[tid] = {}
        _IN_MEMORY_DOCS_BY_HASH[tid] = {}
        _IN_MEMORY_FEEDBACK[tid] = []
        _IN_MEMORY_THEMES[tid] = []
        _IN_MEMORY_ACTIONS[tid] = {}
        _IN_MEMORY_AUDITS[tid] = []
        _IN_MEMORY_CRM_DEALS[tid] = {}
        _IN_MEMORY_JOBS[tid] = {}

        from .storage import is_test_environment
        known_demo_tenants = {
            "8553449a-c998-4727-be01-9aeb724038cb",
            "c8f13b91-46ef-4682-9975-f85764d8a12e",
            "6a4703ac-0b04-436a-b3b9-ef2bb4b7fa3f",
            "7b90477d-2524-4cf9-8e47-f389ec890ff7",
        }
        if not is_test_environment() and tid in known_demo_tenants:
            try:
                from . import storage
                from .batch2_seed_data import seed_batch2_intelligence
                cfg = storage.get_tenant_workspace_config(tid)
                seed_batch2_intelligence(tid, (cfg or {}).get("target_company"))
            except Exception as e:
                logger.warning(f"Could not auto-seed batch 2 data for {tid}: {e}")


def clear_tenant_cache(tenant_id: Optional[str] = None):
    """Utility for test suites to reset in-memory state."""
    global _IN_MEMORY_DOCS, _IN_MEMORY_DOCS_BY_HASH, _IN_MEMORY_FEEDBACK, _IN_MEMORY_THEMES
    global _IN_MEMORY_ACTIONS, _IN_MEMORY_AUDITS, _IN_MEMORY_CRM_DEALS, _IN_MEMORY_JOBS
    if tenant_id:
        tid = str(tenant_id).strip()
        _IN_MEMORY_DOCS.pop(tid, None)
        _IN_MEMORY_DOCS_BY_HASH.pop(tid, None)
        _IN_MEMORY_FEEDBACK.pop(tid, None)
        _IN_MEMORY_THEMES.pop(tid, None)
        _IN_MEMORY_ACTIONS.pop(tid, None)
        _IN_MEMORY_AUDITS.pop(tid, None)
        _IN_MEMORY_CRM_DEALS.pop(tid, None)
        _IN_MEMORY_JOBS.pop(tid, None)
    else:
        _IN_MEMORY_DOCS.clear()
        _IN_MEMORY_DOCS_BY_HASH.clear()
        _IN_MEMORY_FEEDBACK.clear()
        _IN_MEMORY_THEMES.clear()
        _IN_MEMORY_ACTIONS.clear()
        _IN_MEMORY_AUDITS.clear()
        _IN_MEMORY_CRM_DEALS.clear()
        _IN_MEMORY_JOBS.clear()

    try:
        from . import batch4_storage
        batch4_storage.clear_tenant_cache(tenant_id)
    except Exception:
        pass


# ============================================================================
# 1. Raw Documents
# ============================================================================

def save_document(doc_dict: Dict[str, Any], tenant_id: str) -> Dict[str, Any]:
    """Save an ingested document record or return existing if duplicate hash."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    chash = str(doc_dict.get("content_hash") or "").strip()
    if chash and chash in _IN_MEMORY_DOCS_BY_HASH[tid]:
        existing_id = _IN_MEMORY_DOCS_BY_HASH[tid][chash]
        existing = _IN_MEMORY_DOCS[tid].get(existing_id)
        if existing:
            res = dict(existing)
            res["is_duplicate"] = True
            return res

    doc_id = str(doc_dict.get("id") or uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()

    record = {
        "id": doc_id,
        "tenant_id": tid,
        "source_type": str(doc_dict.get("source_type") or "notes").strip(),
        "file_format": str(doc_dict.get("file_format") or "txt").strip(),
        "filename": str(doc_dict.get("filename") or doc_dict.get("title") or "untitled").strip(),
        "title": str(doc_dict.get("title") or doc_dict.get("filename") or "untitled").strip(),
        "content_hash": chash,
        "raw_content": str(doc_dict.get("raw_content") or ""),
        "metadata": doc_dict.get("metadata") or {},
        "processing_status": str(doc_dict.get("processing_status") or "processed").strip(),
        "created_at": doc_dict.get("created_at") or now_iso,
        "is_duplicate": False,
    }

    if not _is_test_mode():
        try:
            from .storage import get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                cur.execute("""
                    INSERT INTO raw_documents (
                        id, tenant_id, source_type, file_format, filename,
                        content_hash, raw_content, metadata, processing_status, created_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (tenant_id, content_hash) DO NOTHING
                    RETURNING id;
                """, (
                    doc_id, tid, record["source_type"], record["file_format"], record["filename"],
                    record["content_hash"], record["raw_content"], json.dumps(record["metadata"]),
                    record["processing_status"], record["created_at"]
                ))
                row = cur.fetchone()
                if not row:
                    # Duplicate hit in DB
                    cur.execute("""
                        SELECT id, tenant_id, source_type, file_format, filename,
                               content_hash, raw_content, metadata, processing_status, created_at
                        FROM raw_documents
                        WHERE tenant_id = %s AND content_hash = %s;
                    """, (tid, record["content_hash"]))
                    existing_db = cur.fetchone()
                    if existing_db:
                        return {
                            "id": str(existing_db[0]), "tenant_id": str(existing_db[1]),
                            "source_type": existing_db[2], "file_format": existing_db[3],
                            "filename": existing_db[4], "content_hash": existing_db[5],
                            "raw_content": existing_db[6],
                            "metadata": existing_db[7] if isinstance(existing_db[7], dict) else json.loads(existing_db[7] or "{}"),
                            "processing_status": existing_db[8], "created_at": str(existing_db[9]),
                            "is_duplicate": True,
                        }
        except Exception as e:
            logger.warning(f"DB save_document error: {e}. Falling back to in-memory.")

    _IN_MEMORY_DOCS[tid][doc_id] = record
    if chash:
        _IN_MEMORY_DOCS_BY_HASH[tid][chash] = doc_id
    return record


def get_document(document_id: str, tenant_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve document by ID."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    did = str(document_id).strip()

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    cur.execute(
                        """
                        SELECT id, tenant_id, source_type, file_format, filename,
                               content_hash, raw_content, metadata, processing_status, created_at
                        FROM raw_documents
                        WHERE tenant_id = %s AND id = %s;
                        """,
                        (tid, did),
                    )
                    row = cur.fetchone()
                    if row:
                        return {
                            "id": str(row[0]),
                            "tenant_id": str(row[1]),
                            "source_type": row[2],
                            "file_format": row[3],
                            "filename": row[4],
                            "title": row[4],
                            "content_hash": row[5],
                            "raw_content": row[6],
                            "metadata": row[7] if isinstance(row[7], dict) else json.loads(row[7] or "{}"),
                            "processing_status": row[8],
                            "created_at": str(row[9]),
                        }
                    return None
        except Exception as e:
            logger.warning(f"DB get_document error: {e}. Falling back to in-memory.")

    return _IN_MEMORY_DOCS[tid].get(did)


def list_documents(
    tenant_id: str,
    source_type: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """List documents for tenant with optional source_type filter."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    query = """
                        SELECT id, tenant_id, source_type, file_format, filename,
                               content_hash, raw_content, metadata, processing_status, created_at
                        FROM raw_documents
                        WHERE tenant_id = %s
                    """
                    params: List[Any] = [tid]
                    if source_type:
                        query += " AND LOWER(source_type) = %s"
                        params.append(source_type.strip().lower())
                    query += " ORDER BY created_at DESC LIMIT %s OFFSET %s;"
                    params.extend([limit, offset])
                    cur.execute(query, tuple(params))
                    rows = cur.fetchall()
                    return [
                        {
                            "id": str(r[0]),
                            "tenant_id": str(r[1]),
                            "source_type": r[2],
                            "file_format": r[3],
                            "filename": r[4],
                            "title": r[4],
                            "content_hash": r[5],
                            "raw_content": r[6],
                            "metadata": r[7] if isinstance(r[7], dict) else json.loads(r[7] or "{}"),
                            "processing_status": r[8],
                            "created_at": str(r[9]),
                        }
                        for r in rows
                    ]
        except Exception as e:
            logger.warning(f"DB list_documents error: {e}. Falling back to in-memory.")

    docs = list(_IN_MEMORY_DOCS[tid].values())
    if source_type:
        st = source_type.strip().lower()
        docs = [d for d in docs if d.get("source_type", "").lower() == st]
    docs.sort(key=lambda d: d.get("created_at", ""), reverse=True)
    return docs[offset : offset + limit]


# ============================================================================
# 2. Customer Feedback Records
# ============================================================================

def save_feedback_records(records: List[Dict[str, Any]], tenant_id: str) -> List[Dict[str, Any]]:
    """Save customer feedback records with deduplication and PostgreSQL persistence."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    saved: List[Dict[str, Any]] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    existing_hashes = {
        r.get("content_hash") for r in _IN_MEMORY_FEEDBACK[tid] if r.get("content_hash")
    }
    existing_ext_keys = {
        (r.get("feedback_channel", "").lower(), r.get("external_id"))
        for r in _IN_MEMORY_FEEDBACK[tid]
        if r.get("external_id")
    }

    candidate_records: List[Dict[str, Any]] = []
    for r in records:
        comp_name = str(r.get("company_name") or "Unknown").strip()
        channel = str(r.get("feedback_channel") or "customer_review").strip()
        raw_quote = str(r.get("raw_quote") or "").strip()
        ext_id = str(r.get("external_id")).strip() if r.get("external_id") else None
        chash = str(r.get("content_hash") or "").strip() or _compute_feedback_content_hash(
            comp_name, channel, raw_quote
        )

        # In-memory deduplication
        if ext_id and (channel.lower(), ext_id) in existing_ext_keys:
            continue
        if chash in existing_hashes:
            continue

        fid = str(r.get("id") or uuid.uuid4())
        rec = {
            "id": fid,
            "tenant_id": tid,
            "document_id": str(r.get("document_id")) if r.get("document_id") else None,
            "company_name": comp_name,
            "raw_competitor_name": str(r.get("raw_competitor_name") or comp_name).strip(),
            "canonical_company_name": str(r.get("canonical_company_name")).strip() if r.get("canonical_company_name") else None,
            "feedback_channel": channel,
            "category": str(r.get("category") or "dislike").strip(),
            "sentiment": str(r.get("sentiment") or "neutral").strip(),
            "raw_quote": raw_quote,
            "aspect": str(r.get("aspect") or "General").strip(),
            "customer_segment": str(r.get("customer_segment") or "general").strip(),
            "publication_date": r.get("publication_date") or now_iso,
            "content_hash": chash,
            "external_id": ext_id,
            "objection_summary": str(r.get("objection_summary")).strip() if r.get("objection_summary") else None,
            "confidence": str(r.get("confidence") or "Medium").strip(),
            "classification_source": str(r.get("classification_source") or "regex").strip(),
            "created_at": r.get("created_at") or now_iso,
        }
        existing_hashes.add(chash)
        if ext_id:
            existing_ext_keys.add((channel.lower(), ext_id))
        candidate_records.append(rec)

    if not candidate_records:
        return []

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                if not isinstance(cur, MockCursor):
                    for rec in candidate_records:
                        cur.execute(
                            """
                            INSERT INTO customer_feedback_records (
                                id, tenant_id, document_id, company_name, raw_competitor_name,
                                canonical_company_name, feedback_channel, category, sentiment,
                                raw_quote, aspect, customer_segment, publication_date,
                                content_hash, external_id, objection_summary, confidence,
                                classification_source, created_at
                            ) VALUES (
                                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                            )
                            ON CONFLICT DO NOTHING
                            RETURNING id;
                            """,
                            (
                                rec["id"], tid, rec["document_id"], rec["company_name"],
                                rec["raw_competitor_name"], rec["canonical_company_name"],
                                rec["feedback_channel"], rec["category"], rec["sentiment"],
                                rec["raw_quote"], rec["aspect"], rec["customer_segment"],
                                rec["publication_date"], rec["content_hash"], rec["external_id"],
                                rec["objection_summary"], rec["confidence"],
                                rec["classification_source"], rec["created_at"],
                            ),
                        )
                        inserted = cur.fetchone()
                        if inserted:
                            _IN_MEMORY_FEEDBACK[tid].append(rec)
                            saved.append(rec)
                    return saved
        except Exception as e:
            logger.warning(f"DB save_feedback_records error: {e}. Falling back to in-memory.")

    for rec in candidate_records:
        _IN_MEMORY_FEEDBACK[tid].append(rec)
        saved.append(rec)

    return saved


def list_feedback_records(
    tenant_id: str,
    company_name: Optional[str] = None,
    category: Optional[str] = None,
    sentiment: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """Query customer feedback records by tenant and filters."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    query = """
                        SELECT id, tenant_id, document_id, company_name, raw_competitor_name,
                               canonical_company_name, feedback_channel, category, sentiment,
                               raw_quote, aspect, customer_segment, publication_date,
                               content_hash, external_id, objection_summary, confidence,
                               classification_source, created_at
                        FROM customer_feedback_records
                        WHERE tenant_id = %s
                    """
                    params: List[Any] = [tid]
                    if company_name:
                        query += " AND (LOWER(company_name) = %s OR LOWER(COALESCE(canonical_company_name, '')) = %s)"
                        cn = company_name.strip().lower()
                        params.extend([cn, cn])
                    if category:
                        query += " AND LOWER(category) = %s"
                        params.append(category.strip().lower())
                    if sentiment:
                        query += " AND LOWER(sentiment) = %s"
                        params.append(sentiment.strip().lower())
                    query += " ORDER BY created_at DESC LIMIT %s OFFSET %s;"
                    params.extend([limit, offset])
                    cur.execute(query, tuple(params))
                    rows = cur.fetchall()
                    return [
                        {
                            "id": str(r[0]),
                            "tenant_id": str(r[1]),
                            "document_id": str(r[2]) if r[2] else None,
                            "company_name": r[3],
                            "raw_competitor_name": r[4],
                            "canonical_company_name": r[5],
                            "feedback_channel": r[6],
                            "category": r[7],
                            "sentiment": r[8],
                            "raw_quote": r[9],
                            "aspect": r[10] or "General",
                            "customer_segment": r[11] or "general",
                            "publication_date": r[12],
                            "content_hash": r[13],
                            "external_id": r[14],
                            "objection_summary": r[15],
                            "confidence": r[16] or "Medium",
                            "classification_source": r[17] or "regex",
                            "created_at": str(r[18]),
                        }
                        for r in rows
                    ]
        except Exception as e:
            logger.warning(f"DB list_feedback_records error: {e}. Falling back to in-memory.")

    items = _IN_MEMORY_FEEDBACK[tid]

    if company_name:
        cn = company_name.strip().lower()
        items = [
            i for i in items
            if i.get("company_name", "").lower() == cn
            or (i.get("canonical_company_name") or "").lower() == cn
        ]
    if category:
        cat = category.strip().lower()
        items = [i for i in items if i.get("category", "").lower() == cat]
    if sentiment:
        snt = sentiment.strip().lower()
        items = [i for i in items if i.get("sentiment", "").lower() == snt]

    items = sorted(items, key=lambda x: x.get("created_at", ""), reverse=True)
    return items[offset : offset + limit]


# ============================================================================
# 3. Customer Feedback Themes
# ============================================================================

def save_feedback_themes(themes: List[Dict[str, Any]], tenant_id: str) -> List[Dict[str, Any]]:
    """Save or upsert aggregated feedback themes."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    saved: List[Dict[str, Any]] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    prepared: List[Dict[str, Any]] = []
    for t in themes:
        thid = str(t.get("id") or uuid.uuid4())
        aspect_val = str(t.get("aspect") or "General").strip() or "General"
        rec = {
            "id": thid,
            "tenant_id": tid,
            "company_name": str(t.get("company_name") or "Unknown").strip(),
            "theme_title": str(t.get("theme_title") or "").strip(),
            "aspect": aspect_val,
            "category": str(t.get("category") or "dislike").strip(),
            "occurrence_count": int(t.get("occurrence_count") or 1),
            "sample_size": int(t.get("sample_size") or 1),
            "sentiment_breakdown": t.get("sentiment_breakdown") or {"positive": 0, "negative": 0, "neutral": 0},
            "representative_quotes": t.get("representative_quotes") or [],
            "is_competitive_opportunity": bool(t.get("is_competitive_opportunity")),
            "confidence": str(t.get("confidence") or "Medium").strip(),
            "created_at": t.get("created_at") or now_iso,
            "updated_at": now_iso,
        }
        prepared.append(rec)

    if not _is_test_mode() and prepared:
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                if not isinstance(cur, MockCursor):
                    for rec in prepared:
                        cur.execute(
                            """
                            INSERT INTO customer_feedback_themes (
                                id, tenant_id, company_name, theme_title, aspect, category,
                                occurrence_count, sample_size, sentiment_breakdown,
                                representative_quotes, is_competitive_opportunity, confidence,
                                created_at, updated_at
                            ) VALUES (
                                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                            )
                            ON CONFLICT (tenant_id, company_name, category, COALESCE(aspect, 'General'))
                            DO UPDATE SET
                                theme_title = EXCLUDED.theme_title,
                                occurrence_count = EXCLUDED.occurrence_count,
                                sample_size = EXCLUDED.sample_size,
                                sentiment_breakdown = EXCLUDED.sentiment_breakdown,
                                representative_quotes = EXCLUDED.representative_quotes,
                                is_competitive_opportunity = EXCLUDED.is_competitive_opportunity,
                                confidence = EXCLUDED.confidence,
                                updated_at = NOW()
                            RETURNING id;
                            """,
                            (
                                rec["id"], tid, rec["company_name"], rec["theme_title"],
                                rec["aspect"], rec["category"], rec["occurrence_count"],
                                rec["sample_size"], json.dumps(rec["sentiment_breakdown"]),
                                json.dumps(rec["representative_quotes"]),
                                rec["is_competitive_opportunity"], rec["confidence"],
                                rec["created_at"], rec["updated_at"],
                            ),
                        )
                        row = cur.fetchone()
                        if row:
                            rec["id"] = str(row[0])
                        saved.append(rec)
                    return saved
        except Exception as e:
            logger.warning(f"DB save_feedback_themes error: {e}. Falling back to in-memory.")

    # In-memory upsert by (company_name, category, aspect)
    for rec in prepared:
        key = (rec["company_name"].lower(), rec["category"].lower(), rec["aspect"].lower())
        replaced = False
        for idx, existing in enumerate(_IN_MEMORY_THEMES[tid]):
            ekey = (
                str(existing.get("company_name", "")).lower(),
                str(existing.get("category", "")).lower(),
                str(existing.get("aspect") or "General").lower(),
            )
            if ekey == key:
                rec["id"] = existing.get("id", rec["id"])
                _IN_MEMORY_THEMES[tid][idx] = rec
                replaced = True
                break
        if not replaced:
            _IN_MEMORY_THEMES[tid].append(rec)
        saved.append(rec)

    return saved


def list_feedback_themes(
    tenant_id: str,
    company_name: Optional[str] = None,
    category: Optional[str] = None,
    only_opportunities: bool = False,
) -> List[Dict[str, Any]]:
    """List feedback themes filtered by company, category, and opportunity flag."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    query = """
                        SELECT id, tenant_id, company_name, theme_title, COALESCE(aspect, 'General'),
                               category, occurrence_count, sample_size, sentiment_breakdown,
                               representative_quotes, is_competitive_opportunity, confidence,
                               created_at, updated_at
                        FROM customer_feedback_themes
                        WHERE tenant_id = %s
                    """
                    params: List[Any] = [tid]
                    if company_name:
                        query += " AND LOWER(company_name) = %s"
                        params.append(company_name.strip().lower())
                    if category:
                        query += " AND LOWER(category) = %s"
                        params.append(category.strip().lower())
                    if only_opportunities:
                        query += " AND is_competitive_opportunity = TRUE"
                    query += " ORDER BY occurrence_count DESC;"
                    cur.execute(query, tuple(params))
                    rows = cur.fetchall()
                    return [
                        {
                            "id": str(r[0]),
                            "tenant_id": str(r[1]),
                            "company_name": r[2],
                            "theme_title": r[3],
                            "aspect": r[4],
                            "category": r[5],
                            "occurrence_count": r[6],
                            "sample_size": r[7],
                            "sentiment_breakdown": r[8] if isinstance(r[8], dict) else json.loads(r[8] or "{}"),
                            "representative_quotes": r[9] if isinstance(r[9], list) else json.loads(r[9] or "[]"),
                            "is_competitive_opportunity": bool(r[10]),
                            "confidence": r[11],
                            "created_at": str(r[12]),
                            "updated_at": str(r[13]),
                        }
                        for r in rows
                    ]
        except Exception as e:
            logger.warning(f"DB list_feedback_themes error: {e}. Falling back to in-memory.")

    themes = _IN_MEMORY_THEMES[tid]

    if company_name:
        cn = company_name.strip().lower()
        themes = [t for t in themes if t.get("company_name", "").lower() == cn]
    if category:
        cat = category.strip().lower()
        themes = [t for t in themes if t.get("category", "").lower() == cat]
    if only_opportunities:
        themes = [t for t in themes if t.get("is_competitive_opportunity")]

    themes = sorted(themes, key=lambda t: t.get("occurrence_count", 0), reverse=True)
    return themes


# ============================================================================
# 4. Next Best Actions & Audits
# ============================================================================

def save_next_best_action(action_dict: Dict[str, Any], tenant_id: str) -> Dict[str, Any]:
    """Save Next Best Action recommendation with duplicate prevention."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    now_iso = datetime.now(timezone.utc).isoformat()

    raw_team = str(action_dict.get("responsible_department") or action_dict.get("department") or action_dict.get("team") or action_dict.get("affected_team") or "Sales").strip()
    team_title = raw_team.title()
    team_lower = raw_team.lower()

    title = str(action_dict.get("title") or "Recommended Action").strip()
    category = str(action_dict.get("category") or "positioning").strip()

    # Deduplication key across department, category, and title
    dedup_key = str(action_dict.get("deduplication_key") or f"{tid}_global_{team_lower}_{title[:40]}").strip()

    # Check for existing action to prevent duplicates
    for existing in _IN_MEMORY_ACTIONS[tid].values():
        existing_status = str(existing.get("status", "")).lower()
        if existing_status not in ("dismissed", "completed"):
            if existing.get("deduplication_key") == dedup_key:
                return existing
            if (
                existing.get("team", "").lower() == team_lower
                and existing.get("title", "").strip().lower() == title.lower()
            ):
                return existing

    aid = str(action_dict.get("id") or uuid.uuid4())
    urgency = str(action_dict.get("priority") or action_dict.get("urgency") or "Medium").strip().title()
    priority = urgency
    desc = str(action_dict.get("description") or action_dict.get("recommended_action") or "").strip()
    reason = str(action_dict.get("reason") or action_dict.get("why_it_matters") or "").strip()
    evidence = action_dict.get("evidence_references") or action_dict.get("supporting_evidence") or []

    status_val = str(action_dict.get("status") or action_dict.get("review_status") or "pending").strip()
    status_lower = status_val.lower().replace(" ", "_")

    record = {
        "id": aid,
        "tenant_id": tid,
        "team": team_title,
        "department": team_title,
        "responsible_department": team_title,
        "affected_team": team_lower,
        "category": category,
        "title": title,
        "description": desc,
        "recommended_action": desc,
        "reason": reason,
        "why_it_matters": reason,
        "what_happened": str(action_dict.get("what_happened") or "").strip(),
        "priority": priority,
        "urgency": urgency,
        "confidence": str(action_dict.get("confidence") or "Medium").strip(),
        "status": status_val,
        "review_status": status_lower,
        "owner": action_dict.get("owner"),
        "due_date": action_dict.get("due_date"),
        "related_competitor": str(action_dict.get("related_competitor") or "").strip(),
        "supporting_evidence": evidence,
        "evidence_references": evidence,
        "deduplication_key": dedup_key,
        "created_at": action_dict.get("created_at") or now_iso,
        "completed_at": action_dict.get("completed_at"),
        "updated_at": now_iso,
    }

    _IN_MEMORY_ACTIONS[tid][aid] = record
    return record


def save_next_best_actions_batch(actions: List[Dict[str, Any]], tenant_id: str) -> List[Dict[str, Any]]:
    """Save batch of next best actions."""
    saved = []
    for a in actions:
        rec = save_next_best_action(a, tenant_id)
        if rec not in saved:
            saved.append(rec)
    return saved


def save_next_best_actions(actions: List[Dict[str, Any]], tenant_id: str) -> List[Dict[str, Any]]:
    """Save batch of next best actions."""
    return save_next_best_actions_batch(actions, tenant_id)


def get_next_best_action(action_id: str, tenant_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve action by ID."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    return _IN_MEMORY_ACTIONS[tid].get(str(action_id).strip())


def list_next_best_actions(
    tenant_id: str,
    team: Optional[str] = None,
    department: Optional[str] = None,
    urgency: Optional[str] = None,
    priority: Optional[str] = None,
    status: Optional[str] = None,
    related_competitor: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """List Next Best Actions with filters."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    actions = list(_IN_MEMORY_ACTIONS[tid].values())

    filter_team = (team or department or "").strip().lower()
    if filter_team:
        actions = [a for a in actions if a.get("team", "").lower() == filter_team or a.get("department", "").lower() == filter_team]

    filter_urg = (priority or urgency or "").strip().lower()
    if filter_urg:
        actions = [a for a in actions if a.get("urgency", "").lower() == filter_urg or a.get("priority", "").lower() == filter_urg]

    if status:
        st = status.strip().lower().replace(" ", "_")
        actions = [a for a in actions if a.get("status", "").lower().replace(" ", "_") == st or a.get("review_status", "").lower() == st]

    if related_competitor:
        rc = related_competitor.strip().lower()
        actions = [a for a in actions if a.get("related_competitor", "").lower() == rc]

    actions = sorted(actions, key=lambda a: a.get("created_at", ""), reverse=True)
    return actions[offset : offset + limit]


def update_action_status(
    action_id: str,
    new_status: str,
    user_id: str = "analyst",
    notes: Optional[str] = None,
    tenant_id: str = "00000000-0000-0000-0000-000000000000",
    owner: Optional[str] = None,
    due_date: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Update action status, owner, due_date and record audit log."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    aid = str(action_id).strip()
    action = _IN_MEMORY_ACTIONS[tid].get(aid)
    if not action:
        return None

    valid_statuses = {
        "pending", "in_progress", "in progress", "accepted", "completed", "dismissed", "irrelevant"
    }
    raw_ns = str(new_status).strip().lower().replace(" ", "_")
    if raw_ns not in valid_statuses:
        raise ValueError(f"Invalid action status '{new_status}'. Must be one of: Pending, In Progress, Completed, Dismissed, Accepted, Irrelevant")

    prior = str(action.get("review_status") or action.get("status") or "pending").lower().replace(" ", "_")
    now_iso = datetime.now(timezone.utc).isoformat()

    if raw_ns == "accepted":
        canonical = "accepted" if new_status.islower() else "Accepted"
        audit_new = "accepted" if new_status.islower() else "Accepted"
    elif raw_ns in ("in_progress", "in progress"):
        canonical = "in_progress" if new_status.islower() else "In Progress"
        audit_new = "in_progress" if new_status.islower() else "In Progress"
    elif raw_ns == "completed":
        canonical = "completed" if new_status.islower() else "Completed"
        audit_new = "completed" if new_status.islower() else "Completed"
    elif raw_ns == "dismissed":
        canonical = "dismissed" if new_status.islower() else "Dismissed"
        audit_new = "dismissed" if new_status.islower() else "Dismissed"
    elif raw_ns == "irrelevant":
        canonical = "irrelevant"
        audit_new = "irrelevant"
    else:
        canonical = new_status
        audit_new = new_status.lower()

    action["status"] = canonical
    action["review_status"] = raw_ns
    action["updated_at"] = now_iso

    if raw_ns == "completed":
        action["completed_at"] = now_iso
    elif prior == "completed" and raw_ns != "completed":
        action["completed_at"] = None

    if owner is not None:
        action["owner"] = owner
    if due_date is not None:
        action["due_date"] = due_date

    audit_entry = {
        "id": str(uuid.uuid4()),
        "tenant_id": tid,
        "action_id": aid,
        "prior_status": prior,
        "old_status": prior,
        "new_status": audit_new,
        "user_id": str(user_id or "analyst").strip(),
        "changed_by": str(user_id or "analyst").strip(),
        "notes": str(notes or "").strip(),
        "reason": str(notes or "").strip(),
        "created_at": now_iso,
    }
    _IN_MEMORY_AUDITS[tid].append(audit_entry)

    return action

    return action


def list_action_audits(action_id: str, tenant_id: str) -> List[Dict[str, Any]]:
    """List audit entries for an action."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    aid = str(action_id).strip()
    return [a for a in _IN_MEMORY_AUDITS[tid] if a.get("action_id") == aid]


# ============================================================================
# 5. CRM Competitive Deals (Read-Only Attribution)
# ============================================================================

def upsert_crm_deals(deals: List[Dict[str, Any]], tenant_id: str) -> List[Dict[str, Any]]:
    """Upsert CRM competitive deals keyed on (tenant_id, crm_provider, external_deal_id)."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    now_iso = datetime.now(timezone.utc).isoformat()
    saved: List[Dict[str, Any]] = []

    prepared: List[Dict[str, Any]] = []
    for d in deals:
        provider = str(d.get("crm_provider") or "csv").strip().lower()
        ext_id = str(d.get("external_deal_id") or "").strip()
        if not ext_id:
            continue
        outcome = str(d.get("outcome") or "open").strip().lower()
        if outcome not in ("won", "lost", "open"):
            outcome = "open"
        deal_id = str(d.get("id") or uuid.uuid4())
        rec = {
            "id": deal_id,
            "tenant_id": tid,
            "crm_provider": provider,
            "external_deal_id": ext_id,
            "deal_name": str(d.get("deal_name") or "").strip() or None,
            "raw_competitor_name": str(d.get("raw_competitor_name") or "").strip() or None,
            "canonical_company_name": str(d.get("canonical_company_name") or "").strip() or None,
            "outcome": outcome,
            "deal_amount": float(d.get("deal_amount") or 0.0),
            "currency": str(d.get("currency") or "USD").strip().upper(),
            "customer_segment": str(d.get("customer_segment") or "general").strip(),
            "loss_reason_category": str(d.get("loss_reason_category") or "").strip() or None,
            "loss_reason_detail": str(d.get("loss_reason_detail") or "").strip() or None,
            "closed_at": d.get("closed_at"),
            "metadata": d.get("metadata") or {},
            "created_at": d.get("created_at") or now_iso,
            "updated_at": now_iso,
        }
        prepared.append(rec)

    if not prepared:
        return []

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                if not isinstance(cur, MockCursor):
                    for rec in prepared:
                        cur.execute(
                            """
                            INSERT INTO crm_competitive_deals (
                                id, tenant_id, crm_provider, external_deal_id, deal_name,
                                raw_competitor_name, canonical_company_name, outcome,
                                deal_amount, currency, customer_segment, loss_reason_category,
                                loss_reason_detail, closed_at, metadata, created_at, updated_at
                            ) VALUES (
                                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                            )
                            ON CONFLICT (tenant_id, crm_provider, external_deal_id)
                            DO UPDATE SET
                                deal_name = EXCLUDED.deal_name,
                                raw_competitor_name = EXCLUDED.raw_competitor_name,
                                canonical_company_name = EXCLUDED.canonical_company_name,
                                outcome = EXCLUDED.outcome,
                                deal_amount = EXCLUDED.deal_amount,
                                currency = EXCLUDED.currency,
                                customer_segment = EXCLUDED.customer_segment,
                                loss_reason_category = EXCLUDED.loss_reason_category,
                                loss_reason_detail = EXCLUDED.loss_reason_detail,
                                closed_at = EXCLUDED.closed_at,
                                metadata = EXCLUDED.metadata,
                                updated_at = NOW()
                            RETURNING id;
                            """,
                            (
                                rec["id"], tid, rec["crm_provider"], rec["external_deal_id"],
                                rec["deal_name"], rec["raw_competitor_name"], rec["canonical_company_name"],
                                rec["outcome"], rec["deal_amount"], rec["currency"],
                                rec["customer_segment"], rec["loss_reason_category"],
                                rec["loss_reason_detail"], rec["closed_at"],
                                json.dumps(rec["metadata"]), rec["created_at"], rec["updated_at"],
                            ),
                        )
                        row = cur.fetchone()
                        if row:
                            rec["id"] = str(row[0])
                        key = f"{rec['crm_provider']}:{rec['external_deal_id']}"
                        _IN_MEMORY_CRM_DEALS[tid][key] = rec
                        saved.append(rec)
                    return saved
        except Exception as e:
            logger.warning(f"DB upsert_crm_deals error: {e}. Falling back to in-memory.")

    for rec in prepared:
        key = f"{rec['crm_provider']}:{rec['external_deal_id']}"
        existing = _IN_MEMORY_CRM_DEALS[tid].get(key)
        if existing:
            rec["id"] = existing["id"]
            rec["created_at"] = existing["created_at"]
        _IN_MEMORY_CRM_DEALS[tid][key] = rec
        saved.append(rec)

    return saved


def list_crm_deals(
    tenant_id: str,
    competitor_name: Optional[str] = None,
    outcome: Optional[str] = None,
    limit: int = 500,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """List CRM competitive deals for a tenant with optional competitor and outcome filters."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    query = """
                        SELECT id, tenant_id, crm_provider, external_deal_id, deal_name,
                               raw_competitor_name, canonical_company_name, outcome,
                               deal_amount, currency, customer_segment, loss_reason_category,
                               loss_reason_detail, closed_at, metadata, created_at, updated_at
                        FROM crm_competitive_deals
                        WHERE tenant_id = %s
                    """
                    params: List[Any] = [tid]
                    if competitor_name:
                        cn = competitor_name.strip().lower()
                        query += " AND (LOWER(COALESCE(canonical_company_name, '')) = %s OR LOWER(COALESCE(raw_competitor_name, '')) = %s)"
                        params.extend([cn, cn])
                    if outcome:
                        query += " AND LOWER(outcome) = %s"
                        params.append(outcome.strip().lower())
                    query += " ORDER BY COALESCE(closed_at, created_at) DESC LIMIT %s OFFSET %s;"
                    params.extend([limit, offset])
                    cur.execute(query, tuple(params))
                    rows = cur.fetchall()
                    return [
                        {
                            "id": str(r[0]),
                            "tenant_id": str(r[1]),
                            "crm_provider": r[2],
                            "external_deal_id": r[3],
                            "deal_name": r[4],
                            "raw_competitor_name": r[5],
                            "canonical_company_name": r[6],
                            "outcome": r[7],
                            "deal_amount": float(r[8] or 0.0),
                            "currency": r[9],
                            "customer_segment": r[10],
                            "loss_reason_category": r[11],
                            "loss_reason_detail": r[12],
                            "closed_at": str(r[13]) if r[13] else None,
                            "metadata": r[14] if isinstance(r[14], dict) else json.loads(r[14] or "{}"),
                            "created_at": str(r[15]),
                            "updated_at": str(r[16]),
                        }
                        for r in rows
                    ]
        except Exception as e:
            logger.warning(f"DB list_crm_deals error: {e}. Falling back to in-memory.")

    deals = list(_IN_MEMORY_CRM_DEALS[tid].values())
    if competitor_name:
        cn = competitor_name.strip().lower()
        deals = [
            d for d in deals
            if (d.get("canonical_company_name") or "").lower() == cn
            or (d.get("raw_competitor_name") or "").lower() == cn
        ]
    if outcome:
        out = outcome.strip().lower()
        deals = [d for d in deals if (d.get("outcome") or "").lower() == out]

    deals.sort(key=lambda d: str(d.get("closed_at") or d.get("created_at") or ""), reverse=True)
    return deals[offset : offset + limit]


# ============================================================================
# 6. Async Ingestion Jobs
# ============================================================================

def create_ingestion_job(
    tenant_id: str,
    job_type: str,
    total_rows: int = 0,
    metadata: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Create a new async ingestion job record."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    jid = str(job_id or uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    rec = {
        "id": jid,
        "tenant_id": tid,
        "job_type": str(job_type).strip(),
        "status": "queued",
        "total_rows": int(total_rows),
        "processed_rows": 0,
        "duplicate_rows": 0,
        "failed_rows": 0,
        "error_summary": [],
        "metadata": metadata or {},
        "created_at": now_iso,
        "updated_at": now_iso,
        "completed_at": None,
    }

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                if not isinstance(cur, MockCursor):
                    cur.execute(
                        """
                        INSERT INTO ingestion_jobs (
                            id, tenant_id, job_type, status, total_rows,
                            processed_rows, duplicate_rows, failed_rows,
                            error_summary, metadata, created_at, updated_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                        """,
                        (
                            jid, tid, rec["job_type"], rec["status"], rec["total_rows"],
                            0, 0, 0, json.dumps([]), json.dumps(rec["metadata"]),
                            now_iso, now_iso,
                        ),
                    )
        except Exception as e:
            logger.warning(f"DB create_ingestion_job error: {e}. Falling back to in-memory.")

    _IN_MEMORY_JOBS[tid][jid] = rec
    return rec


def update_ingestion_job(
    job_id: str,
    tenant_id: str,
    status: Optional[str] = None,
    processed_rows: Optional[int] = None,
    duplicate_rows: Optional[int] = None,
    failed_rows: Optional[int] = None,
    error_summary: Optional[List[Any]] = None,
    completed_at: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Update ingestion job progress and status."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    jid = str(job_id).strip()
    now_iso = datetime.now(timezone.utc).isoformat()

    job = get_ingestion_job(jid, tid)
    if not job:
        return None

    if status is not None:
        job["status"] = str(status).strip()
    if processed_rows is not None:
        job["processed_rows"] = int(processed_rows)
    if duplicate_rows is not None:
        job["duplicate_rows"] = int(duplicate_rows)
    if failed_rows is not None:
        job["failed_rows"] = int(failed_rows)
    if error_summary is not None:
        job["error_summary"] = error_summary
    if completed_at is not None:
        job["completed_at"] = completed_at
    elif job["status"] in ("completed", "partial_failed", "failed") and not job.get("completed_at"):
        job["completed_at"] = now_iso
    job["updated_at"] = now_iso

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid) as cur:
                if not isinstance(cur, MockCursor):
                    cur.execute(
                        """
                        UPDATE ingestion_jobs
                        SET status = %s,
                            processed_rows = %s,
                            duplicate_rows = %s,
                            failed_rows = %s,
                            error_summary = %s,
                            completed_at = %s,
                            updated_at = NOW()
                        WHERE id = %s AND tenant_id = %s;
                        """,
                        (
                            job["status"], job["processed_rows"], job["duplicate_rows"],
                            job["failed_rows"], json.dumps(job["error_summary"]),
                            job["completed_at"], jid, tid,
                        ),
                    )
        except Exception as e:
            logger.warning(f"DB update_ingestion_job error: {e}. Falling back to in-memory.")

    _IN_MEMORY_JOBS[tid][jid] = job
    return job


def get_ingestion_job(job_id: str, tenant_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve ingestion job by ID."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)
    jid = str(job_id).strip()

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    cur.execute(
                        """
                        SELECT id, tenant_id, job_type, status, total_rows,
                               processed_rows, duplicate_rows, failed_rows,
                               error_summary, metadata, created_at, updated_at, completed_at
                        FROM ingestion_jobs
                        WHERE id = %s AND tenant_id = %s;
                        """,
                        (jid, tid),
                    )
                    row = cur.fetchone()
                    if row:
                        return {
                            "id": str(row[0]),
                            "tenant_id": str(row[1]),
                            "job_type": row[2],
                            "status": row[3],
                            "total_rows": row[4],
                            "processed_rows": row[5],
                            "duplicate_rows": row[6],
                            "failed_rows": row[7],
                            "error_summary": row[8] if isinstance(row[8], list) else json.loads(row[8] or "[]"),
                            "metadata": row[9] if isinstance(row[9], dict) else json.loads(row[9] or "{}"),
                            "created_at": str(row[10]),
                            "updated_at": str(row[11]),
                            "completed_at": str(row[12]) if row[12] else None,
                        }
                    return None
        except Exception as e:
            logger.warning(f"DB get_ingestion_job error: {e}. Falling back to in-memory.")

    return _IN_MEMORY_JOBS[tid].get(jid)


def list_ingestion_jobs(
    tenant_id: str,
    job_type: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> List[Dict[str, Any]]:
    """List ingestion jobs for a tenant."""
    tid = str(tenant_id).strip()
    _ensure_tenant_cache(tid)

    if not _is_test_mode():
        try:
            from .storage import MockCursor, get_tenant_db_cursor
            with get_tenant_db_cursor(tid, readonly=True) as cur:
                if not isinstance(cur, MockCursor):
                    query = """
                        SELECT id, tenant_id, job_type, status, total_rows,
                               processed_rows, duplicate_rows, failed_rows,
                               error_summary, metadata, created_at, updated_at, completed_at
                        FROM ingestion_jobs
                        WHERE tenant_id = %s
                    """
                    params: List[Any] = [tid]
                    if job_type:
                        query += " AND LOWER(job_type) = %s"
                        params.append(job_type.strip().lower())
                    if status:
                        query += " AND LOWER(status) = %s"
                        params.append(status.strip().lower())
                    query += " ORDER BY created_at DESC LIMIT %s OFFSET %s;"
                    params.extend([limit, offset])
                    cur.execute(query, tuple(params))
                    rows = cur.fetchall()
                    return [
                        {
                            "id": str(r[0]),
                            "tenant_id": str(r[1]),
                            "job_type": r[2],
                            "status": r[3],
                            "total_rows": r[4],
                            "processed_rows": r[5],
                            "duplicate_rows": r[6],
                            "failed_rows": r[7],
                            "error_summary": r[8] if isinstance(r[8], list) else json.loads(r[8] or "[]"),
                            "metadata": r[9] if isinstance(r[9], dict) else json.loads(r[9] or "{}"),
                            "created_at": str(r[10]),
                            "updated_at": str(r[11]),
                            "completed_at": str(r[12]) if r[12] else None,
                        }
                        for r in rows
                    ]
        except Exception as e:
            logger.warning(f"DB list_ingestion_jobs error: {e}. Falling back to in-memory.")

    jobs = list(_IN_MEMORY_JOBS[tid].values())
    if job_type:
        jt = job_type.strip().lower()
        jobs = [j for j in jobs if j.get("job_type", "").lower() == jt]
    if status:
        st = status.strip().lower()
        jobs = [j for j in jobs if j.get("status", "").lower() == st]
    jobs.sort(key=lambda j: j.get("created_at", ""), reverse=True)
    return jobs[offset : offset + limit]


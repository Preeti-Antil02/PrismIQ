"""
Pumble Inbound & In-App Field Intelligence Ingestion Service for PrismIQ.

Unifies:
1. In-app quick capture (`ingest_field_intel`)
2. Real-time Pumble slash-command / trigger webhook (`handle_pumble_trigger`)
3. Pumble API Addon channel polling (`sync_pumble_channel`)

All paths run synchronous PII redaction, Gemini classification (with regex fallback),
competitor entity resolution, unknown-competitor staging, and PostgreSQL persistence.
"""

import logging
import os
from typing import Any, Dict, List, Optional
import requests

from . import batch2_storage, config, storage
from .customer_voice_service import CustomerVoiceService
from .document_ingestion_service import DocumentIngestionService

logger = logging.getLogger(__name__)


def ingest_field_intel(
    tenant_id: str,
    text: str,
    competitor_name: Optional[str] = None,
    category: Optional[str] = None,
    customer_segment: str = "general",
    deal_context: Optional[str] = None,
    submitted_by: Optional[str] = None,
    source_channel: str = "in_app_field",
    external_id: Optional[str] = None,
    title: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Synchronously ingest a single sales/CSM field intelligence entry.
    """
    tid = str(tenant_id).strip()
    raw_text = str(text or "").strip()
    if len(raw_text) < 10:
        raise ValueError("Field intel text must be at least 10 characters.")

    meta: Dict[str, Any] = {
        "source_channel": source_channel,
        "customer_segment": customer_segment or "general",
    }
    if competitor_name:
        meta["company_name"] = competitor_name.strip()
    if deal_context:
        meta["deal_context"] = str(deal_context).strip()
    if submitted_by:
        meta["submitted_by"] = str(submitted_by).strip()
    if external_id:
        meta["external_id"] = external_id

    parsed_doc = DocumentIngestionService.parse_direct_text(
        raw_text=raw_text,
        title=title or f"Field Intel ({source_channel})",
        source_type="notes",
        metadata=meta,
    )
    saved_doc = batch2_storage.save_document(parsed_doc, tid)

    cv_svc = CustomerVoiceService(tid)
    res = cv_svc.ingest_single_statement(
        raw_text=parsed_doc["raw_content"],
        default_company=competitor_name,
        feedback_channel=source_channel,
        customer_segment=customer_segment or "general",
        document_id=saved_doc.get("id"),
        external_id=external_id,
        explicit_category=category,
    )

    records = res.get("records") or []
    staged = res.get("staged_candidates") or []
    return {
        "status": "duplicate" if (saved_doc.get("is_duplicate") and not records) else "success",
        "document_id": saved_doc.get("id"),
        "is_duplicate": bool(saved_doc.get("is_duplicate") and not records),
        "records": records,
        "staged_candidates": staged,
        "classification": res.get("classification"),
    }


def handle_pumble_trigger(
    tenant_id: str,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Handle real-time Pumble slash command / app trigger payload and return a
    concise Pumble-formatted confirmation response.
    """
    text = str(payload.get("text") or "").strip()
    if not text or len(text) < 10:
        return {
            "status": "ignored",
            "text": "PrismIQ: Please provide at least 10 characters of competitive intel (e.g. `/intel CompetitorX offered 30% discount on renewal`).",
            "records": [],
            "staged_candidates": [],
        }

    channel_id = str(payload.get("channel_id") or payload.get("channelId") or "default").strip()
    message_id = str(
        payload.get("message_id")
        or payload.get("messageId")
        or payload.get("trigger_id")
        or payload.get("triggerId")
        or ""
    ).strip()
    user_name = str(payload.get("user_name") or payload.get("userName") or payload.get("user_id") or "").strip()
    competitor_name = str(payload.get("competitor_name") or "").strip() or None
    ext_id = f"pumble:{channel_id}:{message_id}" if message_id else None

    result = ingest_field_intel(
        tenant_id=tenant_id,
        text=text,
        competitor_name=competitor_name,
        submitted_by=user_name or None,
        source_channel="pumble_field",
        external_id=ext_id,
        title=f"Pumble Intel ({channel_id})",
    )

    records = result.get("records") or []
    staged = result.get("staged_candidates") or []
    if result.get("is_duplicate") or not records:
        return {
            "status": "duplicate",
            "text": "PrismIQ: This competitive intel entry was already captured.",
            "records": [],
            "staged_candidates": staged,
        }

    first = records[0]
    comp = first.get("company_name", "Unknown")
    cat = first.get("category", "dislike")
    aspect = first.get("aspect", "General")
    staged_note = f" | Staged new emerging competitor: **{staged[0]['company_name']}**" if staged else ""

    return {
        "status": "success",
        "text": f"PrismIQ captured intel for **{comp}** (`{cat}` / `{aspect}`).{staged_note}",
        "records": records,
        "staged_candidates": staged,
        "classification": result.get("classification"),
    }


def sync_pumble_channel(
    tenant_id: str,
    limit: int = 50,
    channel_id: Optional[str] = None,
    api_key: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Poll an opted-in Pumble channel using Pumble's API Addon `ApiKey` header
    and ingest new competitive intelligence messages with deduplication.
    """
    tid = str(tenant_id).strip()
    cfg = storage.get_tenant_delivery_config(tid) or {}
    target_channel = (channel_id or cfg.get("pumble_channel_id") or "").strip()

    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    resolved_key = (api_key or cfg.get("pumble_api_key_encrypted") or "").strip()
    if not resolved_key and tid == str(owner_id):
        resolved_key = (getattr(config, "PUMBLE_API_KEY", "") or "").strip()

    if not target_channel or not resolved_key:
        return {
            "status": "skipped",
            "reason": "Pumble channel_id or api_key not configured",
            "fetched": 0,
            "ingested": 0,
            "duplicates": 0,
            "skipped": 0,
            "staged_candidates": [],
        }

    base_url = getattr(config, "PUMBLE_API_BASE_URL", "https://api.pumble.com").rstrip("/")
    url = f"{base_url}/v1/channels/{target_channel}/messages"
    timeout = float(getattr(config, "PUMBLE_POLL_TIMEOUT_SECONDS", 10.0))

    try:
        resp = requests.get(
            url,
            headers={"ApiKey": resolved_key, "Accept": "application/json"},
            params={"limit": max(1, min(100, int(limit)))},
            timeout=timeout,
        )
        if resp.status_code != 200:
            logger.warning(f"Pumble channel sync HTTP {resp.status_code} for tenant {tid}: {resp.text[:200]}")
            return {
                "status": "failed",
                "error": f"HTTP {resp.status_code}",
                "fetched": 0,
                "ingested": 0,
                "duplicates": 0,
                "skipped": 0,
                "staged_candidates": [],
            }
        data = resp.json()
    except Exception as e:
        logger.warning(f"Pumble channel sync error for tenant {tid}: {e}")
        return {
            "status": "failed",
            "error": str(e),
            "fetched": 0,
            "ingested": 0,
            "duplicates": 0,
            "skipped": 0,
            "staged_candidates": [],
        }

    messages = data if isinstance(data, list) else (data.get("messages") or data.get("items") or [])
    ingested = 0
    duplicates = 0
    skipped = 0
    staged_all: List[Dict[str, Any]] = []

    for msg in messages:
        if not isinstance(msg, dict):
            skipped += 1
            continue
        if msg.get("isBot") or msg.get("bot_id") or msg.get("subtype") in ("bot_message", "system"):
            skipped += 1
            continue

        msg_text = str(msg.get("text") or "").strip()
        msg_id = str(msg.get("id") or msg.get("messageId") or msg.get("ts") or "").strip()
        if len(msg_text) < 10 or not msg_id:
            skipped += 1
            continue

        ext_id = f"pumble:{target_channel}:{msg_id}"
        res = ingest_field_intel(
            tenant_id=tid,
            text=msg_text,
            submitted_by=str(msg.get("authorId") or msg.get("userName") or "").strip() or None,
            source_channel="pumble_field",
            external_id=ext_id,
            title=f"Pumble Channel {target_channel}",
        )
        if res.get("records"):
            ingested += len(res["records"])
            staged_all.extend(res.get("staged_candidates") or [])
        else:
            duplicates += 1

    return {
        "status": "success",
        "fetched": len(messages),
        "ingested": ingested,
        "duplicates": duplicates,
        "skipped": skipped,
        "staged_candidates": staged_all,
    }

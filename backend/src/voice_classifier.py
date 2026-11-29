"""
Provider-Agnostic Customer Voice Classifier for PrismIQ.

Supports:
- GeminiClassificationProvider (dedicated API key & model, decoupled from analysis_agent)
- RegexFallbackProvider (deterministic zero-network fallback on 429, timeout, or offline)
- Synchronous single-item classification and batched chunk classification
"""

from abc import ABC, abstractmethod
import json
import logging
import os
import re
from typing import Any, Dict, List, Optional, Tuple
import requests

from . import config

logger = logging.getLogger(__name__)

GEMINI_CHAT_COMPLETIONS_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"

CANONICAL_CATEGORIES = (
    "love",
    "dislike",
    "feature_request",
    "product_complaint",
    "pricing_complaint",
    "onboarding_issue",
    "reason_for_switching",
    "reason_for_choosing_competitor",
)

STANDARD_ASPECTS = (
    "Pricing & Packaging",
    "Product Capability & Features",
    "Onboarding & Time-to-Value",
    "Integrations & API",
    "Reliability, Performance & Security",
    "Support & Account Management",
    "UX & Ease of Use",
)

VALID_SENTIMENTS = ("positive", "negative", "neutral")
VALID_CONFIDENCES = ("High", "Medium", "Low")

_ASPECT_REGEX_PATTERNS: Dict[str, List[str]] = {
    "Support & Account Management": [r"support", r"ticket", r"agent", r"helpdesk", r"sla", r"respons", r"unhelp", r"service"],
    "Pricing & Packaging": [r"pric", r"cost", r"expens", r"bill", r"tier", r"fee", r"subscri", r"contract", r"renew", r"charge", r"rate"],
    "Onboarding & Time-to-Value": [r"onboard", r"setup", r"deploy", r"install", r"configur", r"learn", r"document", r"ramp"],
    "Integrations & API": [r"api", r"webhook", r"sso", r"saml", r"oauth", r"slack", r"pumble", r"salesforce", r"hubspot", r"connector", r"integrat"],
    "UX & Ease of Use": [r"\bui\b", r"\bux\b", r"design", r"navigat", r"confus", r"clunky", r"modern", r"intuitiv", r"dashboard"],
    "Product Capability & Features": [r"report", r"analytic", r"metric", r"export", r"chart", r"visual", r"audit", r"feature", r"capability"],
    "Reliability, Performance & Security": [r"bug", r"crash", r"slow", r"down", r"outage", r"latency", r"drop", r"fail", r"error", r"stuck", r"glitch", r"security", r"soc2", r"compliance"],
}


def _summarize_objection(text: str, max_len: int = 200) -> str:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 3].rstrip() + "..."


def _detect_competitors_in_text(
    text: str,
    default_company: Optional[str] = None,
    tracked_companies: Optional[List[str]] = None,
) -> List[str]:
    found: List[str] = []
    if default_company and default_company.strip():
        found.append(default_company.strip())
    lower = (text or "").lower()
    found_lower = {f.lower() for f in found}
    for comp in tracked_companies or []:
        c = (comp or "").strip()
        if c and c.lower() not in found_lower and re.search(rf"\b{re.escape(c.lower())}\b", lower):
            found.append(c)
            found_lower.add(c.lower())
    return found


class ClassificationProvider(ABC):
    """Abstract provider interface for Customer Voice classification."""

    @abstractmethod
    def classify_one(
        self,
        text: str,
        default_company: Optional[str] = None,
        tracked_companies: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Classify a single customer or field statement synchronously."""

    @abstractmethod
    def classify_batch(
        self,
        items: List[Dict[str, Any]],
        tracked_companies: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        """
        Classify a list of items (`{"text": str, "default_company": Optional[str]}`)
        preserving input order.
        """


class RegexFallbackProvider(ClassificationProvider):
    """Deterministic regex/keyword classifier used as offline and error fallback."""

    @classmethod
    def classify_statement_tuple(cls, text: str) -> Tuple[str, str, str]:
        raw = (text or "").strip()
        lower = raw.lower()

        detected_aspect = "General"
        for aspect, patterns in _ASPECT_REGEX_PATTERNS.items():
            if any(re.search(pat, lower) for pat in patterns):
                detected_aspect = aspect
                break

        if re.search(r"\b(switch(ed|ing)? to|left for|chose|choose|migrat(ed|ing)? to|moved to|picked)\b", lower):
            if any(w in lower for w in ["chose", "choose", "picked", "selected"]):
                return "reason_for_choosing_competitor", "positive", detected_aspect
            return "reason_for_switching", "negative", detected_aspect

        if detected_aspect == "Pricing & Packaging" and any(
            w in lower for w in ["hike", "steep", "hidden", "overcharg", "unreasonable", "greedy", "ridiculous", "not worth", "expensive", "costly", "jumped"]
        ):
            return "pricing_complaint", "negative", detected_aspect

        if detected_aspect == "Onboarding & Time-to-Value" and any(
            w in lower for w in ["steep", "difficult", "delay", "weeks", "months", "nightmare", "struggl", "headache", "confusing", "hard to set up"]
        ):
            return "onboarding_issue", "negative", detected_aspect

        if any(re.search(pat, lower) for pat in [
            r"\bwish\b", r"\bfeature request\b", r"\bwould love if\b", r"\bplease add\b",
            r"\bmissing\b", r"\bneed support for\b", r"\blacks?\b", r"\bhope they add\b",
        ]):
            return "feature_request", "neutral", detected_aspect

        if detected_aspect == "Reliability, Performance & Security" or any(
            w in lower for w in ["fail", "broken", "terrible", "awful", "sucks", "disappoint", "horrible", "unusable", "unreliable"]
        ):
            return "product_complaint", "negative", detected_aspect

        positive_patterns = [
            r"\blove\b", r"\bgreat\b", r"\bexcellent\b", r"\bbest\b", r"\bfantastic\b",
            r"\bamazing\b", r"\bsmooth\b", r"\bintuitiv", r"(?<!un)helpful\b", r"\bsuperb\b",
        ]
        negative_patterns = [
            r"\bhate\b", r"\bbad\b", r"\bdislike\b", r"\bannoying\b", r"\bpoor\b",
            r"\bfrustrat", r"\bsubpar\b", r"\bmediocre\b", r"\bunhelpful\b", r"\bunresponsive\b", r"\bslow\b",
        ]

        pos_score = sum(1 for pat in positive_patterns if re.search(pat, lower))
        neg_score = sum(1 for pat in negative_patterns if re.search(pat, lower))

        if pos_score > neg_score:
            return "love", "positive", detected_aspect
        if neg_score > pos_score:
            return "dislike", "negative", detected_aspect

        if detected_aspect == "Pricing & Packaging":
            return "pricing_complaint", "negative", detected_aspect
        return "dislike", "negative", detected_aspect

    def classify_one(
        self,
        text: str,
        default_company: Optional[str] = None,
        tracked_companies: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        category, sentiment, aspect = self.classify_statement_tuple(text)
        competitors = _detect_competitors_in_text(text, default_company, tracked_companies)
        return {
            "competitors_mentioned": competitors,
            "category": category,
            "aspect": aspect,
            "sentiment": sentiment,
            "objection_summary": _summarize_objection(text),
            "confidence": "Medium",
            "classification_source": "regex",
        }

    def classify_batch(
        self,
        items: List[Dict[str, Any]],
        tracked_companies: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        return [
            self.classify_one(
                text=str(it.get("text") or ""),
                default_company=it.get("default_company"),
                tracked_companies=tracked_companies,
            )
            for it in items
        ]


class GeminiClassificationProvider(ClassificationProvider):
    """
    Dedicated Gemini classifier for Customer Voice & Field Intel.
    Falls back automatically to RegexFallbackProvider on any API error or invalid output.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        batch_size: Optional[int] = None,
        timeout_seconds: Optional[float] = None,
        fallback: Optional[RegexFallbackProvider] = None,
    ):
        self.api_key = (
            api_key
            if api_key is not None
            else (os.getenv("CUSTOMER_VOICE_GEMINI_API_KEY") or os.getenv("GEMINI_API_KEY") or config.CUSTOMER_VOICE_GEMINI_API_KEY)
        ).strip()
        self.model = (
            model
            if model is not None
            else (os.getenv("CUSTOMER_VOICE_GEMINI_MODEL") or config.CUSTOMER_VOICE_GEMINI_MODEL)
        ).strip()
        self.batch_size = max(1, min(50, int(batch_size or config.CUSTOMER_VOICE_BATCH_SIZE)))
        self.timeout_seconds = float(timeout_seconds or config.CUSTOMER_VOICE_TIMEOUT_SECONDS)
        self.fallback = fallback or RegexFallbackProvider()

    def classify_one(
        self,
        text: str,
        default_company: Optional[str] = None,
        tracked_companies: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        results = self.classify_batch(
            [{"text": text, "default_company": default_company}],
            tracked_companies=tracked_companies,
        )
        return results[0]

    def classify_batch(
        self,
        items: List[Dict[str, Any]],
        tracked_companies: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        if not items:
            return []

        if not self.api_key:
            logger.info("Customer Voice Gemini API key not configured; using RegexFallbackProvider.")
            return self.fallback.classify_batch(items, tracked_companies=tracked_companies)

        all_results: List[Dict[str, Any]] = []
        for start in range(0, len(items), self.batch_size):
            chunk = items[start : start + self.batch_size]
            try:
                chunk_results = self._classify_chunk_with_gemini(chunk, tracked_companies=tracked_companies)
                all_results.extend(chunk_results)
            except Exception as e:
                logger.warning(f"Gemini Customer Voice batch failed ({e}); falling back to RegexFallbackProvider.")
                all_results.extend(self.fallback.classify_batch(chunk, tracked_companies=tracked_companies))
        return all_results

    def _classify_chunk_with_gemini(
        self,
        chunk: List[Dict[str, Any]],
        tracked_companies: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        tracked_str = ", ".join(tracked_companies) if tracked_companies else "None provided"
        numbered_items = [
            {
                "index": idx,
                "default_company": it.get("default_company") or "",
                "text": str(it.get("text") or ""),
            }
            for idx, it in enumerate(chunk)
        ]

        system_prompt = (
            "You are a competitive intelligence classifier. Classify each customer or sales field quote "
            "into strict JSON.\n"
            f"Allowed categories: {list(CANONICAL_CATEGORIES)}\n"
            f"Allowed aspects: {list(STANDARD_ASPECTS)} or 'General'\n"
            f"Allowed sentiments: {list(VALID_SENTIMENTS)}\n"
            f"Allowed confidence: {list(VALID_CONFIDENCES)}\n"
            f"Known tracked companies: {tracked_str}\n"
            "Return ONLY a JSON object: {\"results\": [{\"index\": int, \"competitors_mentioned\": [str], "
            "\"category\": str, \"aspect\": str, \"sentiment\": str, \"objection_summary\": str, "
            "\"confidence\": str}]}. Keep objection_summary under 200 characters."
        )

        payload = {
            "model": self.model,
            "temperature": 0.1,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps({"items": numbered_items})},
            ],
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        resp = requests.post(
            GEMINI_CHAT_COMPLETIONS_URL,
            json=payload,
            headers=headers,
            timeout=self.timeout_seconds,
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Gemini HTTP {resp.status_code}: {resp.text[:200]}")

        body = resp.json()
        raw_content = body["choices"][0]["message"]["content"]
        parsed = json.loads(raw_content)
        raw_list = parsed.get("results")
        if not isinstance(raw_list, list):
            raise ValueError("Gemini response missing 'results' list")

        by_index: Dict[int, Dict[str, Any]] = {}
        for entry in raw_list:
            if isinstance(entry, dict) and isinstance(entry.get("index"), int):
                by_index[entry["index"]] = entry

        normalized: List[Dict[str, Any]] = []
        for idx, item in enumerate(chunk):
            entry = by_index.get(idx)
            if not entry:
                normalized.append(
                    self.fallback.classify_one(
                        str(item.get("text") or ""),
                        default_company=item.get("default_company"),
                        tracked_companies=tracked_companies,
                    )
                )
                continue
            normalized.append(self._normalize_entry(entry, item, tracked_companies))
        return normalized

    def _normalize_entry(
        self,
        entry: Dict[str, Any],
        item: Dict[str, Any],
        tracked_companies: Optional[List[str]],
    ) -> Dict[str, Any]:
        text = str(item.get("text") or "")
        default_company = item.get("default_company")

        cat = str(entry.get("category") or "").strip().lower()
        aspect = str(entry.get("aspect") or "").strip()
        sentiment = str(entry.get("sentiment") or "").strip().lower()
        confidence = str(entry.get("confidence") or "Medium").strip().title()

        if cat not in CANONICAL_CATEGORIES or sentiment not in VALID_SENTIMENTS:
            return self.fallback.classify_one(
                text, default_company=default_company, tracked_companies=tracked_companies
            )

        if aspect not in STANDARD_ASPECTS and aspect != "General":
            aspect = "General"
        if confidence not in VALID_CONFIDENCES:
            confidence = "Medium"

        raw_comps = entry.get("competitors_mentioned")
        competitors: List[str] = []
        if isinstance(raw_comps, list):
            for c in raw_comps:
                cs = str(c or "").strip()
                if cs and cs not in competitors:
                    competitors.append(cs)
        if not competitors:
            competitors = _detect_competitors_in_text(text, default_company, tracked_companies)

        summary = _summarize_objection(str(entry.get("objection_summary") or text))
        return {
            "competitors_mentioned": competitors,
            "category": cat,
            "aspect": aspect,
            "sentiment": sentiment,
            "objection_summary": summary,
            "confidence": confidence,
            "classification_source": "gemini",
        }


def get_voice_classifier(provider_name: Optional[str] = None) -> ClassificationProvider:
    """Factory returning the configured Customer Voice ClassificationProvider."""
    selected = (
        provider_name
        or os.getenv("CUSTOMER_VOICE_LLM_PROVIDER")
        or config.CUSTOMER_VOICE_LLM_PROVIDER
    ).strip().lower()
    if selected == "regex":
        return RegexFallbackProvider()
    return GeminiClassificationProvider()

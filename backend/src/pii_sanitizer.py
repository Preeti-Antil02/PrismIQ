"""
Deterministic PII and Secret Redaction Service for PrismIQ.

Scrubs emails, phone numbers, API/auth tokens, and sensitive URL query parameters
before database persistence or external LLM classification.
"""

import re
from typing import Any, Dict, List, Sequence

# Email addresses
_EMAIL_RE = re.compile(
    r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"
)

# Bearer / Authorization tokens and known API key prefixes
_SECRET_TOKEN_RE = re.compile(
    r"(?:"
    r"\bBearer\s+[A-Za-z0-9\-._~+/]+=*"
    r"|\b(?:sk|pk)_(?:live|test|proj)_[A-Za-z0-9_-]{12,}"
    r"|\bsk-[A-Za-z0-9_-]{20,}"
    r"|\bgsk_[A-Za-z0-9_-]{20,}"
    r"|\bsbp_[a-f0-9]{20,}"
    r"|\bxox[baprs]-[0-9A-Za-z-]{16,}"
    r"|\bghp_[0-9A-Za-z]{20,}"
    r"|\bglpat-[0-9A-Za-z_-]{16,}"
    r"|\bAIza[0-9A-Za-z_-]{20,}"
    r")",
    re.IGNORECASE,
)

# Sensitive URL query parameter values (preserving base URL and parameter name)
_URL_SECRET_PARAM_RE = re.compile(
    r"([?&](?:access_token|api_key|apikey|auth|key|password|passwd|secret|sig|signature|token)=)([^&\s#]+)",
    re.IGNORECASE,
)

# Phone numbers:
# Matches international (+1 415-555-0199), parenthesized ((415) 555-0199),
# or 10-digit US/standard separated formats (415-555-0199, 415.555.0199)
# while avoiding currency ($120,000), dates (2026-11-29), and semver (v1.2.3 / 1.2.3).
_PHONE_RE = re.compile(
    r"(?<![\w$.])"
    r"(?:"
    r"\+\d{1,3}[\s.-]?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{3,4}(?:[\s.-]?\d{2,4})?"
    r"|\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}"
    r"|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b"
    r")"
    r"(?!\d|%)"
)


def sanitize_text(text: str) -> Dict[str, Any]:
    """
    Deterministically redact emails, phone numbers, secrets, and sensitive URL params.
    Returns {"sanitized_text", "redactions_count", "redacted_types"}.
    """
    if not text:
        return {"sanitized_text": "", "redactions_count": 0, "redacted_types": []}

    current = str(text)
    redactions_count = 0
    redacted_types: List[str] = []

    def _apply(pattern: re.Pattern[str], replacement: str, label: str, src: str) -> str:
        nonlocal redactions_count
        matches = pattern.findall(src)
        if matches:
            redactions_count += len(matches)
            if label not in redacted_types:
                redacted_types.append(label)
            return pattern.sub(replacement, src)
        return src

    # Order matters: secrets & URL params first, then emails, then phone numbers
    current = _apply(_URL_SECRET_PARAM_RE, r"\1[REDACTED_SECRET]", "url_secret", current)
    current = _apply(_SECRET_TOKEN_RE, "[REDACTED_SECRET]", "secret_token", current)
    current = _apply(_EMAIL_RE, "[REDACTED_EMAIL]", "email", current)
    current = _apply(_PHONE_RE, "[REDACTED_PHONE]", "phone", current)

    return {
        "sanitized_text": current,
        "redactions_count": redactions_count,
        "redacted_types": redacted_types,
    }


def sanitize_record_fields(
    record: Dict[str, Any],
    text_keys: Sequence[str],
) -> Dict[str, Any]:
    """
    Return a shallow copy of `record` with each specified string field sanitized.
    """
    cleaned = dict(record)
    for key in text_keys:
        val = cleaned.get(key)
        if isinstance(val, str) and val.strip():
            cleaned[key] = sanitize_text(val)["sanitized_text"]
    return cleaned

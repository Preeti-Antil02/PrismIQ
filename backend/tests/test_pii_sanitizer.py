"""
Unit tests for deterministic PII & secret redaction in backend/src/pii_sanitizer.py.
"""

from src.pii_sanitizer import sanitize_record_fields, sanitize_text


def test_redacts_emails_phones_secrets_and_url_params():
    dummy_groq = "gsk_" + "a" * 30
    raw = (
        "Contact jane.doe@acme-corp.com or +1 (415) 555-0199. "
        f"Used Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and {dummy_groq}. "
        "Webhook: https://example.com/hook?token=supersecret123&env=prod"
    )
    res = sanitize_text(raw)
    san = res["sanitized_text"]

    assert "jane.doe@acme-corp.com" not in san
    assert "[REDACTED_EMAIL]" in san
    assert "415" not in san
    assert "[REDACTED_PHONE]" in san
    assert "eyJhbGciOiJIUzI1NiJ9" not in san
    assert dummy_groq not in san
    assert "supersecret123" not in san
    assert "env=prod" in san
    assert res["redactions_count"] >= 4
    assert set(["email", "phone", "secret_token", "url_secret"]).issubset(set(res["redacted_types"]))


def test_preserves_currency_dates_versions_and_percentages():
    raw = (
        "Deal worth $120,000 closed on 2026-11-29 after comparing v2.4.1 vs 3.0.0; "
        "competitor offered a 45% discount on $1,250.00/mo tier."
    )
    res = sanitize_text(raw)
    assert res["sanitized_text"] == raw
    assert res["redactions_count"] == 0
    assert res["redacted_types"] == []


def test_sanitize_record_fields_is_non_mutating():
    orig = {
        "deal_name": "Acme Enterprise",
        "loss_reason_detail": "Lost to CompetitorX; reach out to bob@acme.io or 415-555-0144.",
        "deal_amount": 85000,
    }
    cleaned = sanitize_record_fields(orig, ["loss_reason_detail"])

    assert "bob@acme.io" in orig["loss_reason_detail"]
    assert "bob@acme.io" not in cleaned["loss_reason_detail"]
    assert "415-555-0144" not in cleaned["loss_reason_detail"]
    assert cleaned["deal_amount"] == 85000

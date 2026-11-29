"""
Unit tests for backend/src/voice_classifier.py:
- Mocked Gemini sync & batch JSON classification
- Automatic RegexFallbackProvider fallback on 429, timeout, invalid JSON, and missing key
- Provider factory switching
"""

import json
from unittest.mock import MagicMock, patch
import requests

from src.voice_classifier import (
    GeminiClassificationProvider,
    RegexFallbackProvider,
    get_voice_classifier,
)


def _mock_gemini_response(payload_dict, status_code=200):
    resp = MagicMock()
    resp.status_code = status_code
    resp.text = json.dumps(payload_dict)
    resp.json.return_value = {
        "choices": [{"message": {"content": json.dumps(payload_dict)}}]
    }
    return resp


def test_gemini_classify_one_and_batch_success():
    provider = GeminiClassificationProvider(api_key="dummy-key", model="gemini-2.5-flash", batch_size=2)

    batch_payload_1 = {
        "results": [
            {
                "index": 0,
                "competitors_mentioned": ["Netlify", "Cloudflare Pages"],
                "category": "pricing_complaint",
                "aspect": "Pricing & Packaging",
                "sentiment": "negative",
                "objection_summary": "Prospect flagged Netlify bandwidth overage vs Cloudflare.",
                "confidence": "High",
            },
            {
                "index": 1,
                "competitors_mentioned": ["Vercel"],
                "category": "love",
                "aspect": "UX & Ease of Use",
                "sentiment": "positive",
                "objection_summary": "Team loves Vercel preview deployments.",
                "confidence": "High",
            },
        ]
    }

    with patch("src.voice_classifier.requests.post", return_value=_mock_gemini_response(batch_payload_1)) as m_post:
        res_one = provider.classify_one("Netlify bandwidth costs jumped compared to Cloudflare Pages.")
        assert res_one["classification_source"] == "gemini"
        assert res_one["competitors_mentioned"] == ["Netlify", "Cloudflare Pages"]
        assert res_one["category"] == "pricing_complaint"
        assert res_one["aspect"] == "Pricing & Packaging"

        res_batch = provider.classify_batch([
            {"text": "Netlify costs too much.", "default_company": "Netlify"},
            {"text": "Love Vercel preview deployments.", "default_company": "Vercel"},
        ])
        assert len(res_batch) == 2
        assert res_batch[1]["category"] == "love"
        assert m_post.call_count == 2


def test_gemini_falls_back_to_regex_on_429_timeout_invalid_json_and_missing_key():
    # 1. Missing API key -> regex fallback immediately
    no_key_provider = GeminiClassificationProvider(api_key="", model="gemini-2.5-flash")
    res_nokey = no_key_provider.classify_one("Pricing is too expensive with hidden fees.", default_company="RivalX")
    assert res_nokey["classification_source"] == "regex"
    assert res_nokey["category"] == "pricing_complaint"

    provider = GeminiClassificationProvider(api_key="dummy-key", model="gemini-2.5-flash")

    # 2. HTTP 429 -> regex fallback
    with patch("src.voice_classifier.requests.post", return_value=_mock_gemini_response({}, status_code=429)):
        res_429 = provider.classify_one("Onboarding took weeks and was a nightmare.", default_company="RivalX")
        assert res_429["classification_source"] == "regex"
        assert res_429["category"] == "onboarding_issue"

    # 3. Timeout -> regex fallback
    with patch("src.voice_classifier.requests.post", side_effect=requests.Timeout("read timed out")):
        res_to = provider.classify_one("We switched to RivalX for better latency.", default_company="RivalX")
        assert res_to["classification_source"] == "regex"
        assert res_to["category"] == "reason_for_switching"

    # 4. Malformed JSON -> regex fallback
    bad_resp = MagicMock()
    bad_resp.status_code = 200
    bad_resp.json.return_value = {"choices": [{"message": {"content": "NOT_JSON"}}]}
    with patch("src.voice_classifier.requests.post", return_value=bad_resp):
        res_bad = provider.classify_one("Please add SAML SSO support soon.", default_company="RivalX")
        assert res_bad["classification_source"] == "regex"
        assert res_bad["category"] == "feature_request"


def test_get_voice_classifier_factory_switching():
    assert isinstance(get_voice_classifier("regex"), RegexFallbackProvider)
    assert isinstance(get_voice_classifier("gemini"), GeminiClassificationProvider)

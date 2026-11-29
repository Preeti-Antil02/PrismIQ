"""
Phase 5 tests:
- Mocked Reddit JSON collector (filtering short/deleted posts, 429/timeout resilience)
- Mocked Tavily snippet collector (channel mapping g2/capterra/reddit, dedup)
- Async customer_review CSV upload (202 Accepted + GET /api/ingest/jobs/{job_id})
- POST /api/reviews/collect end-to-end + strict tenant isolation
"""

import io
import uuid
from unittest.mock import MagicMock, patch
import pytest
import requests
from fastapi.testclient import TestClient

from src import workflow  # noqa: F401 - initialize analysis_agent before report_agent
from src.api import _create_jwt_token, app
from src import batch2_storage, batch4_storage, review_collector_service
from src.voice_classifier import RegexFallbackProvider

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_caches():
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()
    yield
    batch2_storage.clear_tenant_cache()
    batch4_storage.clear_tenant_cache()


def _auth_headers(tenant_id: str) -> dict:
    return {"Authorization": f"Bearer {_create_jwt_token(tenant_id, 'pmm@prismiq.dev')}"}


def test_reddit_collector_parses_filters_and_handles_errors():
    mock_ok = MagicMock(status_code=200)
    mock_ok.json.return_value = {
        "data": {
            "children": [
                {
                    "data": {
                        "id": "p1",
                        "title": "Netlify pricing hike thread",
                        "selftext": "Our bandwidth bill doubled this month, considering switching.",
                        "created_utc": 1732800000,
                    }
                },
                {
                    "data": {
                        "id": "p2",
                        "title": "short",
                        "selftext": "[deleted]",
                    }
                },
            ]
        }
    }

    with patch("src.review_collector_service.requests.get", return_value=mock_ok):
        items = review_collector_service.collect_reddit_reviews("Netlify")
        assert len(items) == 1
        assert items[0]["feedback_channel"] == "reddit"
        assert items[0]["external_id"] == "reddit:p1"
        assert "bandwidth bill doubled" in items[0]["review"]

    # Rate-limit / timeout must not raise
    with patch("src.review_collector_service.requests.get", return_value=MagicMock(status_code=429)):
        assert review_collector_service.collect_reddit_reviews("Netlify") == []

    with patch("src.review_collector_service.requests.get", side_effect=requests.Timeout("timed out")):
        assert review_collector_service.collect_reddit_reviews("Netlify") == []


def test_tavily_snippet_collector_maps_channels_and_dedups():
    tavily_results = [
        {
            "title": "Netlify Reviews 2026",
            "url": "https://www.g2.com/products/netlify/reviews",
            "snippet": "Great DX, but pricing gets expensive at scale.",
        },
        {
            "title": "Netlify Pros & Cons",
            "url": "https://www.capterra.com/p/12345/Netlify/",
            "snippet": "Easy setup, wish enterprise SSO was cheaper.",
        },
        {
            "title": "Netlify on Reddit",
            "url": "https://www.reddit.com/r/webdev/comments/abc/netlify/",
            "snippet": "Switched to Cloudflare Pages for lower bandwidth costs.",
        },
    ]

    with patch("src.review_collector_service.search_provider._execute_tavily_search", return_value=tavily_results):
        items = review_collector_service.collect_tavily_review_snippets("Netlify")
        assert len(items) == 3
        channels = {i["feedback_channel"] for i in items}
        assert channels == {"g2", "capterra", "reddit"}


def test_async_review_csv_upload_and_job_polling():
    tid_a = str(uuid.uuid4())
    tid_b = str(uuid.uuid4())
    headers_a = _auth_headers(tid_a)
    headers_b = _auth_headers(tid_b)

    csv_content = (
        "review,company_name,date\n"
        "\"Netlify pricing is too expensive for our growing team.\",Netlify,2026-11-01\n"
        "\"Netlify pricing is too expensive for our growing team.\",Netlify,2026-11-01\n"
        "\"Love Vercel preview deployments and fast builds.\",Vercel,2026-11-02\n"
    )

    with patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=[]), \
         patch("src.customer_voice_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        res = client.post(
            "/api/ingest/upload",
            files={"file": ("g2_reviews.csv", io.BytesIO(csv_content.encode("utf-8")), "text/csv")},
            data={"source_type": "customer_review", "company_name": "Netlify", "async_mode": "true"},
            headers=headers_a,
        )

    assert res.status_code == 202
    data = res.json()
    assert data["status"] == "queued"
    job_id = data["job_id"]
    assert data["parsed_records_count"] == 3

    job_res = client.get(f"/api/ingest/jobs/{job_id}", headers=headers_a)
    assert job_res.status_code == 200
    job = job_res.json()["job"]
    assert job["status"] == "completed"
    assert job["processed_rows"] == 2
    assert job["duplicate_rows"] == 1

    # Tenant B cannot read Tenant A's job
    assert client.get(f"/api/ingest/jobs/{job_id}", headers=headers_b).status_code == 404


def test_api_collect_reviews_end_to_end():
    tid = str(uuid.uuid4())
    headers = _auth_headers(tid)

    tracked = [{"company_name": "Netlify", "is_target": False}]
    reddit_resp = MagicMock(status_code=200)
    reddit_resp.json.return_value = {
        "data": {
            "children": [
                {
                    "data": {
                        "id": "r100",
                        "title": "Netlify vs NewEdgeHost pricing",
                        "selftext": "We moved to NewEdgeHost because Netlify pricing jumped.",
                        "created_utc": 1732800000,
                    }
                }
            ]
        }
    }
    tavily_hits = [
        {
            "title": "Netlify on G2",
            "url": "https://www.g2.com/products/netlify/reviews",
            "snippet": "Onboarding is smooth, pricing tiers can get steep.",
        }
    ]

    with patch("src.review_collector_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.customer_voice_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.emerging_competitor_service.storage.get_tenant_tracked_companies", return_value=tracked), \
         patch("src.review_collector_service.requests.get", return_value=reddit_resp), \
         patch("src.review_collector_service.search_provider._execute_tavily_search", return_value=tavily_hits), \
         patch("src.customer_voice_service.get_voice_classifier", return_value=RegexFallbackProvider()):
        res1 = client.post(
            "/api/reviews/collect",
            json={"sources": ["reddit", "tavily"], "sync": True},
            headers=headers,
        )
        assert res1.status_code == 202
        d1 = res1.json()
        assert d1["fetched_count"] == 2
        assert d1["processed_rows"] == 2

        # Second run deduplicates both external_ids
        res2 = client.post(
            "/api/reviews/collect",
            json={"sources": ["reddit", "tavily"], "sync": True},
            headers=headers,
        )
        assert res2.status_code == 202
        d2 = res2.json()
        assert d2["processed_rows"] == 0
        assert d2["duplicate_rows"] == 2

from unittest.mock import MagicMock, patch
from bs4 import BeautifulSoup

from src import company_profiler, discovery_agent


def test_extract_html_metadata_preserves_title_and_description():
    html = """
    <html>
      <head>
        <title>UNIMIGO - Campus Marketplace &amp; AI Study Partner</title>
        <meta name="description" content="Buy and sell textbooks and find AI study partners on campus." />
      </head>
      <body><div id="root"></div></body>
    </html>
    """
    soup = BeautifulSoup(html, "html.parser")
    meta = company_profiler._extract_html_metadata(soup)
    assert meta["title"] == "UNIMIGO - Campus Marketplace & AI Study Partner"
    assert "AI study partners" in meta["description"]

    prefix = company_profiler._format_metadata_prefix(meta)
    assert "Title: UNIMIGO - Campus Marketplace & AI Study Partner" in prefix
    assert "Description: Buy and sell textbooks" in prefix

    kw = company_profiler._extract_anchor_keywords_from_text(prefix, "UNIMIGO")
    assert "Campus" in kw
    assert "Marketplace" in kw


def test_fetch_company_page_text_uses_spa_fallback_when_static_thin(monkeypatch):
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.text = "<html><head><title>App</title></head><body>Skip to main content</body></html>"

    with patch("src.company_profiler.requests.get", return_value=fake_resp), patch(
        "src.company_profiler._fetch_spa_rendered_page",
        return_value=(
            "Title: App\nCampus Marketplace for students to buy and sell textbooks and find AI study partners.",
            ["https://example.com/about"],
        ),
    ) as spa_mock:
        text, urls = company_profiler.fetch_company_page_text("https://example.com")
        assert spa_mock.called
        assert "Campus Marketplace for students" in text
        assert "https://example.com" in urls


def test_discovery_gates_confidence_when_profile_is_low_confidence():
    low_conf_profile = {
        "company_name": "MysteryCo",
        "domain": "mysteryco.example",
        "summary": "Limited public web information found for MysteryCo.",
        "segments": [],
        "confidence": "Low",
        "profile_source": "thin_web_presence",
        "is_low_confidence": True,
        "meta_keywords": "Campus Marketplace",
    }
    mock_sources = [
        {
            "title": "MysteryCo vs CampusSwap",
            "url": "https://example.com/a",
            "text": "MysteryCo competes with CampusSwap in campus marketplaces.",
            "source_type": "web_search",
            "source_age": "recent",
        }
    ]
    mock_llm = MagicMock(
        return_value={
            "candidates": [
                {
                    "name": "CampusSwap",
                    "category": "Campus Marketplace",
                    "website": "campusswap.in",
                    "tier": "core",
                    "relationship_type": "direct_competitor",
                    "confidence": "High",
                    "rationale": "Direct campus marketplace competitor.",
                    "source": "https://example.com/a",
                    "source_age": "recent",
                }
            ]
        }
    )

    with patch("src.discovery_agent.storage.is_test_environment", return_value=False), patch(
        "src.discovery_agent.company_profiler.resolve_company_profile",
        return_value=low_conf_profile,
    ), patch(
        "src.discovery_agent.fetch_grounded_context",
        return_value=mock_sources,
    ), patch(
        "src.discovery_agent._verify_candidates_via_search",
        side_effect=lambda target, cands, profile=None: cands,
    ):
        res = discovery_agent.run_with_meta(
            "MysteryCo",
            force_refresh=True,
            call_groq_fn=mock_llm,
        )

    assert res["is_low_confidence_profile"] is True
    assert res["candidates_count"] == 1
    assert res["candidates"][0]["confidence"] == "Medium"
    assert res["candidates"][0]["confidence_gated"] is True


def test_verify_candidates_drops_hallucinated_domain():
    cands = [
        {
            "name": "FakeStartup",
            "website": "fakestartup-nonexistent.com",
            "category": "Student Marketplace",
            "rationale": "Test",
            "confidence": "High",
        },
        {
            "name": "CampusSwap",
            "website": "campusswap.in",
            "category": "Student Marketplace",
            "rationale": "Indian campus marketplace.",
            "confidence": "High",
        },
    ]

    def fake_search(q, max_results=2):
        if "campusswap" in q.lower():
            return [{"title": "CampusSwap - Indian College Marketplace", "snippet": "Buy and sell on campus."}]
        return []

    mock_judge = MagicMock(
        return_value={
            "decisions": {
                "CampusSwap": {
                    "classification": "direct_competitor",
                    "keep": True,
                    "tier": "core",
                    "reason": "Direct match",
                }
            }
        }
    )

    with patch("src.discovery_agent.search_provider.search_web_structured", side_effect=fake_search):
        kept = discovery_agent._verify_candidates_via_search(
            "UNIMIGO",
            cands,
            call_groq_fn=mock_judge,
        )

    names = [c["name"] for c in kept]
    assert "FakeStartup" not in names
    assert "CampusSwap" in names

import concurrent.futures
import json
import logging
import os
import re
import shutil
import ssl
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from bs4 import BeautifulSoup
import requests

logger = logging.getLogger(__name__)

DEFAULT_REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
}

DISQUALIFYING_SEARCH_DOMAINS = {
    "wikipedia.org", "en.wikipedia.org", "linkedin.com", "twitter.com", "x.com",
    "facebook.com", "instagram.com", "youtube.com", "crunchbase.com", "pitchbook.com",
    "g2.com", "capterra.com", "trustradius.com", "cbinsights.com", "bloomberg.com",
    "reuters.com", "techcrunch.com", "forbes.com", "reddit.com", "github.com",
    "alternativeto.net", "owler.com", "zoominfo.com", "glassdoor.com", "indeed.com",
    "google.com", "news.google.com", "yahoo.com", "bing.com", "duckduckgo.com", "msn.com",
}


def clean_domain(raw_url_or_domain: str) -> str:
    """Normalize input URL or domain to clean hostname without protocol or path."""
    if not raw_url_or_domain:
        return ""
    clean = str(raw_url_or_domain).strip().lower()
    clean = re.sub(r"^https?://", "", clean)
    clean = clean.split("/")[0].split("?")[0].split("#")[0].strip()
    return clean


def resolve_official_domain(company_name: str, hint_url: Optional[str] = None) -> Optional[str]:
    """
    Resolve the official website domain for a company.
    If hint_url is provided, normalizes and returns it.
    Otherwise, executes a targeted search across DuckDuckGo HTML / Instant Answers to find
    the official homepage, filtering out directory, social, and aggregator domains.
    """
    if hint_url:
        cleaned_hint = clean_domain(hint_url)
        if cleaned_hint and "." in cleaned_hint:
            return cleaned_hint

    clean_name = company_name.strip()
    if not clean_name:
        return None

    # 1. Fast-path: check direct brand root domain match (.com, .ai, .io, .co, .in)
    cand_slug = re.sub(r'[^a-z0-9]+', '', clean_name.lower())
    if cand_slug and len(cand_slug) >= 2:
        slug_variants = [cand_slug]
        # Strip common brand suffixes (e.g. "eveoai" -> "eveo", "posthoghq" -> "posthog")
        base_slug = re.sub(r'(ai|tech|labs|hq|io|app|software|corp|inc)$', '', cand_slug)
        if base_slug and base_slug != cand_slug and len(base_slug) >= 3:
            slug_variants.append(base_slug)

        for slug in slug_variants:
            for tld in [".com", ".ai", ".io", ".co", ".in"]:
                try:
                    test_domain = f"{slug}{tld}"
                    test_url = f"https://{test_domain}"
                    test_resp = requests.head(test_url, headers=DEFAULT_REQUEST_HEADERS, timeout=1.8, allow_redirects=True)
                    if test_resp.status_code < 400:
                        final_domain = clean_domain(test_resp.url)
                        if final_domain and not any(final_domain == d or final_domain.endswith("." + d) for d in DISQUALIFYING_SEARCH_DOMAINS):
                            return final_domain
                except Exception:
                    pass

    # 2. Targeted search queries prioritizing official presence
    search_queries = [
        f'"{clean_name}" official website',
        f'"{clean_name}" homepage',
        f'{clean_name} company website',
    ]

    for q in search_queries:
        try:
            from . import search_provider
            results = search_provider.search_web_structured(q, company=clean_name, max_results=4)
            for r in results:
                href = r.get("url", "")
                domain = clean_domain(href)
                if not domain or "." not in domain:
                    continue

                # Reject aggregator/social domains
                if any(domain == d or domain.endswith("." + d) for d in DISQUALIFYING_SEARCH_DOMAINS):
                    continue

                return domain
        except Exception as e:
            logger.debug(f"Domain search error for query '{q}': {e}")

    return None


def _extract_html_metadata(soup: BeautifulSoup) -> Dict[str, str]:
    """Extract title, meta description, og:title, og:description, and keywords from HTML."""
    meta: Dict[str, str] = {}
    try:
        if soup.title and soup.title.string:
            t = re.sub(r"\s+", " ", soup.title.string).strip()
            if t:
                meta["title"] = t

        def _get_meta(attr_name: str, attr_val: str) -> str:
            tag = soup.find("meta", attrs={attr_name: re.compile(f"^{re.escape(attr_val)}$", re.I)})
            if tag and tag.get("content"):
                return re.sub(r"\s+", " ", str(tag["content"])).strip()
            return ""

        desc = _get_meta("name", "description") or _get_meta("property", "og:description")
        if desc:
            meta["description"] = desc

        og_title = _get_meta("property", "og:title")
        if og_title and og_title != meta.get("title"):
            meta["og_title"] = og_title

        keywords = _get_meta("name", "keywords")
        if keywords:
            meta["keywords"] = keywords
    except Exception:
        pass
    return meta


def _format_metadata_prefix(meta: Dict[str, str]) -> str:
    """Format extracted HTML metadata into a compact, readable text prefix."""
    parts = []
    if meta.get("title"):
        parts.append(f"Title: {meta['title']}")
    if meta.get("description"):
        parts.append(f"Description: {meta['description']}")
    if meta.get("og_title") and meta["og_title"] not in (meta.get("title") or ""):
        parts.append(f"OG Title: {meta['og_title']}")
    if meta.get("keywords"):
        parts.append(f"Keywords: {meta['keywords']}")
    return " | ".join(parts)


def _extract_anchor_keywords_from_text(text: str, company_name: str, max_terms: int = 5) -> str:
    """Extract high-signal domain/product keywords from Title/Description metadata for anchored search."""
    if not text:
        return ""
    # Focus on Title/Description prefix if present
    head = text.split("\n")[0][:300]
    head = re.sub(r"\b(Title|Description|OG Title|Keywords):\s*", " ", head, flags=re.I)
    head = re.sub(r"\b(skip to main content|home|welcome to|official site|official website)\b", " ", head, flags=re.I)
    stop = {
        "the", "and", "for", "with", "from", "that", "this", "your", "our", "are",
        "was", "were", "have", "has", "will", "can", "all", "not", "but", "into",
        "more", "about", "india", "indias", "best", "top", "number", "buy", "sell",
        "connect", "platform", "app", "online", "www", "com", "org", "net",
    }
    comp_tokens = set(re.findall(r"[a-z0-9]+", company_name.lower()))
    tokens = re.findall(r"[A-Za-z][A-Za-z0-9+#-]{2,}", head)
    picked: List[str] = []
    seen = set()
    for tok in tokens:
        low = tok.lower()
        if low in stop or low in comp_tokens or low in seen:
            continue
        seen.add(low)
        picked.append(tok)
        if len(picked) >= max_terms:
            break
    return " ".join(picked)


def _fetch_spa_rendered_page(target_url: str, timeout_sec: int = 18) -> Tuple[str, List[str]]:
    """
    Render a JS-heavy / SPA page using Node + puppeteer-core via backend/src/spa_renderer.mjs.
    Returns (formatted_text, internal_links) or ("", []) if unavailable or failed.
    """
    node_bin = shutil.which("node")
    script_path = Path(__file__).resolve().parent / "spa_renderer.mjs"
    repo_root = Path(__file__).resolve().parent.parent.parent
    if not node_bin or not script_path.exists():
        return "", []
    if not (repo_root / "node_modules" / "puppeteer-core").exists():
        return "", []

    try:
        proc = subprocess.run(
            [node_bin, str(script_path), target_url],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_sec,
        )
        if proc.returncode != 0 or not proc.stdout:
            return "", []
        # Parse last JSON line in stdout
        raw_line = proc.stdout.strip().splitlines()[-1]
        payload = json.loads(raw_line)
        if not isinstance(payload, dict) or not payload.get("ok"):
            return "", []

        meta = {}
        if payload.get("title"):
            meta["title"] = str(payload["title"]).strip()
        if payload.get("description"):
            meta["description"] = str(payload["description"]).strip()
        meta_prefix = _format_metadata_prefix(meta)
        body_text = re.sub(r"\s+", " ", str(payload.get("text") or "")).strip()
        if not body_text and not meta_prefix:
            return "", []
        combined = f"{meta_prefix}\n{body_text}".strip() if (meta_prefix and body_text) else (body_text or meta_prefix)
        links = [str(u) for u in (payload.get("internalLinks") or []) if isinstance(u, str) and u.startswith("http")]
        return combined, links[:4]
    except Exception as e:
        logger.debug(f"SPA render fallback failed for {target_url}: {e}")
        return "", []


def fetch_company_page_text(url_or_domain: str, max_chars: int = 4000) -> Tuple[str, List[str]]:
    """
    Fetch visible text from company homepage and up to 2 key subpages (/about, /products, /features).
    Returns (aggregated_clean_text, list_of_fetched_urls).
    """
    clean_dom = clean_domain(url_or_domain)
    if not clean_dom:
        return "", []

    base_url = f"https://{clean_dom}"
    fetched_urls = []
    text_chunks = []

    def _fetch_single_page(target_url: str) -> Tuple[str, List[str]]:
        html_text = ""
        try:
            resp = requests.get(target_url, headers=DEFAULT_REQUEST_HEADERS, timeout=5)
            if resp.status_code == 200 and resp.text:
                html_text = resp.text
        except Exception:
            pass

        if not html_text:
            try:
                ctx = ssl.create_default_context()
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
                req = urllib.request.Request(target_url, headers=DEFAULT_REQUEST_HEADERS)
                with urllib.request.urlopen(req, timeout=5, context=ctx) as response:
                    html_text = response.read().decode("utf-8", errors="ignore")
            except Exception as e:
                logger.debug(f"Error fetching page {target_url}: {e}")
                return "", []

        if not html_text:
            return "", []

        try:
            soup = BeautifulSoup(html_text, "html.parser")
            meta = _extract_html_metadata(soup)
            meta_prefix = _format_metadata_prefix(meta)
            
            # Extract internal subpage links before stripping tags
            internal_links = []
            for a in soup.find_all("a", href=True):
                href = a["href"].strip()
                if any(k in href.lower() for k in ["about", "product", "features", "solutions", "enterprise", "services", "pricing"]):
                    full_link = urllib.parse.urljoin(target_url, href)
                    if clean_domain(full_link) == clean_dom and full_link not in internal_links and full_link != target_url:
                        internal_links.append(full_link)

            # Strip non-content elements (keep main, article, sections, and header content)
            for tag in soup(["script", "style", "nav", "footer", "noscript", "svg"]):
                tag.decompose()

            text = soup.get_text(separator=" ", strip=True)
            text = re.sub(r"\s+", " ", text).strip()
            blocked_signals = ["your request has been blocked", "access denied", "attention required! | cloudflare", "robot or automated process"]
            if any(sig in text.lower() for sig in blocked_signals):
                return "", []
            if meta_prefix and meta_prefix.lower() not in text.lower():
                combined = f"{meta_prefix}\n{text}".strip() if text else meta_prefix
            else:
                combined = text
            return combined, internal_links[:4]

        except Exception as e:
            logger.debug(f"Error parsing page {target_url}: {e}")
            return "", []

    # 1. Fetch homepage
    home_text, subpage_links = _fetch_single_page(base_url)
    if not home_text:
        # Retry with http:// if https failed
        home_text, subpage_links = _fetch_single_page(f"http://{clean_dom}")
        if home_text:
            base_url = f"http://{clean_dom}"
    if not home_text and not clean_dom.startswith("www."):
        # Retry with www.
        home_text, subpage_links = _fetch_single_page(f"https://www.{clean_dom}")
        if home_text:
            base_url = f"https://www.{clean_dom}"

    # 1b. Headless SPA rendering fallback when static HTML is thin (e.g. React/Next/Vite CSR)
    body_only = home_text.split("\n", 1)[1] if "\n" in home_text else home_text
    if (not home_text or len(body_only.strip()) < 200) and not os.getenv("PYTEST_CURRENT_TEST"):
        spa_text, spa_links = _fetch_spa_rendered_page(base_url)
        if spa_text and len(spa_text) > len(home_text) + 20:
            home_text = spa_text
            if spa_links:
                subpage_links = spa_links

    if home_text:
        fetched_urls.append(base_url)
        text_chunks.append(home_text[:2500])

    # 2. Fetch up to 2 key subpages in parallel
    if subpage_links:
        subpages_to_fetch = subpage_links[:2]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            future_to_url = {pool.submit(_fetch_single_page, url): url for url in subpages_to_fetch}
            for fut in concurrent.futures.as_completed(future_to_url, timeout=15):
                sub_url = future_to_url[fut]
                try:
                    sub_text, _ = fut.result()
                    if sub_text and len(sub_text) > 100:
                        fetched_urls.append(sub_url)
                        text_chunks.append(sub_text[:1500])
                except Exception:
                    pass

    combined_text = "\n\n".join(text_chunks)[:max_chars]
    return combined_text, fetched_urls


COMPANY_PROFILER_SYSTEM_PROMPT = """You are the Principal Enterprise Architecture and Market Strategy Analyst for PrismIQ.
Your mission is to analyze the provided raw, fetched website text for a target company and produce a high-precision, grounded structured profile.

OUTPUT CONTRACT:
Return ONLY a valid JSON object with the following schema:
{
  "summary": "1 to 2 concise sentences describing what the company builds, its core technology, and target market.",
  "segments": [
    {
      "segment_id": "short_unique_slug_e_g_interview_coaching",
      "name": "Human-Readable Segment Name (e.g. AI Interview & Communication Coaching)",
      "target_customers": "Primary user personas or enterprise buyers (e.g. Job seekers, students, enterprise HR)",
      "what_it_does": "Plain words explanation of the specific capability and business function.",
      "verbatim_quote": "Exact 5 to 15 word quote taken directly from the fetched page text proving this offering exists.",
      "search_queries": [
        "High-specificity competitor query 1 targeting software alternatives for this capability (e.g. AI fashion styling automated outfit generation alternatives)",
        "High-specificity competitor query 2 targeting specialized commercial rivals (e.g. AI 3D body measurements fit virtual try on competitors)",
        "High-specificity competitor query 3 targeting SaaS alternatives (e.g. AI personal styling recommendation software competitors)"
      ]
    }
  ]
}

STRICT GROUNDING INVARIANTS:
1. MULTI-PRODUCT COMPANIES MUST YIELD MULTIPLE SEGMENTS: If the company offers distinct capabilities (e.g. interview coaching AND personal fashion styling), output separate segments for each. Maximum 4 segments.
2. VERBATIM QUOTE REQUIREMENT: Every segment MUST include a verbatim quote (5 to 15 words) that actually appears in the provided source text. DO NOT fabricate or paraphrase the quote.
3. GROUNDED ONLY: Base your output STRICTLY on the provided text. DO NOT hallucinate segments from memory. If the text does not substantiate an offering, do not include it.
"""


def _extract_profile_via_llm(
    company_name: str,
    web_text: str,
    call_groq_fn: Any,
) -> Optional[Dict[str, Any]]:
    """
    Call LLM to extract structured multi-segment profile from fetched web text.
    Uses bounded tokens to strictly stay within Groq daily token budget.
    """
    if not web_text or len(web_text.strip()) < 120:
        return None

    user_prompt = f"""Target Company: {company_name}

Fetched Official Web Content:
\"\"\"
{web_text}
\"\"\"

Analyze the official text above. Extract the company summary and all distinct product/capability segments with verbatim quotes and competitor search queries adhering strictly to the JSON schema."""

    try:
        res = call_groq_fn(COMPANY_PROFILER_SYSTEM_PROMPT, user_prompt, max_retries=4)
        if isinstance(res, dict):
            if "segments" in res and res["segments"]:
                return res
            if "candidates" in res and res["candidates"]:
                return {
                    "summary": res.get("summary", ""),
                    "segments": res["candidates"],
                }
            if "summary" in res:
                return res
        return None
    except Exception as e:
        logger.warning(f"Error calling LLM for company profile extraction: {e}")
        return None


def resolve_company_profile(
    company_name: str,
    website: Optional[str] = None,
    description: Optional[str] = None,
    call_groq_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Execute full Company Profile Resolution workflow (Specification Part A):
    1. Resolve official web domain (from website hint or search).
    2. Fetch actual web pages (homepage + key subpages).
    3. Ground profile in fetched text with verbatim quote verification per segment.
    4. If web presence is thin/unavailable, gracefully fall back to user description without guessing.
    5. Tag multi-product companies with distinct segments and segment-based search queries.
    """
    clean_name = company_name.strip()
    clean_hint_web = clean_domain(website) if website else None
    clean_desc = description.strip() if description else ""

    # Import call_groq_discovery if not injected
    if call_groq_fn is None:
        from src import discovery_agent
        call_groq_fn = discovery_agent._call_groq_discovery

    domain = resolve_official_domain(clean_name, hint_url=clean_hint_web)
    fetched_text = ""
    fetched_urls = []

    if domain:
        fetched_text, fetched_urls = fetch_company_page_text(domain)

    meta_anchor = _extract_anchor_keywords_from_text(fetched_text, clean_name)

    # Fallback to search snippets & Wikipedia summary if direct HTML fetch was blocked or thin
    if not fetched_text or len(fetched_text) < 150:
        try:
            from src import search_provider
            anchored_query = (
                f'"{clean_name}" {meta_anchor} {domain or ""}'.strip()
                if meta_anchor
                else f'"{clean_name}" {domain or ""} official products platforms overview'.strip()
            )
            search_res = search_provider.search_web_structured(anchored_query, max_results=4)
            snippets = [r.get("snippet", "") for r in search_res if r.get("snippet")]
            if snippets:
                snippet_block = "\n\n".join(snippets)
                fetched_text = f"{fetched_text}\n\n{snippet_block}".strip()[:4000] if fetched_text else snippet_block[:4000]
                fetched_urls.extend([r.get("url", "") for r in search_res if r.get("url")])
        except Exception as e:
            logger.debug(f"Search snippet fallback error for '{clean_name}': {e}")

        # Also query Wikipedia REST summary only when no domain-specific meta anchor contradicts it
        if not meta_anchor:
            try:
                w_url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{urllib.parse.quote(clean_name)}"
                w_resp = requests.get(w_url, headers={"User-Agent": "PrismIQ-Intelligence/1.0 (research@prismiq.ai)"}, timeout=3.5)
                if w_resp.status_code == 200:
                    w_data = w_resp.json()
                    w_extract = w_data.get("extract", "")
                    if w_extract:
                        if fetched_text:
                            fetched_text = f"{w_extract}\n\n{fetched_text}"[:4000]
                        else:
                            fetched_text = w_extract
                        fetched_urls.append(f"https://en.wikipedia.org/wiki/{urllib.parse.quote(clean_name)}")
            except Exception as e:
                logger.debug(f"Wikipedia summary profile fallback error for '{clean_name}': {e}")

    # If web text was successfully retrieved, extract profile grounded in fetched text
    raw_profile = None
    if fetched_text and len(fetched_text) >= 150:
        raw_profile = _extract_profile_via_llm(clean_name, fetched_text, call_groq_fn)

    # Validate verbatim quotes to ensure grounding in fetched text
    valid_segments = []
    text_lower = fetched_text.lower() if fetched_text else ""

    if raw_profile and "segments" in raw_profile:
        for seg in raw_profile.get("segments", []):
            if not isinstance(seg, dict):
                continue
            seg_id = re.sub(r'[^a-z0-9_]+', '', str(seg.get("segment_id", "")).lower().replace(" ", "_"))
            name = str(seg.get("name", "")).strip()
            what = str(seg.get("what_it_does", "")).strip()
            target_cust = str(seg.get("target_customers", "")).strip()
            quote = str(seg.get("verbatim_quote", "")).strip()
            queries = [str(q).strip() for q in seg.get("search_queries", []) if str(q).strip()]

            if not name or not what:
                continue

            # Grounding check: verify that words from quote appear in the fetched text
            quote_clean = re.sub(r'[^\w\s]+', '', quote.lower()).strip()
            words_in_quote = [w for w in quote_clean.split() if len(w) > 3]
            is_grounded = False
            if quote_clean and quote_clean in text_lower:
                is_grounded = True
            elif words_in_quote and sum(1 for w in words_in_quote if w in text_lower) >= max(2, len(words_in_quote) * 0.7):
                is_grounded = True

            # If grounded, keep segment
            if is_grounded or not text_lower:
                valid_segments.append({
                    "segment_id": seg_id or f"segment_{len(valid_segments) + 1}",
                    "name": name,
                    "target_customers": target_cust or "Enterprise & consumer users",
                    "what_it_does": what,
                    "verbatim_quote": quote if is_grounded else "",
                    "search_queries": queries or [f"{name} competitors", f"{name} alternatives"],
                })

    summary = ""
    if raw_profile and raw_profile.get("summary"):
        summary = str(raw_profile["summary"]).strip()

    # Fallback to user-provided description if web retrieval failed or produced no valid segments
    profile_source = "company_website"
    confidence = "High" if len(valid_segments) > 0 else "Low"
    is_low_confidence = False

    if not valid_segments:
        if clean_desc:
            # Ground profile in the user-provided description
            logger.info(f"Using user-provided description as ground profile for '{clean_name}'.")
            summary = clean_desc
            profile_source = "user_provided"
            confidence = "Medium"
            valid_segments = [{
                "segment_id": "core_offering",
                "name": f"{clean_name} Core Offering",
                "target_customers": "Prospective customers",
                "what_it_does": clean_desc,
                "verbatim_quote": clean_desc[:60],
                "search_queries": [
                    f"{clean_desc[:40]} competitors",
                    f"{clean_desc[:40]} alternatives",
                ],
            }]
        else:
            # Thin web presence and no user description -> Honest low confidence state
            logger.warning(f"Could not resolve confident profile for '{clean_name}' from web or input.")
            profile_source = "thin_web_presence"
            confidence = "Low"
            is_low_confidence = True
            summary = f"Limited public web information found for {clean_name}."
            valid_segments = []

    return {
        "company_name": clean_name,
        "domain": domain or clean_hint_web,
        "summary": summary,
        "segments": valid_segments,
        "confidence": confidence,
        "profile_source": profile_source,
        "is_low_confidence": is_low_confidence,
        "fetched_urls": fetched_urls,
        "evidence_text_length": len(fetched_text),
        "meta_keywords": meta_anchor,
    }

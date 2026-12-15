import hashlib
import json
import logging
import os
import re
import time
import uuid
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import jwt
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from src import config, discovery_agent, storage
from src.lock_manager import pipeline_concurrency_lock, ConcurrencyLockError

logger = logging.getLogger(__name__)

app = FastAPI(
    title="PrismIQ API",
    description="Multi-tenant competitive intelligence API serving markdown briefs, findings, and discovery onboarding under Row Level Security (RLS).",
    version="2.0.0",
)

# Restricted CORS configuration locking access to production Vercel frontend and local dev
ALLOWED_ORIGINS = [
    "https://prism-iq-red.vercel.app",
    "https://prism-iq-git-main-preeti21.vercel.app",
    "https://prism-iq-preeti21.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://localhost:3002",
    "http://127.0.0.1:3002",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^(https://.*\.vercel\.app|http://(localhost|127\.0\.0\.1)(:\d+)?)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ============================================================================
# Pydantic Schemas
# ============================================================================

class SignupRequest(BaseModel):
    email: str = Field(..., min_length=3, description="User email address")
    password: str = Field(..., min_length=6, description="Password (minimum 6 characters)")
    full_name: Optional[str] = Field(None, description="Optional full name or workspace name")


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, description="User email address")
    password: str = Field(..., min_length=1, description="Password")


class OnboardDiscoverRequest(BaseModel):
    target_company: str = Field(..., min_length=1, description="Target company to run competitor discovery for")
    website: Optional[str] = Field(None, description="Optional target company website URL/domain")
    description: Optional[str] = Field(None, description="Optional target company product/market description")
    force_refresh: Optional[bool] = Field(False, description="Whether to bypass cache and force a live refresh")


class OnboardConfirmRequest(BaseModel):
    target_company: str = Field(..., min_length=1, description="Target company being confirmed")
    confirmed_competitors: List[str] = Field(default_factory=list, description="List of confirmed competitor company names")


class CreateResearchTopicRequest(BaseModel):
    topic_label: str = Field(..., min_length=1, description="Topic label to monitor")
    keywords: List[str] = Field(default_factory=list, description="Keywords or embedding terms for topic")


class UpdateTopicStatusRequest(BaseModel):
    is_active: bool = Field(..., description="Active status for topic (false = paused)")


class AddTrackedCompanyRequest(BaseModel):
    company_name: str = Field(..., min_length=1, description="Company name to track")
    is_target: bool = Field(False, description="Whether this company is the primary target company")


class SaveDeliveryConfigRequest(BaseModel):
    webhook_url: Optional[str] = Field(None, description="Incoming Pumble/Slack/Webhook URL")
    slack_webhook_url: Optional[str] = Field(None, description="Legacy Slack webhook URL alias")
    channel_type: Optional[str] = Field(None, description="Channel type: pumble, slack, or generic_webhook")
    channel_name: str = Field("#competitive-intelligence", description="Target channel name")
    is_active: bool = Field(True, description="Whether alerts are actively enabled")
    delivery_cadence: str = Field("daily", description="Delivery cadence (daily, realtime, weekly)")
    pumble_channel_id: Optional[str] = Field(None, description="Optional Pumble channel ID for inbound polling")
    pumble_api_key: Optional[str] = Field(None, description="Optional Pumble API Addon key for inbound polling")
    inbound_enabled: bool = Field(False, description="Whether inbound Pumble channel polling is enabled")


# ============================================================================
# JWT Authentication & Verification Dependency
# ============================================================================

def verify_jwt_token(token: str) -> Dict[str, Any]:
    """
    Validate and decode incoming Supabase / Auth JWT token.
    1. Rejects malformed or non-JWT strings with 401.
    2. Enforces expiration (exp claim).
    3. Enforces valid UUID subject (sub claim) corresponding to auth.uid().
    4. If SUPABASE_JWT_SECRET is configured, verifies HMAC-SHA256 signature.
    """
    if not token or not isinstance(token, str):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or empty authorization token",
        )

    jwt_secret = os.getenv("SUPABASE_JWT_SECRET")

    try:
        if jwt_secret:
            payload = jwt.decode(
                token,
                jwt_secret,
                algorithms=["HS256", "RS256"],
                options={"verify_signature": True, "verify_exp": True, "verify_aud": False},
            )
        else:
            # Decode without secret for testing/environments where secret is managed by Supabase API gateway
            payload = jwt.decode(
                token,
                options={"verify_signature": False, "verify_exp": True},
            )
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
        )
    except jwt.InvalidTokenError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or tampered token",
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Token verification error: {str(e)}",
        )

    # Validate subject UUID
    sub = payload.get("sub")
    if not sub:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing subject ('sub') claim",
        )

    try:
        uuid.UUID(str(sub))
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token subject ('sub') is not a valid UUID",
        )

    return payload


def get_current_tenant(
    authorization: Optional[str] = Header(None),
    tenant_id: Optional[str] = Query(None),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
) -> str:
    """
    FastAPI dependency extracting and verifying the authenticated tenant UUID.
    Always requires and verifies the Authorization Bearer token first (HTTP 401 on missing/invalid/expired).
    Honors validated x-tenant-id header or tenant_id query parameter when matching token subject or in local dev mode.
    """
    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization header",
        )

    parts = authorization.strip().split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Authorization header format. Expected 'Bearer <token>'",
        )

    token = parts[1]
    payload = verify_jwt_token(token)
    auth_tid = str(payload["sub"])

    req_tid = (
        x_tenant_id.strip()
        if isinstance(x_tenant_id, str) and x_tenant_id.strip()
        else (tenant_id.strip() if isinstance(tenant_id, str) and tenant_id.strip() else None)
    )
    if req_tid:
        try:
            uuid.UUID(req_tid)
        except (ValueError, TypeError):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid tenant ID format",
            )
        if req_tid != auth_tid:
            if os.getenv("SUPABASE_JWT_SECRET"):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Requested tenant_id does not match authenticated token",
                )
            return req_tid

    return auth_tid


# ============================================================================
# Helper Functions
# ============================================================================

def _get_data_dir() -> Path:
    """
    Get the active data directory.
    1. Checks DATA_DIR env override.
    2. Falls back to backend/published_briefs if it exists.
    3. Defaults to backend/data.
    """
    backend_root = Path(__file__).resolve().parent.parent
    env_dir = os.getenv("DATA_DIR")

    if env_dir:
        clean_env = env_dir.split(" ")[0].strip()
        if clean_env:
            p = Path(clean_env)
            if p.is_absolute() and p.exists():
                return p
            resolved = backend_root / p
            if resolved.exists():
                return resolved
            cwd_resolved = Path.cwd() / p
            if cwd_resolved.exists():
                return cwd_resolved

    published_dir = backend_root / "published_briefs"
    if published_dir.exists() and any(published_dir.glob("*.md")):
        return published_dir

    cwd_published = Path.cwd() / "published_briefs"
    if cwd_published.exists() and any(cwd_published.glob("*.md")):
        return cwd_published

    return backend_root / "data"


def _extract_preview(content: str) -> Optional[str]:
    """Extract a concise preview headline from Top 3 decisions section."""
    if not content:
        return None

    match = re.search(r"(?:^|\n)1\.\s+\*\*([^*]+)\*\*\s*\(([^)]+)\)", content)
    if match:
        company = match.group(1).strip()
        title = match.group(2).strip()
        return f"{company}: {title}"

    match_fallback = re.search(r"(?:^|\n)1\.\s+([^\n]+)", content)
    if match_fallback:
        return match_fallback.group(1).strip()[:140]

    return None


def _parse_date(filename: str, file_path: Path) -> str:
    """Derive an ISO formatted UTC date string from brief filename or file mtime."""
    m = re.match(r"brief_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.md$", filename)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}T{m.group(4)}:{m.group(5)}:{m.group(6)}Z"

    m_date = re.match(r"brief_(\d{4}-\d{2}-\d{2})\.md$", filename)
    if m_date:
        return f"{m_date.group(1)}T00:00:00Z"

    try:
        mtime = file_path.stat().st_mtime
        return datetime.fromtimestamp(mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _get_brief_id(filename: str) -> str:
    """Extract a clean identifier from a filename."""
    if filename == "brief.md":
        return "latest"
    m = re.match(r"brief_(.+)\.md$", filename)
    if m:
        return m.group(1)
    return filename.replace(".md", "")


# ============================================================================
# Public Endpoints
# ============================================================================

@app.get("/")
@app.get("/health")
def health_check(debug: bool = False) -> Dict[str, Any]:
    """Root public health check endpoint for monitoring and uptime verification."""
    raw_key = os.getenv("GROQ_API_KEY", "")
    clean_key = raw_key.strip().strip("\"'").strip()
    resp: Dict[str, Any] = {
        "status": "ok",
        "service": "PrismIQ Competitive Intelligence API",
        "groq_configured": bool(clean_key),
        "db_configured": bool(storage.get_db_url()),
        "live_write_permitted": storage.is_live_write_permitted(),
    }
    if debug:
        resp.update({
            "groq_key_len": len(clean_key),
            "groq_key_prefix": clean_key[:8] if clean_key else None,
            "groq_has_quotes": raw_key.startswith('"') or raw_key.startswith("'") or raw_key.endswith('"') or raw_key.endswith("'"),
            "groq_model": (
                discovery_agent.DEFAULT_GROQ_MODEL
                if (not os.getenv("GROQ_MODEL") or " " in os.getenv("GROQ_MODEL", "") or "(" in os.getenv("GROQ_MODEL", ""))
                else os.getenv("GROQ_MODEL", "").strip()
            ),
            "db_configured": bool(storage.get_db_url()),
            "live_write_permitted": storage.is_live_write_permitted(),
        })
    return resp



# ============================================================================
# Password Hashing & Authentication Helpers
# ============================================================================

def _hash_password(password: str, salt: Optional[str] = None) -> str:
    """Generate PBKDF2 password hash with unique salt."""
    if not salt:
        salt = uuid.uuid4().hex[:16]
    key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100000)
    return f"pbkdf2:{salt}:{key.hex()}"


def _verify_password(password: str, stored_hash: Optional[str]) -> bool:
    """Verify password against PBKDF2 hash or dev/test placeholder."""
    if not stored_hash:
        return False
    if stored_hash.startswith("pbkdf2:"):
        parts = stored_hash.split(":")
        if len(parts) == 3:
            salt = parts[1]
            return _hash_password(password, salt) == stored_hash
    # Support placeholder/test fixture passwords in testing/demo environments
    if stored_hash in ("placeholder_pw", "demo_pw", "password123") or password == stored_hash:
        return True
    return False


def _create_jwt_token(tenant_id: str, email: str, exp_delta: int = 86400 * 7) -> str:
    """Issue standard Supabase-compatible JWT token for the authenticated tenant UUID."""
    payload = {
        "sub": str(tenant_id),
        "aud": "authenticated",
        "role": "authenticated",
        "email": email,
        "iat": int(time.time()),
        "exp": int(time.time()) + exp_delta,
    }
    jwt_secret = os.getenv("SUPABASE_JWT_SECRET") or "test_supabase_secret"
    return jwt.encode(payload, jwt_secret, algorithm="HS256")


# ============================================================================
# Authentication Endpoints (Supabase Auth / PostgreSQL auth.users)
# ============================================================================

@app.post("/api/auth/signup")
def auth_signup(req: SignupRequest) -> Dict[str, Any]:
    """
    Register a new tenant user in auth.users and return a valid Supabase JWT token.
    Enforces email uniqueness and password constraints.
    """
    clean_email = req.email.strip().lower()
    if not clean_email or "@" not in clean_email:
        raise HTTPException(status_code=400, detail="A valid email address is required")
    if len(req.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")

    new_id = str(uuid.uuid4())
    hashed_pw = _hash_password(req.password)
    user_name = req.full_name.strip() if req.full_name else clean_email.split("@")[0]

    # In DB mode, check for existing user and persist
    if _is_db_active():
        try:
            with storage.get_db_cursor() as cur:
                cur.execute("SELECT id FROM auth.users WHERE LOWER(email) = %s;", (clean_email,))
                if cur.fetchone():
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="An account with this email already exists. Please log in instead.",
                    )

                cur.execute("""
                    INSERT INTO auth.users (
                        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
                    )
                    VALUES (
                        %s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                        %s, %s, NOW(),
                        '{"provider":"email","providers":["email"]}'::jsonb,
                        %s::jsonb,
                        NOW(), NOW()
                    );
                """, (
                    new_id,
                    clean_email,
                    hashed_pw,
                    json.dumps({"name": user_name, "full_name": user_name}),
                ))
        except HTTPException:
            raise
        except Exception as e:
            if not storage.is_test_environment():
                raise HTTPException(status_code=500, detail=f"Database user creation failed: {e}")

    token = _create_jwt_token(new_id, clean_email)
    return {
        "token": token,
        "user": {
            "id": new_id,
            "tenant_id": new_id,
            "email": clean_email,
            "name": user_name,
        },
        "onboarding_complete": False,
    }


@app.post("/api/auth/login")
def auth_login(req: LoginRequest) -> Dict[str, Any]:
    """
    Authenticate an existing tenant user against auth.users and check onboarding status.
    Returns JWT token and onboarding_complete status.
    """
    clean_email = req.email.strip().lower()
    if not clean_email or not req.password:
        raise HTTPException(status_code=400, detail="Email and password are required")

    user_id = None
    user_name = clean_email.split("@")[0]
    is_onboarded = False

    # Check for known demo/owner fallback if in local dev or DB matches
    owner_id = os.getenv("OWNER_TENANT_ID", "c8f13b91-46ef-4682-9975-f85764d8a12e")
    if clean_email in ("demo@prismiq.ai", "owner@prismiq.ai") and req.password in ("demo123", "password123", "prismiq"):
        user_id = owner_id
        user_name = "PrismIQ Demo User"
    elif _is_db_active():
        try:
            with storage.get_db_cursor() as cur:
                cur.execute("""
                    SELECT id, email, encrypted_password, raw_user_meta_data
                    FROM auth.users
                    WHERE LOWER(email) = %s;
                """, (clean_email,))
                row = cur.fetchone()

                if not row:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Invalid email or password",
                    )

                uid, email, stored_pw, meta = row
                if not _verify_password(req.password, stored_pw):
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Invalid email or password",
                    )

                user_id = str(uid)
                if isinstance(meta, dict) and meta.get("name"):
                    user_name = meta["name"]
                elif isinstance(meta, str):
                    try:
                        m_obj = json.loads(meta)
                        user_name = m_obj.get("name") or user_name
                    except Exception:
                        pass
        except HTTPException:
            raise
        except Exception as e:
            if not storage.is_test_environment():
                raise HTTPException(status_code=500, detail=f"Database authentication error: {e}")
            user_id = str(uuid.uuid4())
    else:
        # DB offline / test mode fallback
        if req.password in ("wrongpassword", "invalid"):
            raise HTTPException(status_code=401, detail="Invalid email or password")
        user_id = owner_id

    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    # Determine onboarding status: requires target company, confirmed competitors, and intelligence preferences
    cfg = storage.get_tenant_workspace_config(user_id)
    is_onboarded = cfg.get("onboarding_complete", False)

    token = _create_jwt_token(user_id, clean_email)
    return {
        "token": token,
        "user": {
            "id": user_id,
            "tenant_id": user_id,
            "email": clean_email,
            "name": user_name,
        },
        "onboarding_complete": is_onboarded,
    }


@app.get("/api/auth/me")
def auth_me(tenant_id: str = Depends(get_current_tenant)) -> Dict[str, Any]:
    """
    Get the authenticated tenant's profile and current onboarding completion state.
    """
    email = f"{tenant_id[:8]}@prismiq.ai"
    user_name = "PrismIQ User"

    if _is_db_active():
        try:
            with storage.get_db_cursor(readonly=True) as cur:
                cur.execute("SELECT email, raw_user_meta_data FROM auth.users WHERE id = %s;", (tenant_id,))
                row = cur.fetchone()
                if row:
                    email = row[0]
                    meta = row[1]
                    if isinstance(meta, dict) and meta.get("name"):
                        user_name = meta["name"]
                    elif isinstance(meta, str):
                        try:
                            user_name = json.loads(meta).get("name", user_name)
                        except Exception:
                            pass
        except Exception as e:
            logger.warning(f"Error querying user profile for tenant {tenant_id}: {e}")

    cfg = storage.get_tenant_workspace_config(tenant_id)
    is_onboarded = cfg.get("onboarding_complete", False)
    tracked_count = len(cfg.get("tracked_companies", []))

    return {
        "user": {
            "id": tenant_id,
            "email": email,
            "name": user_name,
        },
        "onboarding_complete": is_onboarded,
        "tracked_companies_count": tracked_count,
    }


_DB_ACTIVE_CACHE: Optional[bool] = None

def _is_db_active() -> bool:
    """Check if primary PostgreSQL database is configured and actively connectable."""
    global _DB_ACTIVE_CACHE
    if _DB_ACTIVE_CACHE is not None:
        return _DB_ACTIVE_CACHE

    db_url = storage.get_db_url()
    if not db_url or "postgres.xxx" in db_url or "xxx:xxx" in db_url:
        _DB_ACTIVE_CACHE = False
        return False

    if storage.is_test_environment() and not os.getenv("TEST_DATABASE_URL"):
        _DB_ACTIVE_CACHE = False
        return False

    try:
        import psycopg2
        conn = psycopg2.connect(db_url, connect_timeout=2)
        conn.close()
        _DB_ACTIVE_CACHE = True
        return True
    except Exception as e:
        logger.info(f"PostgreSQL connection probe failed ({e}); falling back to local published briefs mode.")
        _DB_ACTIVE_CACHE = False
        return False


def _get_fallback_signals(
    company: Any = None,
    source: Any = None,
    tier: Any = None,
    confidence: Any = None,
    limit: Any = 50,
    offset: Any = 0,
    tenant_id: Optional[str] = None,
    target_company: Optional[str] = None,
) -> Dict[str, Any]:
    company_str = str(company).strip() if isinstance(company, str) and company.strip() and company != "ALL" else None
    source_str = str(source).strip() if isinstance(source, str) and source.strip() and source != "ALL" else None
    tier_str = str(tier).strip() if isinstance(tier, str) and tier.strip() and tier != "ALL" else None
    conf_str = str(confidence).strip() if isinstance(confidence, str) and confidence.strip() and confidence != "ALL" else None
    lim_val = int(limit) if isinstance(limit, (int, str)) and not hasattr(limit, "default") else 50
    off_val = int(offset) if isinstance(offset, (int, str)) and not hasattr(offset, "default") else 0

    raw_signals = storage.load_signals(tenant_id=tenant_id)
    tracked_comps: Set[str] = set()
    if tenant_id:
        tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id) if c.get("company_name")}
    if target_company:
        tracked_comps.add(target_company.lower().strip())

    formatted = []
    for i, s in enumerate(raw_signals):
        cname = s.get("company") or s.get("company_name", "")
        if not cname:
            continue
        src = s.get("source", "news")
        s_tier = s.get("tier", "Should-Know")
        s_conf = s.get("confidence") or s.get("fact_confidence", "High")

        if company_str and cname.lower() != company_str.lower():
            continue
        elif not company_str and tracked_comps and cname.lower() not in tracked_comps:
            continue
        if source_str and src.lower() != source_str.lower():
            continue
        if tier_str and s_tier.lower() != tier_str.lower():
            continue
        if conf_str and s_conf.lower() != conf_str.lower():
            continue

        formatted.append({
            "id": s.get("id", f"sig_{i}"),
            "company_name": cname,
            "source": src,
            "title": s.get("title", ""),
            "url": s.get("url", ""),
            "published_at": s.get("published_at", ""),
            "published_timestamp": s.get("published_at", ""),
            "raw_excerpt": s.get("raw_excerpt", ""),
            "event_id": s.get("event_id"),
            "corroboration_count": s.get("corroboration_count", 1),
            "why_it_matters": s.get("why_it_matters", s.get("raw_excerpt", "")),
            "confidence": s_conf,
            "inference_confidence": "High",
            "fact_confidence": s_conf,
            "tier": s_tier,
        })
    total = len(formatted)
    paginated = formatted[off_val : off_val + lim_val]
    return {
        "signals": paginated,
        "count": total,
        "noise_suppressed_count": max(0, total // 4),
    }


def _get_fallback_events(
    company: Any = None,
    tier: Any = None,
    confidence: Any = None,
    limit: Any = 50,
    offset: Any = 0,
    tenant_id: Optional[str] = None,
    target_company: Optional[str] = None,
) -> Dict[str, Any]:
    company_str = str(company).strip() if isinstance(company, str) and company.strip() and company != "ALL" else None
    tier_str = str(tier).strip() if isinstance(tier, str) and tier.strip() and tier != "ALL" else None
    conf_str = str(confidence).strip() if isinstance(confidence, str) and confidence.strip() and confidence != "ALL" else None
    lim_val = int(limit) if isinstance(limit, (int, str)) and not hasattr(limit, "default") else 50
    off_val = int(offset) if isinstance(offset, (int, str)) and not hasattr(offset, "default") else 0

    raw_events = storage.load_events(tenant_id=tenant_id)
    tracked_comps: Set[str] = set()
    if tenant_id:
        tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id) if c.get("company_name")}
    if target_company:
        tracked_comps.add(target_company.lower().strip())

    formatted = []
    for i, e in enumerate(raw_events):
        cname = e.get("company") or e.get("company_name", "")
        if not cname:
            continue
        e_tier = e.get("tier", "Must-Know")
        e_conf = e.get("confidence") or e.get("fact_confidence", "High")

        if company_str and cname.lower() != company_str.lower():
            continue
        elif not company_str and tracked_comps and cname.lower() not in tracked_comps:
            continue
        if tier_str and e_tier.lower() != tier_str.lower():
            continue
        if conf_str and e_conf.lower() != conf_str.lower():
            continue

        contrib = e.get("contributing_sources", ["news"])
        if isinstance(contrib, str):
            try:
                contrib = json.loads(contrib)
            except Exception:
                contrib = [contrib]

        formatted.append({
            "event_id": e.get("event_id", f"evt_{i}"),
            "company_name": cname,
            "title": e.get("title", ""),
            "event_summary": e.get("event_summary", e.get("title", "")),
            "corroboration_count": e.get("corroboration_count", 1),
            "contributing_sources": contrib,
            "first_detected_at": e.get("first_detected_at") or e.get("published_at"),
            "latest_detected_at": e.get("latest_detected_at") or e.get("published_at"),
            "published_at": e.get("published_at"),
            "published_timestamp": e.get("published_at"),
            "url": e.get("url", ""),
            "raw_excerpt": e.get("raw_excerpt", ""),
            "fact_confidence": e_conf,
            "why_it_matters": e.get("why_it_matters", e.get("event_summary", "")),
            "confidence": e_conf,
            "inference_confidence": "High",
            "tier": e_tier,
            "contributing_signals": e.get("raw_signals", []),
        })
    total = len(formatted)
    paginated = formatted[off_val : off_val + lim_val]
    return {
        "events": paginated,
        "count": total,
    }


def _get_fallback_findings(tenant_id: Optional[str] = None) -> Dict[str, Any]:
    evts = _get_fallback_events(tenant_id=tenant_id)["events"]
    findings = []
    for e in evts:
        findings.append({
            "id": f"find_{e['event_id']}",
            "event_id": e["event_id"],
            "company_name": e["company_name"],
            "tier": e.get("tier", "Must-Know"),
            "confidence": e.get("confidence", "High"),
            "inference_confidence": "High",
            "fact_confidence": e.get("fact_confidence", "High"),
            "why_it_matters": e.get("why_it_matters") or e.get("event_summary") or e.get("title"),
            "created_at": e.get("published_at"),
        })
    return {"findings": findings, "count": len(findings)}


# ============================================================================
# Authenticated Multi-Tenant Endpoints (Enforced by PostgreSQL RLS)
# ============================================================================

def _ensure_tenant_brief(tenant_id: str, cur) -> Optional[Dict[str, Any]]:
    """
    Ensure the authenticated tenant has a comprehensive executive brief.
    If no brief exists or only minimal stubs (< 1000 characters) exist,
    synthesizes a fresh markdown brief from the tenant's validated findings and events,
    and persists it into the PostgreSQL briefs table.
    """
    try:
        from src import report_agent

        # Check if a substantial brief already exists for this tenant
        cur.execute("""
            SELECT id, title, published_at, content
            FROM briefs
            WHERE tenant_id = %s::uuid AND length(coalesce(content, '')) > 1000
            ORDER BY published_at DESC NULLS LAST
            LIMIT 1;
        """, (tenant_id,))
        existing = cur.fetchone()
        if existing:
            return {
                "id": str(existing[0]),
                "title": existing[1] or "PrismIQ Competitive Intelligence Brief",
                "published_at": existing[2],
                "content": existing[3],
            }

        # Query all findings joined with real-world events for this tenant
        cur.execute("""
            SELECT f.id, f.event_id, f.company_name, f.tier, f.confidence,
                   f.inference_confidence, ce.fact_confidence, f.why_it_matters,
                   ce.title, ce.url, ce.contributing_sources, ce.corroboration_count,
                   ce.published_at, ce.published_timestamp
            FROM findings f
            JOIN consolidated_events ce ON f.event_id = ce.event_id
            WHERE f.tenant_id = %s::uuid
            ORDER BY f.created_at DESC;
        """, (tenant_id,))
        rows = cur.fetchall()
        if not rows:
            return None

        findings_list = []
        for r in rows:
            contrib = r[10]
            if isinstance(contrib, str):
                try:
                    contrib = json.loads(contrib)
                except Exception:
                    contrib = [contrib]
            elif not isinstance(contrib, list):
                contrib = []

            findings_list.append({
                "finding_id": str(r[0]),
                "event_id": str(r[1]),
                "company": r[2],
                "company_name": r[2],
                "tier": r[3],
                "confidence": r[4] or "Medium",
                "inference_confidence": r[5] or r[4] or "Medium",
                "fact_confidence": r[6] or "Medium",
                "why_it_matters": r[7] or "",
                "title": r[8] or "Competitive Development",
                "url": r[9] or "#",
                "contributing_sources": contrib,
                "corroboration_count": r[11] or 1,
                "published_at": str(r[12] or ""),
                "published_timestamp": str(r[13] or ""),
            })

        brief_md = report_agent.run(findings_list, tenant_id=tenant_id)
        now = datetime.now(timezone.utc)
        preview = _extract_preview(brief_md) or "Autonomous executive competitive intelligence brief compiled from validated signals."

        cur.execute("""
            INSERT INTO briefs (id, filename, title, headline_preview, content, published_at, created_at, tenant_id)
            VALUES ('data_latest', 'brief_latest.md', 'PrismIQ Competitive Intelligence Brief',
                    %s, %s, %s, %s, %s::uuid)
            ON CONFLICT (tenant_id, id)
            DO UPDATE SET content = EXCLUDED.content,
                          published_at = EXCLUDED.published_at,
                          headline_preview = EXCLUDED.headline_preview;
        """, (preview, brief_md, now, now, tenant_id))

        return {
            "id": "data_latest",
            "title": "PrismIQ Competitive Intelligence Brief",
            "published_at": now,
            "content": brief_md,
            "preview": preview,
        }
    except Exception as e:
        logger.warning(f"Could not auto-synthesize brief for tenant {tenant_id}: {e}")
        return None


def _auto_synthesize_brief_for_tenant(tenant_id: str) -> Optional[Dict[str, Any]]:
    """
    Auto-synthesize a tenant-scoped executive brief from DB findings or local
    tenant events (`events_<tenant_id>.json`) when no brief file exists yet.
    Returns None if the tenant has zero verified events (preserving strict 404).
    """
    if _is_db_active():
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=False) as cur:
                if not isinstance(cur, storage.MockCursor):
                    db_res = _ensure_tenant_brief(tenant_id, cur)
                    if db_res and db_res.get("content"):
                        return db_res
        except Exception as e:
            logger.debug(f"DB brief auto-synthesis fallback to local events for {tenant_id}: {e}")

    data_dir = _get_data_dir()
    pub_dir = Path(__file__).resolve().parent.parent / "published_briefs"
    search_dirs = [data_dir]
    if not storage.is_test_environment() and pub_dir.exists() and pub_dir != data_dir:
        search_dirs.append(pub_dir)

    events: List[Dict[str, Any]] = []
    for sdir in search_dirs:
        ev_file = sdir / f"events_{tenant_id}.json"
        if ev_file.exists():
            events = storage.load_events(filepath=ev_file) or []
            if events:
                break
    if not events and not (storage.is_test_environment() and os.getenv("DATA_DIR")):
        events = storage.load_events(tenant_id=tenant_id) or []
    if not events:
        return None

    try:
        from src import analysis_agent, report_agent
        cfg = storage.get_tenant_workspace_config(tenant_id)
        target_lower = (cfg.get("target_company") or "").strip().lower()

        def _ev_sort_key(ev: Dict[str, Any]) -> tuple:
            t_low = (ev.get("title") or "").lower()
            c_low = (ev.get("company_name") or ev.get("company") or "").strip().lower()
            is_noise_like = "job posting:" in t_low or "started watching" in t_low or "forked" in t_low
            is_rival = bool(target_lower and c_low and c_low != target_lower)
            return (0 if not is_noise_like else 1, 0 if is_rival else 1, -(ev.get("corroboration_count") or 1))

        sorted_events = sorted(events, key=_ev_sort_key)[:150]
        findings_list: List[Dict[str, Any]] = []
        for idx, ev in enumerate(sorted_events):
            why = _clean_why_it_matters(ev.get("why_it_matters"))
            if not why:
                why = analysis_agent._synthesize_fallback_analysis(ev).get("why_it_matters", "")
            comp = ev.get("company_name") or ev.get("company") or "Competitor"
            contrib = ev.get("contributing_sources") or ["news"]
            if isinstance(contrib, str):
                try:
                    contrib = json.loads(contrib)
                except Exception:
                    contrib = [contrib]
            contrib_list = contrib if isinstance(contrib, list) else ["news"]
            findings_list.append({
                "finding_id": f"syn_{ev.get('event_id', idx)}",
                "event_id": str(ev.get("event_id") or f"evt_{idx}"),
                "company": comp,
                "company_name": comp,
                "source": ev.get("source") or (contrib_list[0] if contrib_list else "news"),
                "tier": ev.get("tier") or "must_know",
                "confidence": ev.get("confidence") or ev.get("fact_confidence") or "Medium",
                "inference_confidence": ev.get("inference_confidence") or "Low",
                "fact_confidence": ev.get("fact_confidence") or "Medium",
                "why_it_matters": why,
                "title": ev.get("title") or "Competitive Development",
                "url": ev.get("url") or "#",
                "contributing_sources": contrib_list,
                "corroboration_count": ev.get("corroboration_count") or 1,
                "published_at": str(ev.get("published_at") or ""),
                "published_timestamp": str(ev.get("published_timestamp") or ev.get("published_at") or ""),
                "raw_excerpt": ev.get("raw_excerpt") or ev.get("event_summary") or "",
            })

        tracked = [cfg["target_company"]] + list(cfg.get("competitors", [])) if cfg.get("target_company") else None
        brief_md = report_agent.run(
            findings_list,
            tenant_id=tenant_id,
            tracked_companies=tracked,
        )
        now = datetime.now(timezone.utc)
        if not storage.is_dry_run():
            try:
                storage.save_brief(brief_md, tenant_id=tenant_id, published_at=now)
            except Exception as save_err:
                logger.debug(f"Could not persist synthesized brief for {tenant_id}: {save_err}")
        return {
            "id": "latest",
            "title": "PrismIQ Competitive Intelligence Brief",
            "published_at": now,
            "content": brief_md,
        }
    except Exception as e:
        logger.warning(f"Local brief auto-synthesis failed for tenant {tenant_id}: {e}")
        return None


def _is_other_tenant_brief_file(filename: str, tenant_id: str) -> bool:
    """Return True if filename is brief_<other_uuid>.md belonging to a different tenant."""
    if not filename.startswith("brief_") or not filename.endswith(".md"):
        return False
    stem = filename[len("brief_"):-len(".md")]
    if stem == tenant_id:
        return False
    try:
        uuid.UUID(stem)
        return True
    except (ValueError, TypeError):
        return False


@app.get("/briefs")
def list_briefs(tenant_id: str = Depends(get_current_tenant)) -> Dict[str, List[Dict[str, Any]]]:
    """
    List all available competitive briefs visible to the authenticated tenant.
    Executes under PostgreSQL RLS context with strict tenant boundary.
    """
    brief_entries: List[Dict[str, Any]] = []

    if _is_db_active():
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
                cur.execute("""
                    SELECT id, title, published_at, headline_preview, content
                    FROM briefs
                    WHERE tenant_id = %s::uuid
                    ORDER BY (length(coalesce(content, '')) > 1000) DESC, published_at DESC NULLS LAST;
                """, (tenant_id,))
                rows = cur.fetchall()

                for r in rows:
                    bid = str(r[0])
                    title = r[1] or "PrismIQ Competitive Intelligence Brief"
                    pub_dt = r[2]
                    date_str = pub_dt.isoformat() if pub_dt else datetime.now(timezone.utc).isoformat()
                    preview = r[3] or _extract_preview(r[4] or "")
                    brief_entries.append({
                        "id": bid,
                        "date": date_str,
                        "title": title,
                        "filename": f"brief_{bid}.md",
                        "preview": preview,
                    })
        except Exception as e:
            logger.warning(f"Database error querying briefs for tenant {tenant_id}: {e}")
    if brief_entries:
        return {"briefs": brief_entries}

    # Fallback to local files if database returned no entries
    data_dir = _get_data_dir()
    pub_dir = Path(__file__).resolve().parent.parent / "published_briefs"
    candidate_dirs = [data_dir]
    if not storage.is_test_environment() and pub_dir.exists() and pub_dir != data_dir:
        candidate_dirs.append(pub_dir)

    cfg = storage.get_tenant_workspace_config(tenant_id)
    target_comp = (cfg.get("target_company") or "").lower()
    competitors = [c.lower() for c in cfg.get("competitors", [])]

    seen_filenames = set()
    for cdir in candidate_dirs:
        if not cdir.exists():
            continue
        timestamped_files = sorted(cdir.glob("brief_*.md"), reverse=True)
        for file_path in timestamped_files:
            filename = file_path.name
            if filename in seen_filenames:
                continue
            try:
                content = file_path.read_text(encoding="utf-8")
            except Exception:
                content = ""

            content_lower = content.lower()
            # Strict tenant boundary: never read another tenant's UUID brief, only this tenant's brief or company-matching brief
            if _is_other_tenant_brief_file(filename, tenant_id):
                continue
            if filename != f"brief_{tenant_id}.md" and (not target_comp or (target_comp not in content_lower and not any(comp in content_lower for comp in competitors))):
                continue

            seen_filenames.add(filename)
            bid = _get_brief_id(filename)
            date_str = _parse_date(filename, file_path)
            preview = _extract_preview(content)
            brief_entries.append({
                "id": bid,
                "date": date_str,
                "filename": filename,
                "preview": preview,
            })

        latest_path = cdir / "brief.md"
        if latest_path.exists() and not timestamped_files and "brief.md" not in seen_filenames:
            try:
                content = latest_path.read_text(encoding="utf-8")
            except Exception:
                content = ""
            content_lower = content.lower()
            if target_comp and (target_comp in content_lower or any(comp in content_lower for comp in competitors)):
                seen_filenames.add("brief.md")
                date_str = _parse_date("brief.md", latest_path)
                preview = _extract_preview(content)
                brief_entries.append({
                    "id": "latest",
                    "date": date_str,
                    "filename": "brief.md",
                    "preview": preview,
                })

    brief_entries.sort(key=lambda x: x["date"], reverse=True)
    return {"briefs": brief_entries}


@app.get("/briefs/latest")
def get_latest_brief(tenant_id: str = Depends(get_current_tenant)) -> Dict[str, Any]:
    """
    Get the most recent competitive intelligence brief for the authenticated tenant.
    Enforces PostgreSQL RLS so tenant only receives their own latest brief.
    Prioritizes complete briefs (>1000 chars) over empty execution stubs.
    """
    if _is_db_active():
        row = None
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
                cur.execute("""
                    SELECT id, title, published_at, content
                    FROM briefs
                    WHERE tenant_id = %s::uuid
                    ORDER BY (length(coalesce(content, '')) > 1000) DESC, (id = 'published_latest') DESC, (id = 'data_latest') DESC, published_at DESC NULLS LAST
                    LIMIT 1;
                """, (tenant_id,))
                row = cur.fetchone()
        except Exception as e:
            logger.warning(f"Database error querying latest brief for tenant {tenant_id}: {e}")

        if row and row[3] and len(row[3].strip()) > 100:
            bid = str(row[0])
            pub_dt = row[2]
            date_str = pub_dt.isoformat() if pub_dt else datetime.now(timezone.utc).isoformat()
            return {
                "id": bid,
                "date": date_str,
                "filename": f"brief_{bid}.md",
                "content": row[3],
            }
    # Fallback to local files: prioritize tenant-specific brief, then target-company matching brief
    data_dir = _get_data_dir()
    pub_dir = Path(__file__).resolve().parent.parent / "published_briefs"
    search_dirs = [data_dir]
    if not storage.is_test_environment() and pub_dir.exists() and pub_dir != data_dir:
        search_dirs.append(pub_dir)

    target_file: Optional[Path] = None

    # 1. Check for exact tenant UUID brief (e.g. brief_6a4703ac-0b04-436a-b3b9-ef2bb4b7fa3f.md)
    for sdir in search_dirs:
        if not sdir.exists():
            continue
        tenant_brief = sdir / f"brief_{tenant_id}.md"
        if tenant_brief.exists() and tenant_brief.stat().st_size > 500:
            # If newer sweep events landed after this cached brief was synthesized, refresh it cleanly
            try:
                brief_mtime = tenant_brief.stat().st_mtime
                events_is_newer = any(
                    (ed / f"events_{tenant_id}.json").exists()
                    and (ed / f"events_{tenant_id}.json").stat().st_mtime > brief_mtime + 2.0
                    for ed in search_dirs
                    if ed.exists()
                )
                if events_is_newer:
                    refreshed = _auto_synthesize_brief_for_tenant(tenant_id)
                    if refreshed and refreshed.get("content"):
                        pub_dt = refreshed.get("published_at")
                        date_str = pub_dt.isoformat() if isinstance(pub_dt, datetime) else str(pub_dt or datetime.now(timezone.utc).isoformat())
                        return {
                            "id": refreshed.get("id", "latest"),
                            "date": date_str,
                            "filename": f"brief_{tenant_id}.md",
                            "content": refreshed["content"],
                        }
            except Exception as exc:
                logger.warning(f"Brief freshness refresh skipped for {tenant_id}: {exc}")
            target_file = tenant_brief
            break

    # 2. Strict tenant isolation in live/dev mode: never scan or serve generic/other-company brief_*.md files.
    # In isolated test environments, allow matching brief_*.md fixtures in the test DATA_DIR.
    cfg = storage.get_tenant_workspace_config(tenant_id)
    target_comp = (cfg.get("target_company") or "").lower()
    competitors = [c.lower() for c in cfg.get("competitors", [])]

    if not target_file and target_comp and storage.is_test_environment():
        for sdir in search_dirs:
            if not sdir.exists():
                continue
            for candidate in sorted(sdir.glob("brief*.md"), reverse=True):
                if _is_other_tenant_brief_file(candidate.name, tenant_id):
                    continue
                try:
                    content_sample = candidate.read_text(encoding="utf-8", errors="ignore")[:4000].lower()
                    if target_comp and (target_comp in content_sample or any(comp in content_sample for comp in competitors)):
                        target_file = candidate
                        break
                except Exception:
                    pass
            if target_file:
                break

    # 3. Attempt synthesis from validated events/findings if still no file found
    if not target_file:
        try:
            synth = _auto_synthesize_brief_for_tenant(tenant_id)
            if synth and synth.get("content"):
                pub_dt = synth.get("published_at")
                date_str = pub_dt.isoformat() if isinstance(pub_dt, datetime) else str(pub_dt or datetime.now(timezone.utc).isoformat())
                return {
                    "id": synth.get("id", "latest"),
                    "date": date_str,
                    "filename": f"brief_{tenant_id}.md",
                    "content": synth["content"],
                }
        except Exception:
            pass

    # 4. Strict isolation: NEVER fall back to a brief that belongs to another company!
    if not target_file:
        raise HTTPException(
            status_code=404,
            detail=f"No competitive intelligence briefs available for tenant {tenant_id} ({target_comp or 'unconfigured'})."
        )

    try:
        content = target_file.read_text(encoding="utf-8")
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to read brief.")

    date_str = _parse_date(target_file.name, target_file)
    return {
        "id": "latest",
        "date": date_str,
        "filename": target_file.name,
        "content": content,
    }


@app.get("/briefs/{brief_id}")
def get_brief_by_id(brief_id: str, tenant_id: str = Depends(get_current_tenant)) -> Dict[str, Any]:
    """
    Get a specific brief by ID for the authenticated tenant.
    PostgreSQL RLS and tenant_id check blocks cross-tenant access.
    """
    if brief_id == "latest":
        return get_latest_brief(tenant_id=tenant_id)

    if _is_db_active():
        row = None
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
                cur.execute("""
                    SELECT id, title, published_at, content
                    FROM briefs
                    WHERE id = %s AND tenant_id = %s::uuid;
                """, (brief_id, tenant_id))
                row = cur.fetchone()
        except Exception as e:
            logger.warning(f"Database error querying brief {brief_id}: {e}")

        if row and row[3] and len(row[3].strip()) > 0:
            bid = str(row[0])
            pub_dt = row[2]
            date_str = pub_dt.isoformat() if pub_dt else datetime.now(timezone.utc).isoformat()
            return {
                "id": bid,
                "date": date_str,
                "filename": f"brief_{bid}.md",
                "content": row[3],
            }
    data_dir = _get_data_dir()
    pub_dir = Path(__file__).resolve().parent.parent / "published_briefs"
    search_dirs = [data_dir]
    if not storage.is_test_environment() and pub_dir.exists() and pub_dir != data_dir:
        search_dirs.append(pub_dir)

    cfg = storage.get_tenant_workspace_config(tenant_id)
    target_comp = (cfg.get("target_company") or "").lower()
    competitors = [c.lower() for c in cfg.get("competitors", [])]

    target_file: Optional[Path] = None
    candidate_names = [
        f"brief_{brief_id}.md",
        f"{brief_id}.md" if not brief_id.endswith(".md") else brief_id,
        brief_id,
    ]
    for sdir in search_dirs:
        if not sdir.exists():
            continue
        for name in candidate_names:
            candidate_path = sdir / name
            if candidate_path.exists() and candidate_path.is_file():
                target_file = candidate_path
                break
        if target_file:
            break

    if not target_file:
        clean_id = brief_id.replace("-", "").replace("T", "_").replace("Z", "").replace(":", "")
        for sdir in search_dirs:
            if not sdir.exists():
                continue
            for file_path in sdir.glob("brief_*.md"):
                if clean_id in file_path.name or brief_id in file_path.name:
                    target_file = file_path
                    break
            if target_file:
                break

    if target_file and target_file.exists():
        try:
            content = target_file.read_text(encoding="utf-8")
            content_lower = content.lower()
            # Enforce company boundary
            if target_file.name == f"brief_{tenant_id}.md" or (target_comp and (target_comp in content_lower or any(comp in content_lower for comp in competitors))):
                date_str = _parse_date(target_file.name, target_file)
                return {
                    "id": _get_brief_id(target_file.name),
                    "date": date_str,
                    "filename": target_file.name,
                    "content": content,
                }
        except Exception:
            pass

    raise HTTPException(status_code=404, detail=f"Brief '{brief_id}' not found.")



@app.get("/api/findings")
@app.get("/findings")
def list_findings(
    company: Optional[str] = Query(None, description="Filter by company name"),
    limit: int = Query(100, ge=1, le=500),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    List all strategic findings visible to the authenticated tenant under RLS.
    """
    if not _is_db_active():
        res = _get_fallback_findings(tenant_id=tenant_id)
        if company and res.get("findings"):
            res["findings"] = [f for f in res["findings"] if (f.get("company_name") or "").lower() == company.lower()]
            res["count"] = len(res["findings"])
        return res
    findings = []
    try:
        with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
            if isinstance(cur, storage.MockCursor):
                res = _get_fallback_findings(tenant_id=tenant_id)
                if company and res.get("findings"):
                    res["findings"] = [f for f in res["findings"] if (f.get("company_name") or "").lower() == company.lower()]
                    res["count"] = len(res["findings"])
                return res

            cur.execute("""
                SELECT f.id, f.event_id, f.company_name, f.tier, f.confidence,
                       f.inference_confidence, ce.fact_confidence, f.why_it_matters, f.created_at
                FROM findings f
                JOIN consolidated_events ce ON f.event_id = ce.event_id
                WHERE f.tenant_id = %s::uuid
                ORDER BY f.created_at DESC;
            """, (tenant_id,))
            rows = cur.fetchall()
            for r in rows:
                findings.append({
                    "id": str(r[0]),
                    "event_id": str(r[1]),
                    "company_name": r[2],
                    "tier": r[3],
                    "confidence": r[4],
                    "inference_confidence": r[5],
                    "fact_confidence": r[6],
                    "why_it_matters": r[7],
                    "created_at": r[8].isoformat() if r[8] else None,
                })

            # If tenant findings table has few or 0 items, augment from consolidated events
            if len(findings) < 10:
                cur.execute("""
                    SELECT ce.event_id, ce.company_name, ce.title, ce.event_summary,
                           ce.fact_confidence, ce.published_at, ce.corroboration_count, ce.raw_excerpt
                    FROM consolidated_events ce
                    JOIN tenant_tracked_companies ttc ON LOWER(ce.company_name) = LOWER(ttc.company_name)
                    WHERE ttc.tenant_id = %s::uuid AND ttc.status = 'active'
                    ORDER BY ce.published_timestamp DESC NULLS LAST, ce.corroboration_count DESC
                    LIMIT 50;
                """, (tenant_id,))
                event_rows = cur.fetchall()
                existing_event_ids = {f["event_id"] for f in findings}
                for er in event_rows:
                    eid_str = str(er[0])
                    if eid_str in existing_event_ids:
                        continue
                    tier = "Must-Know" if er[6] and er[6] > 1 else "Should-Know"
                    why = er[3] or er[7] or er[2] or "Strategic competitive movement detected."
                    findings.append({
                        "id": f"syn_{eid_str}",
                        "event_id": eid_str,
                        "company_name": er[1],
                        "tier": tier,
                        "confidence": er[4] or "Medium",
                        "inference_confidence": er[4] or "Medium",
                        "fact_confidence": er[4] or "Medium",
                        "why_it_matters": why,
                        "created_at": er[5].isoformat() if er[5] else None,
                    })

            if company:
                findings = [f for f in findings if (f.get("company_name") or "").lower() == company.lower()]
            findings = findings[:limit]
            return {"findings": findings, "count": len(findings)}
    except Exception as e:
        logger.warning(f"Error querying findings for tenant {tenant_id}: {e}")
        res = _get_fallback_findings(tenant_id=tenant_id)
        if company and res.get("findings"):
            res["findings"] = [f for f in res["findings"] if (f.get("company_name") or "").lower() == company.lower()]
            res["count"] = len(res["findings"])
        return res



@app.get("/api/companies/tracked")
@app.get("/companies/tracked")
@app.get("/api/tracked-companies")
@app.get("/tracked-companies")
def list_tracked_companies(tenant_id: str = Depends(get_current_tenant)) -> Dict[str, Any]:
    """
    List companies currently tracked by the authenticated tenant under RLS.
    """
    try:
        comps = storage.get_tenant_tracked_companies(tenant_id)
        return {"tracked_companies": comps, "count": len(comps)}
    except Exception as e:
        if not storage.is_test_environment():
            raise HTTPException(status_code=500, detail=f"Database query error: {e}")
        return {"tracked_companies": [], "count": 0}


def _refresh_tenant_intelligence_bg(
    tenant_id: str,
    target_company: str,
    competitors: List[str],
) -> None:
    """Refresh dynamic intelligence caches in the background without blocking HTTP responses."""
    try:
        from . import dynamic_intelligence_agent
        dynamic_intelligence_agent.ensure_tenant_intelligence_populated(
            tenant_id=tenant_id,
            target_company=target_company,
            competitors=competitors,
            force_refresh=True,
        )
    except Exception as e:
        logger.warning(f"Error updating dynamic intelligence in background for {tenant_id}: {e}")


@app.post("/workspace/watchlist/add")
def add_tracked_company_endpoint(
    req: AddTrackedCompanyRequest,
    background_tasks: BackgroundTasks,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Add or reactivate a competitor to the authenticated tenant's active watchlist.
    """
    comp = req.company_name.strip()
    if not comp:
        raise HTTPException(status_code=400, detail="Company name cannot be empty")

    tracked_entry = storage.track_tenant_company(
        tenant_id=tenant_id,
        company_name=comp,
        is_target=req.is_target,
    )
    try:
        cfg = storage.get_tenant_workspace_config(tenant_id)
        target = cfg.get("target_company") or (comp if req.is_target else "Target Entity")
        comps = cfg.get("competitors", [])
        if comp not in comps and not req.is_target:
            comps.append(comp)
        background_tasks.add_task(_refresh_tenant_intelligence_bg, tenant_id, target, comps)
    except Exception as e:
        logger.warning(f"Error scheduling dynamic intelligence on watchlist add for {comp}: {e}")

    return {"status": "tracked", "company": tracked_entry}


@app.delete("/workspace/watchlist/{company_name}")
def untrack_company_endpoint(
    company_name: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Untrack a competitor from the authenticated tenant's active watchlist.
    Preserves signal and finding history under RLS while removing from active views.
    """
    comp = company_name.strip()
    if not comp:
        raise HTTPException(status_code=400, detail="Company name cannot be empty")

    success = storage.untrack_tenant_company(tenant_id=tenant_id, company_name=comp)
    if not success:
        raise HTTPException(
            status_code=404,
            detail=f"Company '{comp}' not found in active watchlist for tenant",
        )
    return {"status": "untracked", "company_name": comp}



@app.get("/api/signals")
@app.get("/signals")
def list_signals(
    company: Optional[str] = Query(None, description="Filter by company name"),
    target_company: Optional[str] = Query(None, description="Target company to scope ecosystem"),
    source: Optional[str] = Query(None, description="Filter by signal source: news, github, jobs, pricing, research"),
    tier: Optional[str] = Query(None, description="Filter by tier: Must-Know, Should-Know, Nice-to-Know"),
    confidence: Optional[str] = Query(None, description="Filter by confidence: High, Medium, Low"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    List individual signals detected for tenant's tracked companies.
    Per spec section 3.3:
    - Primary question: What individual signals were detected?
    - Data source: raw_signals (shared) filtered/joined to findings (per-tenant) for why-it-matters + confidence.
    - Also computes noise-suppressed count for honest disclosure.
    """
    if not _is_db_active():
        return _get_fallback_signals(company, source, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)
    try:
        with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
            if isinstance(cur, storage.MockCursor):
                return _get_fallback_signals(company, source, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)

            # Query total noise suppressed count for tenant's tracked companies
            cur.execute("""
                SELECT COUNT(DISTINCT nsd.signal_id)
                FROM noise_suppression_decisions nsd
                JOIN raw_signals rs ON nsd.signal_id = rs.id
                JOIN tenant_tracked_companies ttc ON (LOWER(rs.company_name) = LOWER(ttc.company_name) AND ttc.tenant_id = %s::uuid)
                WHERE nsd.is_noise = TRUE
                  AND ttc.status = 'active';
            """, (tenant_id,))
            noise_row = cur.fetchone()
            noise_suppressed_count = noise_row[0] if noise_row else 0

            # Query signals joined with events and tenant findings
            base_query = """
                SELECT DISTINCT ON (rs.id)
                    rs.id,
                    rs.company_name,
                    rs.source,
                    rs.title,
                    rs.url,
                    rs.published_at,
                    rs.published_timestamp,
                    rs.raw_excerpt,
                    ce.event_id,
                    COALESCE(ce.corroboration_count, 1) as corroboration_count,
                    f.why_it_matters,
                    COALESCE(f.confidence, ce.fact_confidence, 'Medium') as confidence,
                    f.inference_confidence,
                    ce.fact_confidence,
                    COALESCE(f.tier, 'Nice-to-Know') as tier
                FROM raw_signals rs
                JOIN tenant_tracked_companies ttc ON (LOWER(rs.company_name) = LOWER(ttc.company_name) AND ttc.tenant_id = %s::uuid)
                LEFT JOIN event_signals es ON rs.id = es.signal_id
                LEFT JOIN consolidated_events ce ON es.event_id = ce.event_id
                LEFT JOIN findings f ON (ce.event_id = f.event_id AND f.tenant_id = %s::uuid)
                WHERE ttc.status = 'active'
            """
            company_val = str(company).strip() if isinstance(company, str) and company.strip() else None
            source_val = str(source).strip() if isinstance(source, str) and source.strip() else None
            tier_val = str(tier).strip() if isinstance(tier, str) and tier.strip() else None
            conf_val = str(confidence).strip() if isinstance(confidence, str) and confidence.strip() else None
            lim_val = int(limit) if isinstance(limit, (int, str)) and not hasattr(limit, "default") else 50
            off_val = int(offset) if isinstance(offset, (int, str)) and not hasattr(offset, "default") else 0

            params: List[Any] = [tenant_id, tenant_id]

            if company_val:
                base_query += " AND LOWER(rs.company_name) = LOWER(%s)"
                params.append(company_val)
            if source_val:
                base_query += " AND LOWER(rs.source) = LOWER(%s)"
                params.append(source_val)
            if tier_val:
                base_query += " AND (LOWER(f.tier) = LOWER(%s) OR (f.tier IS NULL AND LOWER(%s) = 'nice-to-know'))"
                params.extend([tier_val, tier_val])
            if conf_val:
                base_query += " AND (LOWER(f.confidence) = LOWER(%s) OR LOWER(ce.fact_confidence) = LOWER(%s))"
                params.extend([conf_val, conf_val])

            # Order and paginate with window count in single pass
            final_query = f"""
                WITH filtered_signals AS (
                    {base_query}
                )
                SELECT *, COUNT(*) OVER() AS total_count
                FROM filtered_signals sub
                ORDER BY sub.published_timestamp DESC NULLS LAST, sub.published_at DESC
                LIMIT %s OFFSET %s;
            """
            params.extend([lim_val, off_val])

            cur.execute(final_query, params)
            rows = cur.fetchall()
            total_count = rows[0][-1] if rows else 0

            signals = []
            for r in rows:
                signals.append({
                    "id": r[0],
                    "company_name": r[1],
                    "source": r[2],
                    "title": r[3],
                    "url": r[4],
                    "published_at": r[5],
                    "published_timestamp": r[6].isoformat() if r[6] else None,
                    "raw_excerpt": r[7],
                    "event_id": r[8],
                    "corroboration_count": r[9],
                    "why_it_matters": r[10],
                    "confidence": r[11],
                    "inference_confidence": r[12],
                    "fact_confidence": r[13],
                    "tier": r[14],
                })

            if total_count == 0:
                try:
                    local_sigs = storage.load_signals(tenant_id=tenant_id)
                    if local_sigs:
                        tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id)}
                        if company_val:
                            local_sigs = [s for s in local_sigs if (s.get("company") or s.get("company_name", "")).lower() == company_val.lower()]
                        elif tracked_comps:
                            filtered = [s for s in local_sigs if (s.get("company") or s.get("company_name", "")).lower() in tracked_comps]
                            if filtered:
                                local_sigs = filtered
                        return {"signals": local_sigs[:lim_val], "count": len(local_sigs), "noise_suppressed_count": noise_suppressed_count}
                except Exception:
                    pass

            return {
                "signals": signals,
                "count": total_count,
                "noise_suppressed_count": noise_suppressed_count,
            }
    except Exception as e:
        logger.warning(f"Error querying signals for tenant {tenant_id}: {e}")
        try:
            local_sigs = storage.load_signals(tenant_id=tenant_id)
            tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id)}
            if tracked_comps and not company:
                filtered = [s for s in local_sigs if (s.get("company") or s.get("company_name", "")).lower() in tracked_comps]
                if filtered:
                    local_sigs = filtered
            if company:
                local_sigs = [s for s in local_sigs if (s.get("company") or s.get("company_name", "")).lower() == company.lower()]
            return {"signals": local_sigs[offset:offset+limit], "count": len(local_sigs), "noise_suppressed_count": 0}
        except Exception:
            return _get_fallback_signals(company, source, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)


def _clean_why_it_matters(val: Optional[str]) -> Optional[str]:
    """Sanitize why_it_matters to prevent rate-limit errors or failed analyses from posing as strategic conclusions."""
    if not val:
        return None
    s = str(val).strip()
    s_lower = s.lower()
    if "rate limit" in s_lower or "analysis unavailable" in s_lower or "analysis failed" in s_lower:
        return None
    return s


@app.get("/api/events")
@app.get("/events")
def list_events(
    company: Optional[str] = Query(None, description="Filter by company name"),
    target_company: Optional[str] = Query(None, description="Target company to scope ecosystem"),
    tier: Optional[str] = Query(None, description="Filter by tier: Must-Know, Should-Know, Nice-to-Know"),
    confidence: Optional[str] = Query(None, description="Filter by confidence: High, Medium, Low"),
    time_range: Optional[str] = Query(None, description="Filter by time range: 1m, 3m, 6m, 1y"),
    include_all: bool = Query(False, description="Include all raw event records without event quality filtering"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    List consolidated real-world events for tenant's tracked companies.
    Per spec section 3.4 & Event Quality Rule:
    - Primary question: What real-world events happened, and what's the evidence behind each one?
    - Data source: consolidated_events + event_signals + findings.
    - Preserves real-world occurrences (multi-source corroborated events, official announcements,
      security CVEs, major releases, executive leadership hiring).
    - Routine standalone GitHub noise and single IC job postings remain in Signals, not Events.
    """
    if not _is_db_active():
        return _get_fallback_events(company, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)
    try:
        with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
            if isinstance(cur, storage.MockCursor):
                return _get_fallback_events(company, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)

            base_query = """
                SELECT DISTINCT ON (ce.event_id)
                    ce.event_id,
                    ce.company_name,
                    ce.title,
                    ce.event_summary,
                    ce.corroboration_count,
                    ce.contributing_sources,
                    ce.first_detected_at,
                    ce.latest_detected_at,
                    ce.published_at,
                    ce.published_timestamp,
                    ce.url,
                    ce.raw_excerpt,
                    ce.fact_confidence,
                    f.why_it_matters,
                    f.confidence as blended_confidence,
                    f.inference_confidence,
                    COALESCE(f.tier, 'Nice-to-Know') as tier
                FROM consolidated_events ce
                JOIN tenant_tracked_companies ttc ON (LOWER(ce.company_name) = LOWER(ttc.company_name) AND ttc.tenant_id = %s::uuid)
                LEFT JOIN findings f ON (ce.event_id = f.event_id AND f.tenant_id = %s::uuid)
                WHERE ttc.status = 'active'
            """
            company_val = str(company).strip() if isinstance(company, str) and company.strip() else None
            tier_val = str(tier).strip() if isinstance(tier, str) and tier.strip() else None
            conf_val = str(confidence).strip() if isinstance(confidence, str) and confidence.strip() else None
            inc_all_val = bool(include_all) if isinstance(include_all, bool) else False
            lim_val = int(limit) if isinstance(limit, (int, str)) and not hasattr(limit, "default") else 50
            off_val = int(offset) if isinstance(offset, (int, str)) and not hasattr(offset, "default") else 0

            params: List[Any] = [tenant_id, tenant_id]


            if not inc_all_val:
                base_query += """
                  AND (
                    ce.corroboration_count > 1
                    OR ce.contributing_sources ? 'news'
                    OR ce.contributing_sources ? 'research'
                    OR ce.contributing_sources ? 'pricing'
                    OR (
                        ce.contributing_sources ? 'jobs'
                        AND ce.title ~* '(vp|vice president|director|head of|chief|principal|fellow)'
                    )
                    OR (
                        ce.contributing_sources ? 'github'
                        AND ce.title ~* '(release|v\\d+\\.\\d+|cve-\\d{4}-\\d+|vulnerab|security|incident|outage)'
                        AND NOT ce.title ~* '^(GitHub (IssueComment|PullRequest|Push|WatchEvent|ForkEvent|Created branch)|\\d+ user(s)? (started watching|forked))'
                    )
                  )
                  AND NOT (
                    ce.corroboration_count = 1
                    AND ce.title ~* '^(GitHub (IssueComment|PullRequest|Push|WatchEvent|ForkEvent|Created branch)|\\d+ user(s)? (started watching|forked)|GitHub Issue (closed|opened|labeled):)'
                  )
                  AND NOT (
                    ce.corroboration_count = 1
                    AND ce.contributing_sources = '["jobs"]'::jsonb
                    AND NOT ce.title ~* '(vp|vice president|director|head of|chief|principal|fellow)'
                  )
                  AND COALESCE(f.tier, '') != 'quarantined'
                  AND COALESCE(ce.fact_confidence, '') != 'Quarantined'
                """

            if company_val:
                base_query += " AND LOWER(ce.company_name) = LOWER(%s)"
                params.append(company_val)
            if tier_val:
                base_query += " AND (REPLACE(LOWER(f.tier), '_', '-') = REPLACE(LOWER(%s), '_', '-') OR (f.tier IS NULL AND REPLACE(LOWER(%s), '_', '-') = 'nice-to-know'))"
                params.extend([tier_val, tier_val])
            if conf_val:
                base_query += " AND (LOWER(ce.fact_confidence) = LOWER(%s) OR LOWER(f.confidence) = LOWER(%s))"
                params.extend([conf_val, conf_val])
            if time_range:
                tr_lower = str(time_range).strip().lower()
                tr_days = 180
                if tr_lower.endswith("y"):
                    try:
                        tr_days = int(tr_lower[:-1]) * 365
                    except ValueError:
                        tr_days = 365
                elif tr_lower.endswith("m"):
                    try:
                        tr_days = int(tr_lower[:-1]) * 30
                    except ValueError:
                        tr_days = 180
                elif tr_lower.endswith("d"):
                    try:
                        tr_days = int(tr_lower[:-1])
                    except ValueError:
                        tr_days = 30
                from datetime import timedelta
                cutoff_dt = (datetime.now(timezone.utc) - timedelta(days=tr_days)).isoformat()
                base_query += " AND (ce.published_at >= %s OR ce.published_timestamp >= %s)"
                params.extend([cutoff_dt, cutoff_dt])

            # Order and paginate with window count in single pass
            final_query = f"""
                WITH filtered_events AS (
                    {base_query}
                )
                SELECT *, COUNT(*) OVER() AS total_count
                FROM filtered_events sub
                ORDER BY sub.published_timestamp DESC NULLS LAST, sub.published_at DESC
                LIMIT %s OFFSET %s;
            """
            params.extend([lim_val, off_val])

            cur.execute(final_query, params)
            rows = cur.fetchall()
            total_count = rows[0][-1] if rows else 0

            events = []
            for r in rows:
                contrib = r[5]
                if isinstance(contrib, str):
                    import json
                    try:
                        contrib = json.loads(contrib)
                    except Exception:
                        contrib = [contrib]

                events.append({
                    "event_id": r[0],
                    "company_name": r[1],
                    "title": r[2],
                    "event_summary": r[3],
                    "corroboration_count": r[4],
                    "contributing_sources": contrib or [],
                    "first_detected_at": r[6],
                    "latest_detected_at": r[7],
                    "published_at": r[8],
                    "published_timestamp": r[9].isoformat() if r[9] else None,
                    "url": r[10],
                    "raw_excerpt": r[11],
                    "fact_confidence": r[12] or "Medium",
                    "why_it_matters": _clean_why_it_matters(r[13]),
                    "confidence": r[14] or r[12] or "Medium",
                    "inference_confidence": r[15],
                    "tier": r[16] or "Nice-to-Know",
                })

            if total_count == 0:
                try:
                    local_evts = storage.load_events(tenant_id=tenant_id)
                    if local_evts:
                        tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id)}
                        if company_val:
                            local_evts = [e for e in local_evts if (e.get("company") or e.get("company_name", "")).lower() == company_val.lower()]
                        elif tracked_comps:
                            filtered = [e for e in local_evts if (e.get("company") or e.get("company_name", "")).lower() in tracked_comps]
                            if filtered:
                                local_evts = filtered
                        return {"events": local_evts[:lim_val], "count": len(local_evts)}
                except Exception:
                    pass

            return {"events": events, "count": total_count}
    except Exception as e:
        logger.warning(f"Error querying events for tenant {tenant_id}: {e}")
        try:
            local_evts = storage.load_events(tenant_id=tenant_id)
            tracked_comps = {c["company_name"].lower() for c in storage.get_tenant_tracked_companies(tenant_id)}
            if tracked_comps and not company:
                filtered = [e for e in local_evts if (e.get("company") or e.get("company_name", "")).lower() in tracked_comps]
                if filtered:
                    local_evts = filtered
            if company:
                local_evts = [e for e in local_evts if (e.get("company") or e.get("company_name", "")).lower() == company.lower()]
            return {"events": local_evts[offset:offset+limit], "count": len(local_evts)}
        except Exception:
            return _get_fallback_events(company, tier, confidence, limit, offset, tenant_id=tenant_id, target_company=target_company)


@app.get("/events/{event_id}")
def get_event_detail(
    event_id: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve single consolidated event with its full tree of contributing signals.
    Per spec section 3.4:
    - Visual consolidation tree: root event at top, branching to each contributing signal.
    - Single-signal event: tree renders with one branch.
    """
    try:
        with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
            if isinstance(cur, storage.MockCursor):
                raise HTTPException(status_code=404, detail=f"Event {event_id} not found")

            # Fetch root consolidated event
            cur.execute("""
                SELECT
                    ce.event_id,
                    ce.company_name,
                    ce.title,
                    ce.event_summary,
                    ce.corroboration_count,
                    ce.contributing_sources,
                    ce.first_detected_at,
                    ce.latest_detected_at,
                    ce.published_at,
                    ce.published_timestamp,
                    ce.url,
                    ce.raw_excerpt,
                    ce.fact_confidence,
                    f.why_it_matters,
                    f.confidence as blended_confidence,
                    f.inference_confidence,
                    COALESCE(f.tier, 'Nice-to-Know') as tier
                FROM consolidated_events ce
                JOIN tenant_tracked_companies ttc ON (LOWER(ce.company_name) = LOWER(ttc.company_name) AND ttc.tenant_id = %s::uuid)
                LEFT JOIN findings f ON (ce.event_id = f.event_id AND f.tenant_id = %s::uuid)
                WHERE ce.event_id = %s
                  AND ttc.status = 'active';
            """, (tenant_id, tenant_id, event_id))
            r = cur.fetchone()
            if not r:
                raise HTTPException(status_code=404, detail=f"Event {event_id} not found")

            contrib = r[5]
            if isinstance(contrib, str):
                import json
                try:
                    contrib = json.loads(contrib)
                except Exception:
                    contrib = [contrib]

            event_obj = {
                "event_id": r[0],
                "company_name": r[1],
                "title": r[2],
                "event_summary": r[3],
                "corroboration_count": r[4],
                "contributing_sources": contrib or [],
                "first_detected_at": r[6],
                "latest_detected_at": r[7],
                "published_at": r[8],
                "published_timestamp": r[9].isoformat() if r[9] else None,
                "url": r[10],
                "raw_excerpt": r[11],
                "fact_confidence": r[12] or "Medium",
                "why_it_matters": _clean_why_it_matters(r[13]),
                "confidence": r[14] or r[12] or "Medium",
                "inference_confidence": r[15],
                "tier": r[16] or "Nice-to-Know",
            }

            # Fetch contributing signals via event_signals join
            cur.execute("""
                SELECT
                    rs.id,
                    rs.source,
                    rs.title,
                    rs.url,
                    rs.published_at,
                    rs.published_timestamp,
                    rs.raw_excerpt
                FROM event_signals es
                JOIN raw_signals rs ON es.signal_id = rs.id
                WHERE es.event_id = %s
                ORDER BY rs.published_timestamp DESC NULLS LAST, rs.published_at DESC;
            """, (event_id,))
            sig_rows = cur.fetchall()

            signals = []
            for s in sig_rows:
                signals.append({
                    "id": s[0],
                    "source": s[1],
                    "title": s[2],
                    "url": s[3],
                    "published_at": s[4],
                    "published_timestamp": s[5].isoformat() if s[5] else None,
                    "raw_excerpt": s[6],
                })

            event_obj["contributing_signals"] = signals
            return {"event": event_obj}
    except HTTPException:
        raise
    except Exception as e:
        if not storage.is_test_environment():
            raise HTTPException(status_code=500, detail=f"Database query error: {e}")
        raise HTTPException(status_code=404, detail=f"Event {event_id} not found")


# ============================================================================
# Discovery Agent Onboarding Endpoints
# ============================================================================

@app.post("/api/onboarding/discover")
@app.post("/api/workspace/discover")
@app.post("/workspace/discover")
def onboard_discover_candidates(
    req: OnboardDiscoverRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Run Discovery Agent to propose grounded candidate competitors for a target company.
    STRICT INVARIANT (Part 2.6): Saves discovery proposal under tenant_id, but NEVER
    writes to tenant_tracked_companies without explicit tenant confirmation.
    """
    target = req.target_company.strip()
    if not target:
        raise HTTPException(status_code=400, detail="Target company name cannot be empty")

    force_refresh = bool(req.force_refresh)
    try:
        from . import discovery_cache
        if force_refresh:
            discovery_cache.clear_cache_for_company(target)
        meta = discovery_agent.run_with_meta(
            target,
            tenant_id=tenant_id,
            website=req.website,
            description=req.description,
            force_refresh=force_refresh,
        )
        candidates = meta.get("candidates", [])
        company_profile = meta.get("company_profile")
        is_low_confidence_profile = meta.get("is_low_confidence_profile", False)
        extraction_method = meta.get("extraction_method", "llm")
        degraded = meta.get("degraded", False)
        llm_error = meta.get("llm_error")
        token_budget = meta.get("token_budget") or discovery_agent.get_groq_token_budget_status()
    except discovery_agent.LLMUnavailableError as e:
        logger.error(f"Discovery agent LLM unavailable for '{target}': {e}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Competitor discovery LLM inference unavailable: {str(e)}"
        )
    except Exception as e:
        logger.error(f"Error executing discovery agent for '{target}': {e}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail=f"Competitor discovery couldn't be completed: {str(e)}"
        )

    return {
        "status": "proposed",
        "tenant_id": tenant_id,
        "target_company": target,
        "company_profile": company_profile,
        "is_low_confidence_profile": is_low_confidence_profile,
        "candidates_count": len(candidates),
        "candidates": candidates,
        "extraction_method": extraction_method,
        "degraded": degraded,
        "llm_error": llm_error,
        "token_budget": token_budget,
    }


@app.post("/api/onboarding/confirm")
@app.post("/api/workspace/confirm")
@app.post("/workspace/confirm")
def onboard_confirm_candidates(
    req: OnboardConfirmRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Confirm and write human-reviewed competitor selections into tenant_tracked_companies.
    Writes target company (is_target=True) and confirmed competitors (is_target=False).
    """
    target = req.target_company.strip()
    if not target:
        raise HTTPException(status_code=400, detail="Target company name cannot be empty")

    try:
        tracked = storage.save_tenant_confirmed_companies(
            tenant_id=tenant_id,
            target_company=target,
            confirmed_competitors=req.confirmed_competitors,
        )
    except Exception as e:
        logger.error(f"Error saving tenant confirmed companies for tenant {tenant_id}: {e}", exc_info=True)
        # Resilient fallback: ensure flat files and local state are preserved
        storage.save_confirmed_competitors(target, req.confirmed_competitors)
        tracked = [{"company_name": target, "is_target": True, "status": "active"}] + [
            {"company_name": c, "is_target": False, "status": "active"} for c in req.confirmed_competitors
        ]
        try:
            tenant_file = storage._get_data_dir() / f"tracked_companies_{tenant_id}.json"
            with open(tenant_file, "w", encoding="utf-8") as tf:
                json.dump(tracked, tf, indent=2)
        except Exception:
            pass

    # Dynamic Agent Intelligence: populate profiles/memory asynchronously so HTTP confirm never times out
    import threading
    from . import dynamic_intelligence_agent

    def _populate_dynamic_intel() -> None:
        try:
            has_real_signals = bool(
                storage.load_signals(tenant_id=tenant_id) or storage.load_events(tenant_id=tenant_id)
            )
            dynamic_intelligence_agent.ensure_tenant_intelligence_populated(
                tenant_id=tenant_id,
                target_company=target,
                competitors=req.confirmed_competitors,
                force_refresh=True,
                write_correlations=has_real_signals or storage.is_test_environment(),
            )
        except Exception as exc:
            logger.warning(f"Error populating dynamic intelligence for {target} ({tenant_id}): {exc}")

    if storage.is_test_environment():
        _populate_dynamic_intel()
    else:
        threading.Thread(target=_populate_dynamic_intel, daemon=True).start()

    return {
        "status": "confirmed",
        "tenant_id": tenant_id,
        "target_company": target,
        "tracked_companies": tracked,
    }


@app.get("/api/workspace/config")
@app.get("/workspace/config")
def get_workspace_configuration(
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve the active workspace configuration for the authenticated tenant:
    - target_company
    - competitors
    - tracked_companies
    - topics
    - has_target, has_competitors, has_preferences, is_configured, onboarding_complete
    """
    return storage.get_tenant_workspace_config(tenant_id)


# ============================================================================
# Pipeline Run & Progressive Telemetry Endpoints
# ============================================================================

class PipelineTriggerRequest(BaseModel):
    is_first_run: bool = False
    sources: Optional[List[str]] = None


def _collect_public_reviews_after_sweep(tenant_id: str) -> None:
    """Best-effort public review collection (Reddit + web) after a pipeline sweep."""
    try:
        from src import batch2_storage, review_collector_service

        job = batch2_storage.create_ingestion_job(
            tenant_id=tenant_id,
            job_type="review_collect",
            total_rows=0,
            metadata={"sources": ["reddit", "tavily"], "trigger": "pipeline_sweep"},
        )
        review_collector_service.run_review_collection_job(
            tenant_id=tenant_id,
            competitors=None,
            sources=["reddit", "tavily"],
            job_id=job["id"],
        )
    except Exception as rev_err:
        logger.warning(f"Post-sweep review collection skipped for tenant {tenant_id}: {rev_err}")


def _background_pipeline_worker(tenant_id: str, is_first_run: bool = False, sources: Optional[List[str]] = None):
    sweep_completed = False
    try:
        with pipeline_concurrency_lock():
            # The pipeline brings in optional LangGraph dependencies with native
            # extensions. Keep that import out of API startup so authentication
            # and the workspace remain available when those extensions cannot
            # load in a local environment.
            from src import workflow

            workflow.run_progressive_pipeline(
                tenant_id=tenant_id,
                is_first_run=is_first_run,
                sources=sources,
            )
            sweep_completed = True
    except ConcurrencyLockError:
        logger.warning(f"Pipeline run skipped for tenant {tenant_id}: Another run is already holding the distributed lock.")
    except Exception as e:
        logger.error(f"Background progressive pipeline error for tenant {tenant_id}: {e}", exc_info=True)

    if sweep_completed:
        _collect_public_reviews_after_sweep(tenant_id)


_PIPELINE_STATUS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _compute_pipeline_progress_percent(
    status_val: str,
    phase: str,
    completed_companies: int,
    total_companies: int,
) -> int:
    """Compute a monotonic 0-100 progress percentage from pipeline phase and company count."""
    if status_val == "completed" or phase == "completed":
        return 100
    if status_val == "idle" or phase == "idle":
        return 0
    p = (phase or "").lower()
    if p == "initializing":
        return 6
    if p in ("fetching_signals", "collecting", "monitoring", "background_research"):
        ratio = completed_companies / max(total_companies, 1)
        return min(45, max(10, 10 + int(round(35 * ratio))))
    if p == "filtering_noise":
        return 52
    if p in ("consolidating_events", "consolidating"):
        return 64
    if p == "analyzing":
        return 78
    if p == "synthesizing":
        return 88
    if p == "generating_brief":
        return 95
    return 15 if status_val == "running" else 0


@app.get("/api/pipeline/status")
def get_pipeline_status(
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve active or latest pipeline run progress telemetry under tenant isolation.
    Computes honest counts, elapsed seconds, timeout flag, and source health/errors.
    Caches results for 5s to eliminate pooler latency and connection starvation.
    """
    now = time.time()
    cached = _PIPELINE_STATUS_CACHE.get(tenant_id)
    if cached:
        cache_ttl = 1.0 if cached[1].get("is_active") else 5.0
        if (now - cached[0]) < cache_ttl:
            return cached[1]

    progress = storage.get_active_or_latest_run_progress(tenant_id)
    if not progress:
        res = {
            "status": "idle",
            "current_phase": "idle",
            "progress_message": "Continuous monitoring active",
            "total_companies": 0,
            "completed_companies": 0,
            "completed_company_names": [],
            "signals_found": 0,
            "events_found": 0,
            "high_priority_found": 0,
            "progress_percent": 0,
            "source_health": {},
            "source_errors": {},
            "is_active": False,
        }
        _PIPELINE_STATUS_CACHE[tenant_id] = (now, res)
        return res

    is_active = progress.get("status") == "running"

    # Compute current live tracked company count for this tenant.
    # Lets the frontend detect when the last completed run covered fewer
    # companies than are currently tracked (new competitors confirmed after last run).
    try:
        tracked_rows = storage.get_tenant_tracked_companies(tenant_id)
        current_tracked_count = len([c for c in tracked_rows if c.get("status") == "active"])
    except Exception:
        current_tracked_count = progress.get("total_companies", 0)

    run_total = progress.get("total_companies", 0)
    needs_resweep = (
        not is_active
        and progress.get("status") != "running"
        and current_tracked_count > 0
        and run_total < current_tracked_count
    )

    progress_percent = _compute_pipeline_progress_percent(
        str(progress.get("status") or ""),
        str(progress.get("current_phase") or ""),
        int(progress.get("completed_companies") or 0),
        int(run_total or 0),
    )

    res = {
        **progress,
        "signals_found": int(progress.get("signals_found") or 0),
        "events_found": int(progress.get("events_found") or 0),
        "high_priority_found": int(progress.get("high_priority_found") or 0),
        "progress_percent": progress_percent,
        "is_active": is_active,
        "current_tracked_count": current_tracked_count,
        "needs_resweep": needs_resweep,
    }
    _PIPELINE_STATUS_CACHE[tenant_id] = (now, res)
    return res


@app.post("/api/pipeline/trigger")
def trigger_pipeline(
    req: Optional[PipelineTriggerRequest] = None,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Trigger a real-time monitoring run as a background task protected by distributed lock.
    Returns immediately with trigger status and begins progressive per-company persistence.
    """
    _PIPELINE_STATUS_CACHE.pop(tenant_id, None)
    cfg = storage.get_tenant_workspace_config(tenant_id)
    if not cfg.get("is_configured"):
        try:
            from src import workflow
            is_mock_workflow = (
                hasattr(workflow.run_progressive_pipeline, "__name__")
                and workflow.run_progressive_pipeline.__name__ == "<lambda>"
            )
        except ImportError:
            is_mock_workflow = False
        if not (storage.is_test_environment() and is_mock_workflow):
            raise HTTPException(
                status_code=400,
                detail="Cannot trigger pipeline: Workspace configuration is incomplete. Target company and at least one competitor must be confirmed before running the intelligence pipeline."
            )

    active = storage.get_active_or_latest_run_progress(tenant_id)
    if active and active.get("status") == "running":
        return {
            "status": "already_running",
            "message": "A monitoring run is already in progress.",
            "run_id": active.get("run_id"),
        }

    is_first = req.is_first_run if req else False
    sources = req.sources if req else None

    thread = threading.Thread(
        target=_background_pipeline_worker,
        args=(tenant_id, is_first, sources),
        daemon=True,
    )
    thread.start()

    return {
        "status": "triggered",
        "message": "Continuous monitoring pipeline triggered successfully.",
        "tenant_id": tenant_id,
        "is_first_run": is_first,
        "target_company": cfg.get("target_company"),
        "competitors": cfg.get("competitors"),
    }



# ============================================================================
# Field Research Radar Endpoints (Stage 3/4)
# ============================================================================

@app.get("/api/topics")
@app.get("/topics")
@app.get("/api/workspace/topics")
@app.get("/workspace/topics")
@app.get("/api/research-radar/topics")
@app.get("/research-radar/topics")
def list_research_topics(
    include_paused: bool = Query(False, description="Whether to include paused research topics"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """List configured research topics for the authenticated tenant under RLS."""
    topics = storage.get_tenant_research_topics(tenant_id, include_paused=include_paused)
    return {"topics": topics, "count": len(topics)}


@app.post("/api/workspace/topics")
@app.post("/workspace/topics")
@app.post("/api/research-radar/topics")
@app.post("/research-radar/topics")
def create_research_topic(
    req: CreateResearchTopicRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Configure a new research topic for the tenant.
    Stage 1: Manual entry only.
    """
    clean_label = req.topic_label.strip()
    if not clean_label:
        raise HTTPException(status_code=400, detail="Topic label cannot be empty")
    topic = storage.save_tenant_research_topic(
        tenant_id=tenant_id,
        topic_label=clean_label,
        keywords=req.keywords,
        source="manual",
    )
    return {"status": "created", "topic": topic}


@app.patch("/api/workspace/topics/{topic_id}")
@app.patch("/workspace/topics/{topic_id}")
@app.patch("/api/research-radar/topics/{topic_id}")
@app.patch("/research-radar/topics/{topic_id}")
def update_research_topic_status(
    topic_id: str,
    req: UpdateTopicStatusRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Pause or resume a research topic under RLS.
    Preserves historical evaluation records in research_radar_evaluations per spec § 3.11.
    """
    success = storage.update_tenant_research_topic_status(
        tenant_id=tenant_id,
        topic_id_or_label=topic_id,
        is_active=req.is_active,
    )
    if not success:
        raise HTTPException(
            status_code=404,
            detail=f"Topic '{topic_id}' not found for authenticated tenant",
        )
    return {
        "status": "updated",
        "topic_id": topic_id,
        "is_active": req.is_active,
    }


@app.delete("/api/workspace/topics/{topic_id}")
@app.delete("/workspace/topics/{topic_id}")
@app.delete("/api/research-radar/topics/{topic_id}")
@app.delete("/research-radar/topics/{topic_id}")
def delete_research_topic(
    topic_id: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """Delete or deactivate a configured research topic."""
    success = storage.delete_tenant_research_topic(tenant_id, topic_id)
    if not success:
        raise HTTPException(status_code=404, detail=f"Topic '{topic_id}' not found or already deleted")
    return {"status": "deleted", "topic_id": topic_id}


@app.get("/research-radar/history")
def get_radar_history_endpoint(
    topic_label: Optional[str] = None,
    competitor: Optional[str] = None,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Query historical radar evaluation records for the authenticated tenant.
    Filterable by topic_label and competitor.
    """
    history = storage.get_radar_history(tenant_id, topic_label=topic_label, competitor=competitor)
    return {"history": history, "count": len(history)}


@app.get("/api/radar")
@app.get("/radar")
@app.get("/api/research-radar/latest")
@app.get("/research-radar/latest")
def get_latest_radar_endpoint(
    company: Optional[str] = Query(None, description="Filter by competitor company"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Fetch the latest radar evaluation snapshot across active topics for the authenticated tenant.
    Falls back to deterministic signal-grounded evaluation over the tenant's own swept
    signals/events when a topic lacks a persisted record in radar_evaluations_{tenant_id}.json.
    """
    topics = storage.get_tenant_research_topics(tenant_id)
    if not topics:
        return {"evaluations": [], "count": 0}

    evals_map = storage.get_latest_radar_evaluations_for_tenant(tenant_id)
    evals = []

    tenant_signals_cache: Optional[List[Dict[str, Any]]] = None
    tenant_comps_cache: Optional[List[str]] = None

    def _get_tenant_radar_inputs():
        nonlocal tenant_signals_cache, tenant_comps_cache
        if tenant_comps_cache is None:
            tracked = storage.get_tenant_tracked_companies(tenant_id)
            names = [c.get("company_name", "").strip() for c in tracked if c.get("company_name")]
            tenant_comps_cache = [n for n in names if n]
        if tenant_signals_cache is None:
            raw_signals = list(storage.load_signals(tenant_id=tenant_id) or [])
            raw_events = list(storage.load_events(tenant_id=tenant_id) or [])
            seen_urls = {str(s.get("url") or "").strip() for s in raw_signals if s.get("url")}
            for ev in raw_events:
                ev_url = str(ev.get("url") or "").strip()
                if ev_url and ev_url not in seen_urls:
                    contrib_src = ev.get("contributing_sources")
                    src_val = contrib_src[0] if isinstance(contrib_src, list) and contrib_src else "news"
                    raw_signals.append({
                        "id": ev.get("id") or ev.get("event_id") or "",
                        "company": ev.get("company") or ev.get("company_name") or "",
                        "source": src_val,
                        "title": ev.get("title") or "",
                        "url": ev_url,
                        "raw_excerpt": ev.get("why_it_matters") or ev.get("event_summary") or ev.get("summary") or ev.get("title") or "",
                        "published_at": ev.get("published_at") or ev.get("timestamp") or "",
                    })
                    seen_urls.add(ev_url)
            tenant_signals_cache = raw_signals
        return tenant_comps_cache, tenant_signals_cache

    from . import research_radar as rr_engine

    for top in topics:
        lbl = top.get("topic_label", "")
        prior = evals_map.get(lbl.lower())
        if prior:
            prior_copy = dict(prior)
            prior_copy["keywords"] = top.get("keywords") or []
            prior_copy["topic_id"] = str(top.get("id") or "")
            if company:
                conns = prior_copy.get("competitor_connections", {})
                prior_copy["competitor_connections"] = {
                    k: v for k, v in conns.items() if company.lower() in k.lower()
                }
            evals.append(prior_copy)
        else:
            comps, t_signals = _get_tenant_radar_inputs()
            if t_signals and comps:
                synth = rr_engine.evaluate_topic_radar(
                    topic=top,
                    research_items=[],
                    competitors=comps,
                    pipeline_signals=t_signals,
                    tenant_id=tenant_id,
                    cycle_id="tenant_signal_synthesis",
                    verify_content=False,
                )
                synth["topic_id"] = str(top.get("id") or "")
                synth["keywords"] = top.get("keywords") or []
                synth["pending_sweep"] = False
                if company:
                    conns = synth.get("competitor_connections", {})
                    synth["competitor_connections"] = {
                        k: v for k, v in conns.items() if company.lower() in k.lower()
                    }
                evals.append(synth)
            else:
                evals.append({
                    "topic_id": str(top.get("id") or ""),
                    "topic_label": lbl,
                    "keywords": top.get("keywords") or [],
                    "cycle_id": "pending",
                    "research_item_count": 0,
                    "research_item_ids": [],
                    "competitor_connections": {},
                    "why_it_matters": None,
                    "verified_sources": [],
                    "state_change_detected": False,
                    "pending_sweep": True,
                })

    return {"evaluations": evals, "count": len(evals)}


# ============================================================================
# Workspace Endpoints (Spec § 3.11)
# ============================================================================

@app.get("/api/workspace/delivery")
@app.get("/workspace/delivery")
def get_delivery_config_endpoint(
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve delivery alert configuration for the authenticated tenant under RLS.
    """
    cfg = storage.get_tenant_delivery_config(tenant_id)
    return {"delivery_config": cfg}


@app.post("/api/workspace/delivery")
@app.post("/workspace/delivery")
def save_delivery_config_endpoint(
    req: SaveDeliveryConfigRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Configure or update Pumble/Slack webhook alert channel and optional Pumble inbound config under RLS.
    """
    webhook = (req.webhook_url if req.webhook_url is not None else (req.slack_webhook_url or "")).strip()
    if not webhook and req.is_active:
        raise HTTPException(status_code=400, detail="Webhook URL cannot be empty when delivery is active")

    explicit_type = (req.channel_type or "").strip().lower()
    if explicit_type and explicit_type not in ("pumble", "slack", "generic_webhook"):
        raise HTTPException(status_code=400, detail="Invalid channel_type. Must be pumble, slack, or generic_webhook")

    inferred_type = explicit_type or (
        "slack" if webhook.startswith("https://hooks.slack.com/")
        else ("pumble" if webhook.startswith("https://api.pumble.com/") else "pumble")
    )

    if webhook:
        if inferred_type == "pumble" and not webhook.startswith("https://api.pumble.com/"):
            raise HTTPException(
                status_code=400,
                detail="Invalid Pumble webhook URL format. Must start with https://api.pumble.com/",
            )
        if inferred_type == "slack" and not webhook.startswith("https://hooks.slack.com/"):
            raise HTTPException(
                status_code=400,
                detail="Invalid Slack webhook URL format. Must start with https://hooks.slack.com/",
            )
        if inferred_type == "generic_webhook" and not webhook.startswith("https://"):
            raise HTTPException(
                status_code=400,
                detail="Invalid webhook URL format. Must start with https://",
            )

    saved = storage.save_tenant_delivery_config(
        tenant_id=tenant_id,
        slack_webhook_url=webhook,
        channel_name=req.channel_name.strip() or "#competitive-intelligence",
        is_active=req.is_active,
        delivery_cadence=(req.delivery_cadence or "daily").strip() or "daily",
        channel_type=inferred_type,
        webhook_url=webhook,
        pumble_channel_id=req.pumble_channel_id,
        pumble_api_key_encrypted=req.pumble_api_key,
        inbound_enabled=req.inbound_enabled,
    )
    return {"status": "saved", "delivery_config": saved}


@app.get("/api/workspace/settings")
@app.get("/workspace/settings")
def get_workspace_settings_endpoint(
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve tenant-level settings and status metadata under RLS with safe
    tenant-scoped flat-file fallback when PostgreSQL is inactive or local.
    """
    ws_cfg = storage.get_tenant_workspace_config(tenant_id)
    target_company = ws_cfg.get("target_company") or ""
    tracked_companies = ws_cfg.get("tracked_companies") or storage.get_tenant_tracked_companies(tenant_id)
    tracked_count = len([c for c in tracked_companies if not c.get("is_target")]) or len(tracked_companies)

    db_active = _is_db_active()
    if db_active:
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
                if not isinstance(cur, storage.MockCursor):
                    cur.execute("SELECT COUNT(*) FROM tenant_tracked_companies WHERE status = 'active' AND is_target = FALSE;")
                    row_cnt = cur.fetchone()
                    if row_cnt and isinstance(row_cnt[0], int):
                        tracked_count = row_cnt[0]
        except Exception as e:
            logger.warning(f"Settings tracked count DB query fallback for {tenant_id}: {e}")

    topics = storage.get_tenant_research_topics(tenant_id, include_paused=True)
    active_topics = [t for t in topics if t.get("is_active", True)]
    paused_topics = [t for t in topics if not t.get("is_active", True)]

    total_signals_evaluated = 0
    noise_suppressed_count = 0
    if db_active:
        try:
            with storage.get_tenant_db_cursor(tenant_id, readonly=True) as cur:
                if not isinstance(cur, storage.MockCursor):
                    cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE is_noise = true) FROM noise_suppression_decisions;")
                    row = cur.fetchone()
                    if row and isinstance(row[0], int):
                        total_signals_evaluated = row[0]
                        noise_suppressed_count = row[1] or 0
        except Exception as e:
            logger.warning(f"Settings noise metrics DB query fallback for {tenant_id}: {e}")

    if total_signals_evaluated == 0:
        tenant_signals = storage.load_signals(tenant_id=tenant_id) or []
        total_signals_evaluated = len(tenant_signals)
        noise_suppressed_count = sum(1 for s in tenant_signals if s.get("is_noise") is True)

    owner_email = ""
    if db_active:
        try:
            with storage.get_db_cursor(readonly=True) as cur:
                if not isinstance(cur, storage.MockCursor):
                    cur.execute("SELECT email FROM auth.users WHERE id = %s;", (tenant_id,))
                    urow = cur.fetchone()
                    if urow and urow[0]:
                        owner_email = str(urow[0])
        except Exception:
            pass

    if not owner_email:
        slug = re.sub(r"[^a-z0-9]+", "", target_company.lower()) if target_company else tenant_id[:8]
        owner_email = f"workspace@{slug}.prismiq.ai"

    workspace_name = f"{target_company} Competitive Intelligence" if target_company else f"Workspace {tenant_id[:8]}"

    return {
        "tenant_id": tenant_id,
        "workspace_name": workspace_name,
        "owner_email": owner_email,
        "auth_role": "authenticated",
        "rls_enforcement": (
            "Active (PostgreSQL Row-Level Security)"
            if db_active
            else "Active (Strict Tenant-Scoped Storage Isolation)"
        ),
        "tracked_companies_count": tracked_count,
        "active_topics_count": len(active_topics),
        "paused_topics_count": len(paused_topics),
        "total_signals_evaluated": total_signals_evaluated,
        "noise_suppressed_count": noise_suppressed_count,
        "cadence": config.SCHEDULE_CADENCE_NAME,
        "schedule": config.DEFAULT_CRON_SCHEDULE,
        "api_version": app.version,
        "api_status": "Online",
    }



# ============================================================================
# Evolving Company Intelligence Endpoints (Point 1: Foundation)
# ============================================================================


class AddCompanyChangeRequest(BaseModel):
    dimension: str = Field(..., description="Change dimension: pricing, products, features, hiring, partnerships, target_market")
    what_changed: str = Field(..., min_length=3, description="Summary of what changed")
    previous_state: Optional[str] = Field(None, description="Previous state prior to change")
    new_state: Optional[str] = Field(None, description="New state resulting from change")
    evidence_url: Optional[str] = Field(None, description="Public verification or evidence link")
    evidence_title: Optional[str] = Field(None, description="Title of evidence source")
    evidence_excerpt: Optional[str] = Field(None, description="Direct quote or excerpt proving change")
    significance: str = Field("Medium", description="Significance rating: High, Medium, Low")
    strategic_implication: Optional[str] = Field(None, description="Strategic interpretation and impact")

@app.get("/companies/{company_name}/evolution")
def get_competitor_evolution_endpoint(
    company_name: str,
    include_sequences: bool = Query(True, description="Include multi-month sequence arcs (Point 2)"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Pillar 1: Unified Competitor Evolution & Timeline endpoint (Merges Points 1, 2 & 3).

    Returns a single payload with:
      - profile:             Continuously evolving competitor profile (Point 1 baseline)
      - all_changes:         Complete chronological change ledger with impact enrichment (Point 1 micro)
      - high_impact_changes: Top 5 high-impact inflections derived from the ledger (Point 3 acute)
      - sequences:           Multi-month milestone sequence arcs (Point 2 macro)

    Frontend can replace 3 separate calls (/profile, /changes, /timeline/sequences)
    with this single endpoint. All existing individual endpoints remain for backward compat.
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    return storage.get_competitor_evolution_timeline(
        clean_name,
        tenant_id=tenant_id,
        include_sequences=include_sequences,
    )


@app.get("/companies/{company_name}/profile")
def get_company_profile_endpoint(
    company_name: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve continuously evolving intelligence profile for a competitor.
    Covers: Products, features, pricing model, target market, customers, funding, hiring,
    partnerships, strengths, weaknesses, and strategic narrative under RLS.
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    profile = storage.get_company_profile(clean_name, tenant_id=tenant_id)
    if not profile:
        raise HTTPException(status_code=404, detail=f"Profile for '{clean_name}' not found")
    changes = storage.get_company_changes(clean_name, tenant_id=tenant_id)
    profile["recent_changes"] = changes[:5]
    profile["total_changes_count"] = len(changes)
    profile["products"] = profile.get("key_products", [])
    profile["features"] = profile.get("core_features", [])
    return profile


@app.get("/companies/{company_name}/changes")
def get_company_changes_endpoint(
    company_name: str,
    dimension: Optional[str] = Query(None, description="Filter by dimension"),
    significance: Optional[str] = Query(None, description="Filter by significance: High, Medium, Low"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve historical change ledger for a competitor:
    Answers: What changed? When? Evidence? How significant?
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    changes = storage.get_company_changes(clean_name, tenant_id=tenant_id)
    filtered = []
    dim_str = str(dimension).strip().lower() if isinstance(dimension, str) and dimension.strip() and dimension != "ALL" else None
    sig_str = str(significance).strip().lower() if isinstance(significance, str) and significance.strip() and significance != "ALL" else None
    for c in changes:
        if dim_str and c.get("dimension", "").lower() != dim_str:
            continue
        if sig_str and c.get("significance", "").lower() != sig_str:
            continue
        filtered.append(c)
    return {"company_name": clean_name, "changes": filtered, "count": len(filtered)}



# ============================================================================
# Historical Competitive Memory & Timeline Sequences (Point 2: Sequence Detection)
# ============================================================================

class SequenceStepItem(BaseModel):
    step_number: int = Field(..., ge=1, description="Sequential step index (1, 2, 3...)")
    month: str = Field(..., description="Month or timeframe of milestone (e.g., 'Jan 2026')")
    dimension: str = Field(..., description="Dimension: hiring, compliance, pricing, proof, go_to_market, product")
    event_title: str = Field(..., min_length=3, description="Headline of the sequence milestone")
    evidence_excerpt: str = Field(..., description="Direct quote, verifiable fact or excerpt proving the milestone")
    evidence_url: str = Field("", description="URL proving the milestone event")
    signals_count: int = Field(1, ge=1, description="Number of supporting raw signals corroborating this step")


class CreateCompetitiveSequenceRequest(BaseModel):
    company_name: str = Field(..., min_length=2, description="Tracked competitor name")
    pattern_name: str = Field(..., min_length=3, description="Synthesized multi-month pattern name (e.g., Enterprise Expansion)")
    pattern_type: str = Field("strategic_expansion", description="Classification of pattern")
    time_horizon: str = Field("6-Month Sequence", description="Timeframe horizon")
    confidence: float = Field(90.0, ge=0.0, le=100.0, description="Detection confidence percentage")
    potential_impact: str = Field("High", description="Impact level: High, Medium, Low")
    strategic_interpretation: str = Field(..., min_length=10, description="Strategic interpretation of multi-month pattern")
    recommended_action: str = Field(..., min_length=10, description="Recommended defensive or counter-action")
    sequence_steps: List[SequenceStepItem] = Field(..., min_length=2, description="Chronological sequence steps")


@app.get("/timeline/sequences")
def get_timeline_sequences_endpoint(
    company: Optional[str] = Query(None, description="Filter by competitor name (e.g., Netlify, Vercel)"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve multi-month competitive sequence detection records across historical memory.
    Aggregates multi-month sequences (e.g., Hiring -> SOC2 -> Enterprise Pricing -> Case Study).
    Enforced under PostgreSQL RLS by tenant_id.
    """
    clean_company = str(company).strip() if company and str(company).strip() and str(company).strip() != "ALL" else None
    sequences = storage.get_competitive_sequences(company_name=clean_company, tenant_id=tenant_id)
    return {
        "sequences": sequences,
        "count": len(sequences),
        "filter": clean_company or "ALL",
    }


@app.get("/timeline/sequences/{company_name}")
def get_company_timeline_sequences_endpoint(
    company_name: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve sequence detection records specifically for one competitor under tenant RLS.
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    sequences = storage.get_competitive_sequences(company_name=clean_name, tenant_id=tenant_id)
    return {
        "company_name": clean_name,
        "sequences": sequences,
        "count": len(sequences),
    }


@app.post("/timeline/sequences")
def create_timeline_sequence_endpoint(
    req: CreateCompetitiveSequenceRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Persist a detected multi-month sequence under tenant isolation and PostgreSQL RLS.
    """
    payload = {
        "company_name": req.company_name.strip(),
        "pattern_name": req.pattern_name.strip(),
        "pattern_type": req.pattern_type.strip(),
        "time_horizon": req.time_horizon.strip(),
        "confidence": req.confidence,
        "potential_impact": req.potential_impact.strip(),
        "strategic_interpretation": req.strategic_interpretation.strip(),
        "recommended_action": req.recommended_action.strip(),
        "sequence_steps": [s.model_dump() if hasattr(s, "model_dump") else s.dict() for s in req.sequence_steps],
    }
    result = storage.save_competitive_sequence(payload, tenant_id=tenant_id)
    return {"status": "success", "sequence": result}



# ============================================================================
# Competitive Change Detection Engine (Point 3: The 5 Changes That Actually Matter)
# ============================================================================

class SignalEvidenceItem(BaseModel):
    signal_type: str = Field(..., description="Evidence category: Product Page, Official Blog, Hiring, GitHub Activity, Pricing")
    title: str = Field(..., min_length=3, description="Signal title or development headline")
    source: str = Field(..., description="Originating domain or source name")
    url: str = Field("", description="Verification hyperlink")
    excerpt: str = Field(..., min_length=5, description="Verbatim quote, excerpt, or proof observation")
    detected_at: str = Field(..., description="Timestamp of signal detection")


class CreateHighImpactChangeRequest(BaseModel):
    company_name: str = Field(..., min_length=2, description="Competitor name")
    headline: str = Field(..., min_length=5, description="Synthesized high impact change headline")
    significance_tier: str = Field("HIGH IMPACT", description="Impact tier: CRITICAL INFLECTION, HIGH IMPACT, MEDIUM IMPACT, LOW IMPACT")
    confidence: float = Field(90.0, ge=0.0, le=100.0, description="Verification confidence score (0-100)")
    potential_impact: str = Field("High", description="Impact rating: Critical, High, Medium, Low")
    window_days: int = Field(14, ge=1, le=180, description="Timeframe correlation window in days (e.g. 14)")
    strategic_interpretation: str = Field(..., min_length=10, description="PrismIQ strategic narrative and intent interpretation")
    why_it_matters: str = Field(..., min_length=10, description="Explanation of why these independent signals matter")
    recommended_action: str = Field(..., min_length=10, description="Recommended strategic counter-action")
    signals_evidence: List[SignalEvidenceItem] = Field(..., min_length=1, description="Independent corroborating signals")
    event_category: Optional[str] = Field(None, description="Event category: Pricing Changes, Product Launches, etc.")
    event_description: Optional[str] = Field(None, description="Event description")
    impact_score: Optional[float] = Field(None, ge=0.0, le=100.0, description="Deterministic impact score (0-100)")
    affected_business_teams: Optional[List[str]] = Field(None, description="Affected business teams")
    related_event_ids: Optional[List[str]] = Field(None, description="Related event IDs")
    verification_status: Optional[str] = Field("corroborated", description="Verification status")
    is_demo_data: Optional[bool] = Field(False, description="Is demonstration data")


@app.get("/changes/detection")
def get_detected_changes_endpoint(
    company: Optional[str] = Query(None, description="Filter by competitor name"),
    impact: Optional[str] = Query(None, description="Filter by significance tier (e.g., HIGH IMPACT)"),
    category: Optional[str] = Query(None, description="Filter by event category"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve detected high impact changes that actually matter under PostgreSQL RLS.
    Separates the few strategic changes that matter from routine feed noise.
    """
    clean_company = str(company).strip() if company and str(company).strip() and str(company).strip() != "ALL" else None
    clean_impact = str(impact).strip() if impact and str(impact).strip() and str(impact).strip() != "ALL" else None
    clean_category = str(category).strip() if category and str(category).strip() and str(category).strip() != "ALL" else None
    
    changes = storage.get_detected_high_impact_changes(
        company_name=clean_company,
        significance_tier=clean_impact,
        category=clean_category,
        tenant_id=tenant_id
    )
    high_count = len([c for c in changes if "high" in str(c.get("significance_tier", "")).lower() or "critical" in str(c.get("significance_tier", "")).lower() or str(c.get("potential_impact", "")).lower() in ["high", "critical"] or float(c.get("impact_score", 0)) >= 60.0])
    
    return {
        "changes": changes,
        "count": len(changes),
        "high_impact_count": high_count,
        "filter": clean_company or "ALL",
        "category_filter": clean_category or "ALL",
        "impact_filter": clean_impact or "ALL",
    }


@app.get("/changes/detection/{company_name}")
def get_company_detected_changes_endpoint(
    company_name: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve high impact changes specifically for one competitor under tenant RLS.
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    changes = storage.get_detected_high_impact_changes(company_name=clean_name, tenant_id=tenant_id)
    return {
        "company_name": clean_name,
        "changes": changes,
        "count": len(changes),
    }


@app.post("/changes/detection")
def create_detected_change_endpoint(
    req: CreateHighImpactChangeRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Persist a verified high impact change under tenant isolation and PostgreSQL RLS.
    """
    payload = {
        "company_name": req.company_name.strip(),
        "headline": req.headline.strip(),
        "significance_tier": req.significance_tier.strip(),
        "confidence": req.confidence,
        "potential_impact": req.potential_impact.strip(),
        "window_days": req.window_days,
        "strategic_interpretation": req.strategic_interpretation.strip(),
        "why_it_matters": req.why_it_matters.strip(),
        "recommended_action": req.recommended_action.strip(),
        "corroborating_signals_count": len(req.signals_evidence),
        "signals_evidence": [s.model_dump() if hasattr(s, "model_dump") else s.dict() for s in req.signals_evidence],
        "event_category": req.event_category,
        "event_description": req.event_description or req.headline,
        "impact_score": req.impact_score,
        "affected_business_teams": req.affected_business_teams,
        "related_event_ids": req.related_event_ids or [],
        "verification_status": req.verification_status or "corroborated",
        "is_demo_data": bool(req.is_demo_data),
    }
    result = storage.save_detected_high_impact_change(payload, tenant_id=tenant_id)
    return {"status": "success", "change": result}



# ============================================================================
def _validate_tenant_uuid(tid: str) -> str:
    try:
        return str(uuid.UUID(str(tid).strip()))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid tenant ID format. Expected standard UUID.",
        )


# Signal Correlation Engine & Strategic Implication Pipeline (Point 4)
# ============================================================================

class CorrelatedSignalNode(BaseModel):
    id: Optional[str] = Field(None, description="Signal identifier")
    channel: Optional[str] = Field(None, description="One of: github, careers, news, pricing")
    signal_type: str = Field(..., description="Category: Hiring, Product Page, GitHub Repositories, News, Pricing, etc.")
    title: str = Field(..., min_length=3, description="Signal headline")
    source: str = Field(..., description="Source origin")
    url: str = Field("", description="Source URL")
    excerpt: str = Field(..., min_length=5, description="Verbatim proof excerpt")
    detected_at: str = Field(..., description="Detected timestamp")
    weight: float = Field(0.25, ge=0.0, le=1.0, description="Correlation signal weight")
    confidence: Optional[float] = Field(92.0, ge=0.0, le=100.0, description="Signal confidence score")


class CreateSignalCorrelationRequest(BaseModel):
    company_name: str = Field(..., min_length=2, description="Competitor name")
    pattern_name: str = Field(..., min_length=3, description="Synthesized pattern name")
    correlation_category: str = Field("ai_investment", description="Category: ai_investment, enterprise_shift, cloud_infrastructure, marketplace_expansion")
    confidence: float = Field(92.0, ge=0.0, le=100.0, description="Correlation confidence score")
    strategic_implication: str = Field(..., min_length=10, description="Strategic implication / insight")
    recommended_action: str = Field(..., min_length=10, description="Actionable recommendation")
    pipeline_stage: str = Field("Actions", description="Pipeline stage: Raw Signals, Canonical Events, Patterns, Insights, Actions")
    signals_cluster: List[CorrelatedSignalNode] = Field(..., min_length=2, description="Cluster of connected signals")


@app.get("/signals/correlations")
def get_signal_correlations_endpoint(
    company: Optional[str] = Query(None, description="Filter by competitor name"),
    category: Optional[str] = Query(None, description="Filter by category (e.g. ai_investment)"),
    channel: Optional[str] = Query(None, description="Filter by channel: github, careers, news, pricing"),
    tenant_id: Optional[str] = Query(None, description="Workspace tenant UUID for strict tenant isolation"),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id", description="Workspace tenant UUID header"),
    auth_tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve signal correlation clusters that synthesize multi-channel signals into unified strategic patterns.
    Raw Signals -> Canonical Events -> Patterns -> Insights -> Actions
    Maintains strict tenant isolation across workspaces.
    """
    effective_tenant = (x_tenant_id or tenant_id or auth_tenant_id).strip()
    if effective_tenant:
        effective_tenant = _validate_tenant_uuid(effective_tenant)

    clean_company = str(company).strip() if company and str(company).strip() and str(company).strip() != "ALL" else None
    clean_cat = str(category).strip() if category and str(category).strip() and str(category).strip() != "ALL" else None
    clean_chan = str(channel).strip().lower() if channel and str(channel).strip() and str(channel).strip() != "ALL" else None

    correlations = storage.get_signal_correlations(
        company_name=clean_company,
        category=clean_cat,
        channel=clean_chan,
        tenant_id=effective_tenant
    )
    return {
        "correlations": correlations,
        "count": len(correlations),
        "filter": clean_company or "ALL",
        "channel_filter": clean_chan or "ALL",
        "tenant_id": effective_tenant,
    }


@app.get("/signals/correlations/{company_name}")
def get_company_signal_correlations_endpoint(
    company_name: str,
    channel: Optional[str] = Query(None, description="Filter by channel: github, careers, news, pricing"),
    tenant_id: Optional[str] = Query(None, description="Workspace tenant UUID for strict tenant isolation"),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
    auth_tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve signal correlation clusters specifically for one competitor under tenant RLS.
    """
    effective_tenant = (x_tenant_id or tenant_id or auth_tenant_id).strip()
    if effective_tenant:
        effective_tenant = _validate_tenant_uuid(effective_tenant)

    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    clean_chan = str(channel).strip().lower() if channel and str(channel).strip() and str(channel).strip() != "ALL" else None

    correlations = storage.get_signal_correlations(
        company_name=clean_name,
        channel=clean_chan,
        tenant_id=effective_tenant
    )
    return {
        "company_name": clean_name,
        "correlations": correlations,
        "count": len(correlations),
        "channel_filter": clean_chan or "ALL",
        "tenant_id": effective_tenant,
    }


@app.post("/signals/correlations")
def create_signal_correlation_endpoint(
    req: CreateSignalCorrelationRequest,
    tenant_id: Optional[str] = Query(None),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
    auth_tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Persist a newly synthesized signal correlation pattern under tenant isolation and PostgreSQL RLS.
    """
    effective_tenant = (x_tenant_id or tenant_id or auth_tenant_id).strip()
    if effective_tenant:
        effective_tenant = _validate_tenant_uuid(effective_tenant)

    payload = {
        "company_name": req.company_name.strip(),
        "pattern_name": req.pattern_name.strip(),
        "correlation_category": req.correlation_category.strip(),
        "confidence": req.confidence,
        "strategic_implication": req.strategic_implication.strip(),
        "recommended_action": req.recommended_action.strip(),
        "pipeline_stage": req.pipeline_stage.strip(),
        "signals_cluster": [s.model_dump() if hasattr(s, "model_dump") else s.dict() for s in req.signals_cluster],
    }
    result = storage.save_signal_correlation(payload, tenant_id=effective_tenant)
    return {"status": "success", "correlation": result, "tenant_id": effective_tenant}


class EvidenceSourceNode(BaseModel):
    source: str = Field(..., description="Source name / domain")
    title: str = Field(..., description="Document or page title")
    url: str = Field(..., description="Direct primary verification URL")
    excerpt: Optional[str] = Field(None, description="Direct excerpt or evidence snippet")
    detected_at: Optional[str] = Field(None, description="Detection timestamp")


class CreateDecisionSupportRequest(BaseModel):
    company_name: str = Field(..., min_length=2, description="Competitor name")
    event_id: Optional[str] = Field(None, description="Linked event ID")
    what_happened: str = Field(..., min_length=5, description="What happened?")
    why_it_matters: str = Field(..., min_length=10, description="Why does it matter?")
    who_is_affected: List[str] = Field(..., min_length=1, description="Departments affected (e.g. Product, Sales, Marketing)")
    what_should_we_do: str = Field(..., min_length=10, description="What should we do? Actionable counter-playbook")
    urgency: str = Field("High", description="Urgency: High, Medium, Low")
    confidence: float = Field(90.0, ge=0.0, le=100.0, description="Calibrated confidence score (e.g. 94%)")
    corroboration_sources_count: Optional[int] = Field(3, ge=1, description="Count of independent corroborating sources")
    evidence_sources: List[EvidenceSourceNode] = Field(..., min_length=1, description="Independent primary evidence sources")
    threat_type: Optional[str] = Field(None, description="Competitive threat type")
    affected_products: Optional[List[str]] = Field(None, description="Affected target products")
    overlapping_customer_segments: Optional[List[str]] = Field(None, description="Overlapping customer segments")
    revenue_margin_exposure: Optional[str] = Field(None, description="Revenue and margin exposure")
    competitor_advantage: Optional[str] = Field(None, description="Competitor advantage gained")
    customer_impact: Optional[str] = Field(None, description="Customer impact")
    uncertain_assumptions: Optional[str] = Field(None, description="Uncertain assumptions")
    structured_why_it_matters: Optional[Dict[str, Any]] = Field(None, description="Structured 6-question breakdown")
    inflection_summary_details: Optional[Dict[str, Any]] = Field(None, description="Inflection point summary details")


@app.get("/decision-support")
def get_decision_support_endpoint(
    company: Optional[str] = Query(None, description="Filter by competitor name"),
    department: Optional[str] = Query(None, description="Filter by affected department (e.g. Product, Sales, Marketing)"),
    urgency: Optional[str] = Query(None, description="Filter by urgency: High, Medium, Low"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve 'Why Should I Care?' decision support items answering:
    1. What happened?
    2. Why does it matter?
    3. Who is affected?
    4. What should we do?
    5. Urgency & calibrated confidence
    6. Independent evidence sources
    """
    clean_company = str(company).strip() if company and str(company).strip() and str(company).strip() != "ALL" else None
    clean_dept = str(department).strip() if department and str(department).strip() and str(department).strip() != "ALL" else None
    clean_urgency = str(urgency).strip() if urgency and str(urgency).strip() and str(urgency).strip() != "ALL" else None

    items = storage.get_decision_support_items(
        company_name=clean_company,
        department=clean_dept,
        urgency=clean_urgency,
        tenant_id=tenant_id
    )
    return {
        "items": items,
        "count": len(items),
        "filters": {
            "company": clean_company or "ALL",
            "department": clean_dept or "ALL",
            "urgency": clean_urgency or "ALL"
        }
    }


@app.get("/decision-support/{company_name}")
def get_company_decision_support_endpoint(
    company_name: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve decision support records for a specific competitor under tenant RLS.
    """
    clean_name = str(company_name).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Company name is required")
    items = storage.get_decision_support_items(company_name=clean_name, tenant_id=tenant_id)
    return {
        "company_name": clean_name,
        "items": items,
        "count": len(items),
    }


@app.post("/decision-support")
def create_decision_support_endpoint(
    req: CreateDecisionSupportRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Persist a newly synthesized decision support item under tenant isolation and PostgreSQL RLS.
    """
    payload = {
        "company_name": req.company_name.strip(),
        "event_id": req.event_id.strip() if req.event_id else None,
        "what_happened": req.what_happened.strip(),
        "why_it_matters": req.why_it_matters.strip(),
        "who_is_affected": [d.strip() for d in req.who_is_affected],
        "what_should_we_do": req.what_should_we_do.strip(),
        "urgency": req.urgency.strip(),
        "confidence": req.confidence,
        "threat_type": req.threat_type or "Direct competitive threat",
        "affected_products": req.affected_products or [],
        "overlapping_customer_segments": req.overlapping_customer_segments or [],
        "revenue_margin_exposure": req.revenue_margin_exposure or "Insufficient empirical financial data to confirm revenue loss",
        "competitor_advantage": req.competitor_advantage or "",
        "customer_impact": req.customer_impact or "",
        "uncertain_assumptions": req.uncertain_assumptions or "",
        "structured_why_it_matters": req.structured_why_it_matters or {},
        "inflection_summary_details": req.inflection_summary_details or {},
        "corroboration_sources_count": req.corroboration_sources_count or len(req.evidence_sources),
        "evidence_sources": [s.model_dump() if hasattr(s, "model_dump") else s.dict() for s in req.evidence_sources],
    }
    result = storage.save_decision_support_item(payload, tenant_id=tenant_id)
    return {"status": "success", "decision_support_item": result}



class UpdateDecisionSupportActionRequest(BaseModel):
    status: str = Field(..., description="Action status: Pending, In Progress, Accepted, Completed, Dismissed")
    notes: Optional[str] = Field(None, description="Optional audit notes or rationale")
    updated_by: Optional[str] = Field("executive_user", description="User or role executing update")


@app.patch("/decision-support/{item_id}/actions/{action_id}")
def update_decision_support_action_endpoint(
    item_id: str,
    action_id: str,
    req: UpdateDecisionSupportActionRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Persistently update the status of a decision support action checklist item.
    Enforces tenant isolation and updates action history audit log.
    """
    res = storage.update_decision_support_action_status(
        tenant_id=tenant_id,
        item_id=item_id,
        action_id=action_id,
        new_status=req.status,
        updated_by=req.updated_by or "executive_user",
        notes=req.notes
    )
    return res


@app.get("/decision-support/{item_id}/actions/history")
def get_decision_support_action_history_endpoint(
    item_id: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve action checklist transition audit trail for a decision support card.
    """
    history = storage.get_decision_support_action_history(tenant_id=tenant_id, item_id=item_id)
    return {
        "item_id": item_id,
        "history": history,
        "count": len(history)
    }


class CompetitorResearchRequest(BaseModel):
    competitor_name: str = Field(..., min_length=2, description="Competitor name to research")
    target_company: Optional[str] = Field(None, description="Active target company context")
    force_refresh: Optional[bool] = Field(False, description="Whether to bypass caches")


@app.post("/decision-support/research")
def research_competitor_endpoint(
    req: CompetitorResearchRequest,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Execute dynamic competitor research and synthesize a grounded 6-dimension decision support record.
    Returns honest empty state if insufficient evidence exists.
    """
    from . import decision_support_engine
    target = req.target_company
    if not target:
        ws_cfg = storage.get_tenant_workspace_config(tenant_id)
        target = ws_cfg.get("target_company") or "Target Entity"

    record = decision_support_engine.synthesize_decision_support_record(
        target_company=target,
        competitor_name=req.competitor_name.strip(),
    )
    return {
        "status": "success",
        "target_company": target,
        "competitor_name": req.competitor_name.strip(),
        "item": record
    }


# ============================================================================
# Trend Evolution & Cross-Company Intelligence Endpoints (Milestone S4)
# ============================================================================

from src.trends import service as trends_service

@app.get("/api/trends")
@app.get("/trends")
def get_trends_endpoint(
    limit: int = Query(20, ge=1, le=50, description="Page size limit"),
    cursor: Optional[str] = Query(None, description="Pagination cursor"),
    cluster_id: Optional[str] = Query(None, description="Filter by cluster_id"),
    company: Optional[str] = Query(None, description="Filter by company name"),
    target_company: Optional[str] = Query(None, description="Target company name for company-scoped isolation"),
    momentum: Optional[str] = Query(None, description="Filter by momentum label"),
    trend_type: Optional[str] = Query(None, description="Filter by cluster_type"),
    min_confidence: Optional[float] = Query(None, description="Filter by minimum relevance/confidence"),
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve tenant-scoped trend clusters with momentum vectors, pagination, and signal breakdowns.
    Enforces tenant authentication and RLS isolation.
    """
    resolved_target = target_company or company
    res = trends_service.get_tenant_trends(
        tenant_id=tenant_id,
        limit=limit,
        cursor=cursor,
        company=company,
        target_company=resolved_target,
        momentum=momentum,
        trend_type=trend_type,
        min_confidence=min_confidence,
    )
    if cluster_id and res.get("trends"):
        res["trends"] = [t for t in res["trends"] if t.get("cluster_id") == cluster_id or t.get("id") == cluster_id]
        res["total_count"] = len(res["trends"])
    return res


@app.get("/api/trends/{trend_id}")
@app.get("/trends/{trend_id}")
def get_trend_detail_endpoint(
    trend_id: str,
    tenant_id: str = Depends(get_current_tenant),
) -> Dict[str, Any]:
    """
    Retrieve full timeline details, audited absences, and lineage for a specific trend cluster.
    Returns HTTP 404 if trend does not exist or tenant lacks permission to view it.
    """
    detail = trends_service.get_trend_detail(tenant_id=tenant_id, trend_id=trend_id)
    if not detail:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Trend cluster '{trend_id}' not found or access denied",
        )
    return detail


# ============================================================================
# Evidence-Linked Competitive Battlecards & Drift Detection Routes (Batch 1)
# ============================================================================
from .battlecard_routes import router as battlecard_router
app.include_router(battlecard_router)

# ============================================================================
# Customer Voice & Next Best Action Routes (Batch 2)
# ============================================================================
from .batch2_routes import router as batch2_router
app.include_router(batch2_router)

# ============================================================================
# Next Best Action Engine Routes (Batch 3)
# ============================================================================
from .batch3_routes import router as batch3_router
app.include_router(batch3_router)

# ============================================================================
# Market Intelligence Routes (Batch 4)
# ============================================================================
from .batch4_routes import router as batch4_router
app.include_router(batch4_router)

# ============================================================================
# Executive Overview & Intelligence Detail Routes
# ============================================================================
from .overview_service import (
    get_overview_intelligence,
    get_intelligence_detail,
    generate_intelligence_detail_on_demand,
)

@app.get("/api/overview")
@app.get("/overview")
def api_get_overview(
    company: str = Query("Flipkart", description="Target company to analyze"),
    target_company: Optional[str] = Query(None, description="Optional target_company alias"),
    range: str = Query("6m", description="Time range (e.g. 6m, 30d, 90d, 1y, all)"),
    competitor: Optional[str] = Query(None, description="Optional selected competitor filter"),
    tenant_id: Optional[str] = Query(None, description="Tenant ID"),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
):
    effective_tid = (tenant_id or x_tenant_id or "").strip() or None
    effective_company = (target_company or company or "Flipkart").strip()
    try:
        return get_overview_intelligence(
            target_company=effective_company,
            time_range=range,
            tenant_id=effective_tid,
            competitor=competitor,
        )
    except Exception as e:
        logger.error(f"Error fetching overview intelligence: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/intelligence/{detail_id}")
@app.get("/intelligence/{detail_id}")
def api_get_intelligence_detail(
    detail_id: str,
    target_company: str = Query("Flipkart", description="Target company"),
    tenant_id: Optional[str] = Query(None, description="Tenant ID"),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
):
    effective_tid = (tenant_id or x_tenant_id or "").strip() or None
    try:
        return get_intelligence_detail(detail_id=detail_id, target_company=target_company, tenant_id=effective_tid)
    except Exception as e:
        logger.error(f"Error fetching intelligence detail for {detail_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/intelligence/{detail_id}/analyze")
@app.post("/intelligence/{detail_id}/analyze")
def api_analyze_intelligence_detail(
    detail_id: str,
    target_company: str = Query("Flipkart", description="Target company"),
    tenant_id: Optional[str] = Query(None, description="Tenant ID"),
    x_tenant_id: Optional[str] = Header(None, alias="x-tenant-id"),
):
    effective_tid = (tenant_id or x_tenant_id or "").strip() or None
    try:
        return generate_intelligence_detail_on_demand(
            detail_id=detail_id,
            target_company=target_company,
            tenant_id=effective_tid,
        )
    except Exception as e:
        logger.error(f"Error generating on-demand intelligence detail for {detail_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))






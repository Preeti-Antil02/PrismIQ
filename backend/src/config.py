import os
from pathlib import Path
from dotenv import load_dotenv

# Load environment variables from .env and .env.readonly across possible run directories
_backend_root = Path(__file__).resolve().parent.parent
_candidate_envs = [
    Path.cwd() / ".env",
    Path.cwd() / ".env.readonly",
    Path.cwd() / "backend" / ".env",
    Path.cwd() / "backend" / ".env.readonly",
    _backend_root / ".env",
    _backend_root / ".env.readonly",
]
for _env_path in _candidate_envs:
    if _env_path.exists():
        load_dotenv(_env_path)


TARGET_COMPANY: str = os.getenv("TARGET_COMPANY", "Vercel").strip()

_raw_competitors: str = os.getenv(
    "COMPETITORS", "Netlify,Cloudflare Pages/Workers"
)
COMPETITORS: list[str] = [c.strip() for c in _raw_competitors.split(",") if c.strip()]

_raw_sources: str = os.getenv("SOURCES", "news,github,jobs,pricing,research")
SOURCES: list[str] = [s.strip() for s in _raw_sources.split(",") if s.strip()]

# Autonomous Scheduling Configuration
DEFAULT_CRON_SCHEDULE: str = os.getenv("PIPELINE_CRON_SCHEDULE", "0 0 * * *").strip()  # Daily at 00:00 UTC
SCHEDULE_CADENCE_NAME: str = os.getenv("PIPELINE_CADENCE_NAME", "daily").strip()
PIPELINE_LOCK_KEY: int = int(os.getenv("PIPELINE_LOCK_KEY", "74829103"))  # 64-bit PostgreSQL advisory lock ID
TRIGGER_MODE: str = os.getenv("PIPELINE_TRIGGER_MODE", "manual").strip()
FRESHNESS_DECAY_HALF_LIFE_DAYS: float = float(os.getenv("FRESHNESS_DECAY_HALF_LIFE_DAYS", "3.0"))
UNDATED_FALLBACK_AGE_DAYS: float = float(os.getenv("UNDATED_FALLBACK_AGE_DAYS", "14.0"))

# Pumble / Slack Delivery & Inbound Configuration
PUMBLE_WEBHOOK_URL: str = os.getenv("PUMBLE_WEBHOOK_URL", "").strip()
PUMBLE_API_BASE_URL: str = os.getenv("PUMBLE_API_BASE_URL", "https://api.pumble.com").strip().rstrip("/")
PUMBLE_API_KEY: str = os.getenv("PUMBLE_API_KEY", "").strip()
PUMBLE_POLL_TIMEOUT_SECONDS: float = float(os.getenv("PUMBLE_POLL_TIMEOUT_SECONDS", "10.0"))
SLACK_WEBHOOK_URL: str = os.getenv("SLACK_WEBHOOK_URL", "").strip()

# Dedicated Customer Voice Classification Provider (decoupled from analysis_agent)
CUSTOMER_VOICE_LLM_PROVIDER: str = os.getenv("CUSTOMER_VOICE_LLM_PROVIDER", "gemini").strip().lower()
CUSTOMER_VOICE_GEMINI_API_KEY: str = (
    os.getenv("CUSTOMER_VOICE_GEMINI_API_KEY") or os.getenv("GEMINI_API_KEY") or ""
).strip()
CUSTOMER_VOICE_GEMINI_MODEL: str = os.getenv("CUSTOMER_VOICE_GEMINI_MODEL", "gemini-2.5-flash").strip()
CUSTOMER_VOICE_BATCH_SIZE: int = max(1, min(50, int(os.getenv("CUSTOMER_VOICE_BATCH_SIZE", "15"))))
CUSTOMER_VOICE_TIMEOUT_SECONDS: float = float(os.getenv("CUSTOMER_VOICE_TIMEOUT_SECONDS", "15.0"))

# LangSmith Observability & Tracing Configuration
LANGCHAIN_TRACING_V2: bool = os.getenv("LANGCHAIN_TRACING_V2", "false").lower() in ("true", "1", "yes")
LANGCHAIN_PROJECT: str = os.getenv("LANGCHAIN_PROJECT", "prismiq-production").strip()
LANGCHAIN_API_KEY: str = os.getenv("LANGCHAIN_API_KEY", "").strip()
LANGCHAIN_ENDPOINT: str = os.getenv("LANGCHAIN_ENDPOINT", "https://api.smith.langchain.com").strip()

if LANGCHAIN_TRACING_V2 and LANGCHAIN_API_KEY:
    os.environ["LANGCHAIN_TRACING_V2"] = "true"
    os.environ["LANGCHAIN_PROJECT"] = LANGCHAIN_PROJECT
    os.environ["LANGCHAIN_API_KEY"] = LANGCHAIN_API_KEY
    os.environ["LANGCHAIN_ENDPOINT"] = LANGCHAIN_ENDPOINT

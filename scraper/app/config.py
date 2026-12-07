import json
import os
import logging
from dotenv import load_dotenv

load_dotenv()

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("scraper")

# ── Feature flags ──────────────────────────────────────────────────────────────
MOCK_MODE: bool = os.getenv("ALLOW_MOCK_FALLBACK", "false").lower() == "true"


# ── X / Twitter Multi-Account Pool ────────────────────────────────────────────
def _load_x_accounts_pool() -> list[dict]:
    """
    Build deduplicated ordered list of X credential dicts:
      { label, auth_token, ct0, proxy, user_agent }

    Supports any combination of:
      1) Primary pair: X_AUTH_TOKEN + X_CT0 (+ optional X_PROXY, X_USER_AGENT)
      2) Numbered pairs: X_AUTH_TOKEN_1 + X_CT0_1 ... _20 (+ X_PROXY_1, X_USER_AGENT_1, X_LABEL_1)
      3) X_ACCOUNTS JSON array or semicolon/comma-separated 'auth:ct0[:proxy]' entries
    """
    raw_slots: list[dict] = []

    def _add(auth_token: str | None, ct0: str | None, proxy: str | None = None, user_agent: str | None = None, label: str | None = None):
        at = (auth_token or "").strip().strip('"').strip("'")
        c0 = (ct0 or "").strip().strip('"').strip("'")
        if not at or not c0:
            return
        raw_slots.append({
            "label": (label or f"acct-{len(raw_slots) + 1}").strip(),
            "auth_token": at,
            "ct0": c0,
            "proxy": (proxy or "").strip() or None,
            "user_agent": (user_agent or "").strip() or None,
        })

    _add(
        os.getenv("X_AUTH_TOKEN"),
        os.getenv("X_CT0"),
        os.getenv("X_PROXY"),
        os.getenv("X_USER_AGENT"),
        os.getenv("X_LABEL") or "primary",
    )

    for idx in range(1, 21):
        _add(
            os.getenv(f"X_AUTH_TOKEN_{idx}"),
            os.getenv(f"X_CT0_{idx}"),
            os.getenv(f"X_PROXY_{idx}"),
            os.getenv(f"X_USER_AGENT_{idx}"),
            os.getenv(f"X_LABEL_{idx}") or f"acct-{idx}",
        )

    x_accounts_env = (os.getenv("X_ACCOUNTS") or "").strip()
    if x_accounts_env:
        if x_accounts_env.startswith("["):
            try:
                parsed = json.loads(x_accounts_env)
                if isinstance(parsed, list):
                    for item in parsed:
                        if isinstance(item, dict):
                            _add(
                                item.get("auth_token"),
                                item.get("ct0"),
                                item.get("proxy"),
                                item.get("user_agent"),
                                item.get("label"),
                            )
            except Exception as exc:
                logger.warning("x_accounts_json_parse_failed", extra={"error": str(exc)})
        else:
            for chunk in x_accounts_env.replace(";", ",").split(","):
                part = chunk.strip()
                if not part or ":" not in part:
                    continue
                pieces = part.split(":", 2)
                _add(pieces[0], pieces[1], pieces[2] if len(pieces) > 2 else None)

    seen: set[tuple[str, str]] = set()
    pool: list[dict] = []
    for slot in raw_slots:
        key = (slot["auth_token"], slot["ct0"])
        if key in seen:
            continue
        seen.add(key)
        pool.append(slot)
    return pool


X_ACCOUNTS_POOL: list[dict] = _load_x_accounts_pool()
X_AUTH_TOKEN: str | None = X_ACCOUNTS_POOL[0]["auth_token"] if X_ACCOUNTS_POOL else os.getenv("X_AUTH_TOKEN")
X_CT0: str | None = X_ACCOUNTS_POOL[0]["ct0"] if X_ACCOUNTS_POOL else os.getenv("X_CT0")
X_SEARCH_MIN_INTERVAL: float = max(6.0, float(os.getenv("X_SEARCH_MIN_INTERVAL", "22.0") or 22.0))
X_MAX_SEARCHES_PER_HOUR: int = max(4, int(os.getenv("X_MAX_SEARCHES_PER_HOUR", "18") or 18))
X_SEARCH_CACHE_TTL_S: int = max(0, int(os.getenv("X_SEARCH_CACHE_TTL_S", "1200") or 1200))


def _load_twitterapi_io_keys() -> list[str]:
    """Load deduplicated TwitterAPI.io API keys from TWITTERAPI_IO_KEY / TWITTERAPI_IO_KEYS."""
    raw = ",".join(
        part
        for part in [
            os.getenv("TWITTERAPI_IO_KEY") or "",
            os.getenv("TWITTERAPI_IO_KEYS") or "",
        ]
        if part.strip()
    )
    keys: list[str] = []
    seen: set[str] = set()
    for chunk in raw.replace("\n", ",").replace(";", ",").split(","):
        k = chunk.strip().strip('"').strip("'")
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    return keys


TWITTERAPI_IO_KEYS: list[str] = _load_twitterapi_io_keys()
TWITTERAPI_IO_KEY: str | None = TWITTERAPI_IO_KEYS[0] if TWITTERAPI_IO_KEYS else None
TWITTERAPI_IO_BASE_URL: str = (
    os.getenv("TWITTERAPI_IO_BASE_URL", "https://api.twitterapi.io").strip().rstrip("/")
    or "https://api.twitterapi.io"
)
_raw_x_provider = (os.getenv("X_PROVIDER", "auto") or "auto").strip().lower()
X_PROVIDER: str = _raw_x_provider if _raw_x_provider in {"auto", "twitterapi_io", "twikit"} else "auto"

# ── Telegram ──────────────────────────────────────────────────────────────────
TELEGRAM_API_ID: str | None = os.getenv("TELEGRAM_API_ID")
TELEGRAM_API_HASH: str | None = os.getenv("TELEGRAM_API_HASH")

# ── YouTube (optional Data API v3 keys; cookie-free Innertube works without) ──
def _load_youtube_api_keys() -> list[str]:
    raw = ",".join(
        part
        for part in [
            os.getenv("YOUTUBE_API_KEY") or "",
            os.getenv("YOUTUBE_API_KEYS") or "",
        ]
        if part.strip()
    )
    keys: list[str] = []
    seen: set[str] = set()
    for chunk in raw.replace("\n", ",").replace(";", ",").split(","):
        k = chunk.strip().strip('"').strip("'")
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    return keys


YOUTUBE_API_KEYS: list[str] = _load_youtube_api_keys()
YOUTUBE_API_KEY: str | None = YOUTUBE_API_KEYS[0] if YOUTUBE_API_KEYS else None

# ── Reddit ────────────────────────────────────────────────────────────────────
REDDIT_SESSION: str | None = os.getenv("REDDIT_SESSION")
REDDIT_CLIENT_ID: str | None = os.getenv("REDDIT_CLIENT_ID")
REDDIT_CLIENT_SECRET: str | None = os.getenv("REDDIT_CLIENT_SECRET")
REDDIT_USER_AGENT: str | None = os.getenv("REDDIT_USER_AGENT")

# ── Classification maps ───────────────────────────────────────────────────────
REGION_MAP: dict[str, str] = {
    "india": "India",
    "mumbai": "Maharashtra", "pune": "Maharashtra", "nagpur": "Maharashtra", "maharashtra": "Maharashtra",
    "delhi": "Delhi", "new delhi": "Delhi", "ncr": "Delhi",
    "bangalore": "Karnataka", "bengaluru": "Karnataka", "karnataka": "Karnataka", "mysore": "Karnataka",
    "hyderabad": "Telangana", "telangana": "Telangana",
    "chennai": "Tamil Nadu", "coimbatore": "Tamil Nadu", "tamil nadu": "Tamil Nadu",
    "kolkata": "West Bengal", "west bengal": "West Bengal",
    "ahmedabad": "Gujarat", "surat": "Gujarat", "gujarat": "Gujarat",
    "jaipur": "Rajasthan", "rajasthan": "Rajasthan",
    "lucknow": "Uttar Pradesh", "kanpur": "Uttar Pradesh", "noida": "Uttar Pradesh",
    "uttar pradesh": "Uttar Pradesh",
    "chandigarh": "Punjab/Haryana", "punjab": "Punjab/Haryana",
    "haryana": "Punjab/Haryana", "gurgaon": "Punjab/Haryana",
    "bhopal": "Madhya Pradesh", "indore": "Madhya Pradesh", "madhya pradesh": "Madhya Pradesh",
    "patna": "Bihar", "bihar": "Bihar",
    "kerala": "Kerala", "kochi": "Kerala", "trivandrum": "Kerala",
    "andhra pradesh": "Andhra Pradesh", "vizag": "Andhra Pradesh",
}

PROFESSION_KEYWORDS: dict[str, list[str]] = {
    "journalist": ["journalist", "reporter", "editor", "correspondent", "news", "media"],
    "politician": ["politician", "minister", "mp", "mla", "councillor", "senator", "congress", "bjp", "aap"],
    "activist": ["activist", "advocate", "campaigner", "human rights"],
    "developer": ["developer", "engineer", "coder", "programmer", "software", "web dev", "backend", "frontend"],
    "student": ["student", "university", "college", "studying", "undergrad", "phd"],
    "entrepreneur": ["entrepreneur", "founder", "ceo", "startup", "co-founder"],
    "artist": ["artist", "musician", "singer", "actor", "actress", "painter", "filmmaker"],
    "content_creator": ["youtuber", "blogger", "influencer", "content creator", "vlogger"],
    "sports": ["cricketer", "player", "athlete", "coach", "sports", "football"],
    "doctor": ["doctor", "physician", "surgeon", "medical", "mbbs", "md"],
    "lawyer": ["lawyer", "advocate", "attorney", "legal", "supreme court", "high court"],
}

CATEGORY_KEYWORDS: dict[str, list[str]] = {
    "Politics": ["bjp", "congress", "modi", "rahul", "election", "minister", "parliament", "vote",
                 "mla", "mp", "party", "government", "opposition", "political", "resign",
                 "protest", "rally", "amit shah", "kejriwal", "yogi", "abvp", "nda", "india bloc"],
    "Entertainment": ["movie", "song", "actor", "actress", "film", "drama", "album", "trailer",
                      "bollywood", "tollywood", "kollywood", "ott", "netflix", "release",
                      "music", "dance", "celebrity", "star", "concert"],
    "Sports": ["cricket", "match", "ipl", "goal", "team", "player", "football", "tennis",
               "world cup", "innings", "wicket", "run", "captain", "bcci", "score",
               "stadium", "tournament", "league", "olympic", "hbd"],
    "Tech": ["ai", "app", "launch", "phone", "update", "software", "google", "apple",
             "startup", "tech", "android", "ios", "chatgpt", "robot", "chip",
             "processor", "mediatek", "snapdragon", "samsung", "nvidia"],
}

REDDIT_SUBREDDITS: list[str] = [
    "india", "Indiasocial", "IndiaSpeaks", "unitedstatesofindia",
    "indianews", "AskIndia", "indiadiscussion", "DesiMeta",
    "mumbai", "delhi", "bangalore", "hyderabad", "kolkata", "pune", "chennai",
    "Cricket", "bollywood", "BollyBlindsNGossip", "IndianCinema", "tollywood",
    "developersIndia", "IndianGaming", "IndianStockMarket", "IndiaInvestments", "CarsIndia",
]

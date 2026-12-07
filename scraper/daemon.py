from concurrent.futures import ThreadPoolExecutor, as_completed
import copy
import json
import logging
import os
import signal
import sys
import threading
import time
import uuid
from datetime import datetime, timezone

import redis
import requests
from dotenv import load_dotenv
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from app.clients.x import extract_tweet_ids_from_events
from app.processing.bilingual import expand_bilingual_queries
from app.processing.text import expand_trend_search_queries


# ============================================================
# CONFIG
# ============================================================

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)

SCRAPER_API_URL = os.getenv(
    "SCRAPER_API_URL",
    "http://localhost:8000",
).rstrip("/")

UPSTASH_REDIS_URL = os.getenv(
    "UPSTASH_REDIS_URL",
)

TOP_TREND_LIMIT = int(
    os.getenv("TOP_TREND_LIMIT", 15)
)

TREND_DISCOVERY_MODE = (
    os.getenv("TREND_DISCOVERY_MODE", "cookie_free").strip().lower() or "cookie_free"
)

X_TOP_TRENDS_LIMIT = max(
    0,
    int(os.getenv("X_TOP_TRENDS_LIMIT", 5)),
)

X_TREND_CACHE_TTL_S = max(
    0,
    int(os.getenv("X_TREND_CACHE_TTL_S", 1800)),
)

TIERED_SCRAPING_ENABLED = os.getenv(
    "TIERED_SCRAPING_ENABLED",
    "true",
).strip().lower() in {"1", "true", "yes", "on"}

TIER_BREAKPOINTS = [
    int(x.strip())
    for x in os.getenv("TIER_BREAKPOINTS", "5,10,15").split(",")
    if x.strip().isdigit() and int(x.strip()) > 0
] or [5, 10, 15]

TIER_MIN_EVENTS = int(
    os.getenv("TIER_MIN_EVENTS", 30)
)

TIER_MIN_COLLECTIONS = int(
    os.getenv("TIER_MIN_COLLECTIONS", 2)
)

TIER_MAX_ATTEMPTS = int(
    os.getenv("TIER_MAX_ATTEMPTS", 4)
)

FRONTEND_API_URL = os.getenv(
    "FRONTEND_API_URL",
    "http://127.0.0.1:3000",
).rstrip("/")

TIER_STATS_REDIS_KEY = "daemon:trend_tier_stats"

TREND_REFRESH_INTERVAL = int(
    os.getenv("TREND_REFRESH_INTERVAL", 60)
)

POSTS_PER_TREND = int(
    os.getenv("POSTS_PER_TREND", 30)
)

REDDIT_POSTS_PER_TREND = int(
    os.getenv("REDDIT_POSTS_PER_TREND", 20)
)

TELEGRAM_MESSAGES_PER_TREND = int(
    os.getenv("TELEGRAM_MESSAGES_PER_TREND", 20)
)

YOUTUBE_COMMENTS_PER_TREND = max(
    0,
    int(os.getenv("YOUTUBE_COMMENTS_PER_TREND", 30)),
)

AUTHOR_LOOKUP_LIMIT = max(
    0,
    int(os.getenv("AUTHOR_LOOKUP_LIMIT", 8)),
)

X_AUTHOR_LOOKUP_ENABLED = os.getenv(
    "X_AUTHOR_LOOKUP_ENABLED",
    "false",
).strip().lower() in {"1", "true", "yes", "on"}

TREND_CONCURRENCY = max(
    1,
    int(os.getenv("TREND_CONCURRENCY", 4)),
)

AUTHOR_ENRICH_CONCURRENCY = max(
    1,
    int(os.getenv("AUTHOR_ENRICH_CONCURRENCY", 6)),
)

STREAM_KEY = "scrape:events"

SCHEMA_VERSION = "1.0.0"
COLLECTOR_VERSION = "2.1.0"

SUPPORTED_PLATFORMS = {
    "x",
    "reddit",
    "telegram",
    "youtube",
}

_shutdown_requested = False


# ============================================================
# PID LOCK
# ============================================================

_PID_FILE = os.path.join(
    os.path.dirname(__file__),
    "daemon.pid",
)


def _acquire_pid_lock():
    if os.path.exists(_PID_FILE):
        try:
            with open(
                _PID_FILE,
                "r",
                encoding="utf-8",
            ) as file:
                existing_pid = int(
                    file.read().strip()
                )

            try:
                os.kill(existing_pid, 0)

                logging.error(
                    f"Daemon already running "
                    f"(PID {existing_pid})"
                )

                sys.exit(1)

            except ProcessLookupError:
                logging.warning(
                    "Stale PID file found. "
                    "Overwriting."
                )

            except PermissionError:
                logging.error(
                    f"Unable to verify PID "
                    f"{existing_pid}."
                )

                sys.exit(1)

        except (ValueError, OSError):
            logging.warning(
                "Invalid/stale PID file found. "
                "Overwriting."
            )

    with open(
        _PID_FILE,
        "w",
        encoding="utf-8",
    ) as file:
        file.write(str(os.getpid()))

    logging.info(
        f"PID lock acquired: {_PID_FILE} "
        f"(PID {os.getpid()})"
    )


def _release_pid_lock():
    try:
        os.remove(_PID_FILE)
    except FileNotFoundError:
        pass
    except OSError as exc:
        logging.warning(
            f"Could not remove PID file: {exc}"
        )


# ============================================================
# SIGNALS
# ============================================================

def _handle_shutdown(signum, frame):
    global _shutdown_requested

    _shutdown_requested = True

    logging.info(
        f"Shutdown signal received: {signum}"
    )


signal.signal(
    signal.SIGINT,
    _handle_shutdown,
)

signal.signal(
    signal.SIGTERM,
    _handle_shutdown,
)


# ============================================================
# REDIS
# ============================================================

redis_client = None

if UPSTASH_REDIS_URL:
    redis_client = redis.from_url(
        UPSTASH_REDIS_URL,
        decode_responses=True,
    )


def verify_redis():
    if redis_client is None:
        raise RuntimeError(
            "UPSTASH_REDIS_URL is not configured"
        )

    redis_client.ping()

    logging.info(
        "Redis connection verified"
    )


# ============================================================
# TIME
# ============================================================

def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat()
        .replace("+00:00", "Z")
    )


# ============================================================
# QUERY NORMALIZATION
# ============================================================

def normalize_hashtag(
    value: str,
) -> str:
    """
    Convert a single-token trend label into a hashtag query.

    Examples:
        GaneshChaturthi       -> #GaneshChaturthi
        #GaneshChaturthi      -> #GaneshChaturthi
        MUMMA HEALED SCOUT OP -> MUMMA HEALED SCOUT OP

    Existing hashtags and multi-word phrases are preserved without forcing '#'.
    """
    value = value.strip()

    if not value:
        return value

    if value.startswith("#") or any(ch.isspace() for ch in value):
        return value

    return f"#{value}"


def x_search_query(
    value: str,
) -> str:
    """
    Preserve existing hashtags and multi-word or plain-text trend labels for X search.
    """
    return value.strip()


def reddit_query(
    value: str,
) -> str:
    """
    Expand hashtags and CamelCase/underscore trend labels into readable phrases for Reddit/YouTube.
    """
    value = value.strip()
    if not value:
        return value
    return expand_trend_search_queries(value)["primaryPhrase"] or value.lstrip("#")


# ============================================================
# HTTP
# ============================================================

_http_local = threading.local()

_retry_strategy = Retry(
    total=2,
    connect=2,
    read=1,
    status=1,
    backoff_factor=0.5,
    status_forcelist=(429, 500, 502, 503, 504),
    allowed_methods=frozenset(["GET"]),
    respect_retry_after_header=True,
)


def _get_http_session() -> requests.Session:
    """Return a thread-local requests.Session for safe concurrent daemon calls."""
    session = getattr(_http_local, "session", None)
    if session is None:
        session = requests.Session()
        session.headers.update({"Accept": "application/json"})
        adapter = HTTPAdapter(
            max_retries=_retry_strategy,
            pool_connections=20,
            pool_maxsize=20,
        )
        session.mount("http://", adapter)
        session.mount("https://", adapter)
        _http_local.session = session
    return session


http = _get_http_session()


# ============================================================
# API
# ============================================================

def get_json(
    path: str,
    params: dict,
    timeout: int = 45,
):
    url = (
        SCRAPER_API_URL
        + path
    )

    response = _get_http_session().get(
        url,
        params=params,
        timeout=timeout,
    )

    response.raise_for_status()

    body = response.json()

    if not isinstance(body, dict):
        raise ValueError(
            f"Expected JSON object from {path}"
        )

    return response.status_code, body


# ============================================================
# CANONICAL ACCESSORS
# ============================================================

def require_schema(
    body: dict,
    source: str,
):
    if body.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError(
            f"{source} returned unsupported "
            f"schemaVersion={body.get('schemaVersion')!r}; "
            f"expected {SCHEMA_VERSION!r}"
        )


def platform_block(
    body: dict,
    platform: str,
) -> dict:
    platforms = body.get("platforms")

    if not isinstance(platforms, dict):
        raise ValueError(
            "Canonical `platforms` must be an object"
        )

    block = platforms.get(platform)

    if not isinstance(block, dict):
        raise ValueError(
            f"Missing canonical platforms.{platform}"
        )

    return block


def canonical_events(
    body: dict,
) -> list:
    events = body.get("events")

    if not isinstance(events, list):
        raise ValueError(
            "Canonical `events` must be an array"
        )

    return events


def canonical_author_profiles(
    body: dict,
) -> list:
    profiles = body.get(
        "authorProfiles",
        [],
    )

    if not isinstance(profiles, list):
        raise ValueError(
            "Canonical `authorProfiles` "
            "must be an array"
        )

    return profiles


# ============================================================
# EVENT VALIDATION
# ============================================================

def validate_event_identity(
    event: dict,
):
    if not isinstance(event, dict):
        raise ValueError(
            "Event is not an object"
        )

    for field in (
        "eventId",
        "platform",
        "platformPostId",
    ):
        value = event.get(field)

        if not isinstance(value, str) or not value:
            raise ValueError(
                f"Event missing required "
                f"identity field: {field}"
            )

    platform = event["platform"]

    if platform not in SUPPORTED_PLATFORMS:
        raise ValueError(
            f"Unsupported event platform: "
            f"{platform!r}"
        )

    event_id = event["eventId"]

    if platform == "x":
        if not event_id.startswith("x:"):
            raise ValueError(
                f"Invalid X eventId: {event_id}"
            )

    elif platform == "reddit":
        if not event_id.startswith(("t3_", "t1_")):
            raise ValueError(
                f"Invalid Reddit eventId: {event_id}"
            )

    elif platform == "telegram":
        parts = event_id.split(":")

        if (
            len(parts) != 4
            or parts[0] != "telegram"
        ):
            raise ValueError(
                f"Invalid Telegram eventId: "
                f"{event_id}"
            )


def validate_events(
    events: list,
):
    seen_ids = set()

    for event in events:
        validate_event_identity(event)

        event_id = event["eventId"]

        if event_id in seen_ids:
            raise ValueError(
                f"Duplicate eventId in "
                f"collection: {event_id}"
            )

        seen_ids.add(event_id)


# ============================================================
# PROFILE VALIDATION
# ============================================================

def validate_profiles(
    profiles: list,
):
    seen_ids = set()

    for profile in profiles:
        if not isinstance(profile, dict):
            raise ValueError(
                "Author profile is not an object"
            )

        author_id = profile.get("authorId")

        if author_id is not None:
            if not isinstance(author_id, str):
                raise ValueError(
                    "authorId must be a string or null"
                )

            if author_id in seen_ids:
                continue

            seen_ids.add(author_id)


# ============================================================
# PLATFORM BLOCK VALIDATION
# ============================================================

def validate_platform_block(
    platform: str,
    block: dict,
    event_count: int,
):
    if not isinstance(block, dict):
        raise ValueError(
            f"{platform} platform block "
            "must be an object"
        )

    status = block.get("status")

    if status not in (
        "success",
        "success_with_results",
        "success_empty",
        "error",
        "rate_limited",
    ):
        raise ValueError(
            f"{platform} returned invalid "
            f"status={status!r}"
        )

    pagination = block.get("pagination")

    if not isinstance(pagination, dict):
        raise ValueError(
            f"{platform}.pagination "
            "must be an object"
        )

    records_collected = pagination.get(
        "recordsCollected"
    )

    if records_collected != event_count:
        raise ValueError(
            f"{platform}.pagination.recordsCollected "
            f"={records_collected} but received "
            f"{event_count} events"
        )


# ============================================================
# PLATFORM FAILURE BLOCK
# ============================================================

def _failure_block(
    platform: str,
    params: dict,
    status: str,
    code: str,
    message: str,
    retryable,
):
    requested_limit = params.get("limit")

    if requested_limit is None:
        requested_limit = params.get("count")

    return {
        "status": status,

        "pagination": {
            "requestedLimit": requested_limit,
            "primaryResultsReturned": 0,
            "relationshipRecordsCollected": 0,
            "recordsCollected": 0,
            "pagesFetched": 0,
            "hasMore": None,
            "stoppedBecause": (
                "rate_limited"
                if status == "rate_limited"
                else "platform_error"
            ),
        },

        "diagnostics": {
            "code": code,
            "message": message,
            "retryable": retryable,
        },
    }


# ============================================================
# PLATFORM COLLECTION
# ============================================================

def collect_platform_events(
    platform: str,
    path: str,
    params: dict,
):
    try:
        _, body = get_json(
            path,
            params,
            timeout=60,
        )

        require_schema(
            body,
            platform,
        )

        events = canonical_events(body)

        profiles = canonical_author_profiles(body)

        block = platform_block(
            body,
            platform,
        )

        validate_events(events)

        validate_profiles(profiles)

        validate_platform_block(
            platform,
            block,
            len(events),
        )

        return (
            events,
            profiles,
            block,
            body,
        )

    except requests.HTTPError as exc:
        status_code = (
            exc.response.status_code
            if exc.response is not None
            else None
        )

        if status_code == 429:
            status = "rate_limited"
            code = "RATE_LIMITED"
            retryable = True

        elif (
            status_code is not None
            and status_code >= 500
        ):
            status = "error"
            code = "HTTP_ERROR"
            retryable = True

        else:
            status = "error"
            code = "HTTP_ERROR"
            retryable = False

        message = (
            f"{platform} scraper API "
            f"returned HTTP {status_code}"
        )

        logging.error(
            f"{platform} collection failed: "
            f"HTTP {status_code}"
        )

        return (
            [],
            [],
            _failure_block(
                platform=platform,
                params=params,
                status=status,
                code=code,
                message=message,
                retryable=retryable,
            ),
            None,
        )

    except requests.RequestException as exc:
        logging.error(
            f"{platform} collection failed: "
            f"{type(exc).__name__}: {exc}"
        )

        return (
            [],
            [],
            _failure_block(
                platform=platform,
                params=params,
                status="error",
                code=type(exc).__name__.upper(),
                message=(
                    f"{platform} scraper API "
                    "request failed"
                ),
                retryable=True,
            ),
            None,
        )

    except Exception as exc:
        logging.error(
            f"{platform} collection failed: "
            f"{type(exc).__name__}: {exc}"
        )

        return (
            [],
            [],
            _failure_block(
                platform=platform,
                params=params,
                status="error",
                code=type(exc).__name__.upper(),
                message=(
                    f"{platform} collection "
                    "processing failed"
                ),
                retryable=None,
            ),
            None,
        )


# ============================================================
# AUTHOR PROFILE ENRICHMENT
# ============================================================

_author_cache_lock = threading.Lock()
_author_profile_cache: dict[str, tuple[float, list]] = {}
_AUTHOR_CACHE_TTL = 3600.0
_reddit_author_cooldown_until: float = 0.0


def collect_author_profiles(
    events: list,
):
    if AUTHOR_LOOKUP_LIMIT <= 0:
        return []

    global _reddit_author_cooldown_until

    profiles = []

    x_handles = []
    reddit_handles = []

    for event in events:
        if not isinstance(event, dict):
            continue

        platform = event.get("platform")
        author = event.get("author")

        if not isinstance(author, dict):
            continue

        handle = author.get("authorHandle")

        if not handle:
            continue

        if platform == "x":
            if handle not in x_handles:
                x_handles.append(handle)

        elif platform == "reddit":
            if handle not in reddit_handles:
                reddit_handles.append(handle)

    x_handles = x_handles[:AUTHOR_LOOKUP_LIMIT]
    reddit_handles = reddit_handles[:AUTHOR_LOOKUP_LIMIT]

    tasks: list[tuple[str, str, str]] = []
    now = time.monotonic()

    with _author_cache_lock:
        if X_AUTHOR_LOOKUP_ENABLED:
            for handle in x_handles:
                ckey = f"x:{handle.lower()}"
                cached = _author_profile_cache.get(ckey)
                if cached and cached[0] > now:
                    profiles.extend(cached[1])
                else:
                    tasks.append(("x", "/scrape/x/author", handle))

        if _reddit_author_cooldown_until <= now:
            for handle in reddit_handles:
                ckey = f"reddit:{handle.lower()}"
                cached = _author_profile_cache.get(ckey)
                if cached and cached[0] > now:
                    profiles.extend(cached[1])
                else:
                    tasks.append(("reddit", "/scrape/reddit/author", handle))

    if not tasks:
        return profiles

    def _fetch_one_author(plat: str, path: str, handle: str) -> tuple[str, str, list]:
        nonlocal_err = None
        try:
            _, body = get_json(path, {"handle": handle}, timeout=12)
            require_schema(body, f"{plat} author {handle}")
            fetched = canonical_author_profiles(body)
            validate_profiles(fetched)
            return plat, handle, fetched
        except Exception as exc:
            nonlocal_err = exc
            logging.warning(
                f"{plat.capitalize()} author lookup failed "
                f"for {handle}: "
                f"{type(exc).__name__}: {exc}"
            )
            return plat, handle, []

    with ThreadPoolExecutor(max_workers=min(AUTHOR_ENRICH_CONCURRENCY, len(tasks))) as pool:
        futures = [pool.submit(_fetch_one_author, p, path, h) for p, path, h in tasks]
        reddit_failures = 0
        for fut in as_completed(futures):
            plat, handle, fetched = fut.result()
            ckey = f"{plat}:{handle.lower()}"
            if fetched:
                with _author_cache_lock:
                    if len(_author_profile_cache) >= 500:
                        _author_profile_cache.clear()
                    _author_profile_cache[ckey] = (time.monotonic() + _AUTHOR_CACHE_TTL, fetched)
                profiles.extend(fetched)
            elif plat == "reddit":
                reddit_failures += 1

        if reddit_failures >= 2:
            with _author_cache_lock:
                _reddit_author_cooldown_until = time.monotonic() + 600.0

    return profiles


# ============================================================
# PROFILE MERGE
# ============================================================

def merge_profiles(
    *profile_lists,
):
    result = []
    seen = set()

    for profile_list in profile_lists:
        if not isinstance(profile_list, list):
            continue

        for profile in profile_list:
            if not isinstance(profile, dict):
                continue

            profile_id = profile.get(
                "authorId"
            )

            if not profile_id:
                result.append(profile)
                continue

            if profile_id in seen:
                continue

            seen.add(profile_id)
            result.append(profile)

    return result


# ============================================================
# QUALITY
# ============================================================

def build_quality_errors(
    platform_blocks: dict,
):
    errors = []

    for platform, block in platform_blocks.items():
        if not isinstance(block, dict):
            continue

        status = block.get("status")

        if status not in (
            "error",
            "rate_limited",
        ):
            continue

        diagnostics = block.get(
            "diagnostics"
        )

        if isinstance(diagnostics, dict):
            errors.append({
                "platform": platform,
                "code": diagnostics.get(
                    "code",
                    "PLATFORM_ERROR",
                ),
                "message": diagnostics.get(
                    "message",
                    f"{platform} collection failed",
                ),
                "retryable": diagnostics.get(
                    "retryable"
                ),
            })

        else:
            errors.append({
                "platform": platform,
                "code": "PLATFORM_ERROR",
                "message": (
                    f"{platform} collection failed"
                ),
                "retryable": None,
            })

    return errors


# ============================================================
# TREND COLLECTION
# ============================================================

def fetch_trends():
    try:
        _, body = get_json(
            "/scrape/trends/discover",
            {
                "mode": TREND_DISCOVERY_MODE,
                "limit": max(1, min(TOP_TREND_LIMIT, 50)),
            },
            timeout=35,
        )

        require_schema(
            body,
            "Trend discovery",
        )

        block = platform_block(
            body,
            "discovery",
        )

        trends = block.get("trends")
        sources = block.get("sources") or []

        if not isinstance(trends, list):
            raise ValueError(
                "platforms.discovery.trends must be an array"
            )

        if trends:
            logging.info(
                f"Discovered {len(trends)} trends via {', '.join(sources) or 'discovery'} "
                f"(mode={TREND_DISCOVERY_MODE})"
            )
            return trends

    except Exception as exc:
        logging.warning(
            f"Multi-source trend discovery failed ({type(exc).__name__}: {exc}); "
            "falling back to /scrape/x/trends"
        )

    try:
        _, body = get_json(
            "/scrape/x/trends",
            {},
            timeout=30,
        )

        require_schema(
            body,
            "X trends",
        )

        block = platform_block(
            body,
            "x",
        )

        trends = block.get("trends")

        if not isinstance(trends, list):
            raise ValueError(
                "platforms.x.trends "
                "must be an array"
            )

        return trends

    except Exception as exc:
        logging.error(
            f"Failed to fetch X trends: "
            f"{type(exc).__name__}: {exc}"
        )

        return []


# ============================================================
# COLLECTION BUILDER
# ============================================================

def build_collection(
    *,
    collection_id: str,
    started_at: str,
    completed_at: str,
    trend_obj: dict,
    events: list,
    author_profiles: list,
    platform_blocks: dict,
):
    target_label = trend_obj.get("label")

    trend_rank = trend_obj.get("rank")

    provider_volume = trend_obj.get("volume")

    discovered_at = (
        trend_obj.get("observedAt")
        or started_at
    )

    return {
        "schemaVersion": SCHEMA_VERSION,

        "collection": {
            "collectionId": collection_id,
            "platformsRequested": [
                p
                for p in ("x", "reddit", "telegram", "youtube")
                if p in platform_blocks
            ],
            "startedAt": started_at,
            "completedAt": completed_at,
        },

        "trend": {
            "trendId": (
                f"trend:{target_label}"
                if target_label
                else None
            ),
            "label": target_label,
            "query": target_label,
            "rank": trend_rank,
            "volume": provider_volume,
            "volumeSource": (
                trend_obj.get("volumeSource")
                or ("x" if provider_volume is not None else None)
            ),
            "discoveredAt": discovered_at,
        },

        "platforms": platform_blocks,

        "events": events,

        "authorProfiles": author_profiles,

        "communities": [],

        "quality": {
            "recordsCollected": len(events),
            "warnings": [],
            "errors": build_quality_errors(
                platform_blocks
            ),
        },
    }


# ============================================================
# COMPLETE PAYLOAD VALIDATION
# ============================================================

def validate_payload(
    payload: dict,
):
    from app.processing.validator import (
        validate_collection,
    )

    if not isinstance(payload, dict):
        raise ValueError(
            "Collection payload must be an object"
        )

    validated = validate_collection(
        payload
    )

    if not isinstance(validated, dict):
        raise ValueError(
            "Validator did not return "
            "a JSON object"
        )

    if validated.get(
        "schemaVersion"
    ) != SCHEMA_VERSION:
        raise ValueError(
            "Validator changed/removed "
            "schemaVersion"
        )

    # --------------------------------------------------------
    # Required top-level structure
    # --------------------------------------------------------

    required = (
        "schemaVersion",
        "collection",
        "trend",
        "platforms",
        "events",
        "authorProfiles",
        "communities",
        "quality",
    )

    for field in required:
        if field not in validated:
            raise ValueError(
                f"Missing canonical field: {field}"
            )

    if "payload" in validated:
        raise ValueError(
            "Canonical payload must not contain "
            "a top-level `payload` wrapper"
        )

    # --------------------------------------------------------
    # Events
    # --------------------------------------------------------

    events = validated.get("events")

    if not isinstance(events, list):
        raise ValueError(
            "Canonical events must be an array"
        )

    validate_events(events)

    # --------------------------------------------------------
    # Profiles
    # --------------------------------------------------------

    profiles = validated.get(
        "authorProfiles"
    )

    if not isinstance(profiles, list):
        raise ValueError(
            "Canonical authorProfiles "
            "must be an array"
        )

    validate_profiles(profiles)

    # --------------------------------------------------------
    # Communities
    # --------------------------------------------------------

    communities = validated.get(
        "communities"
    )

    if not isinstance(communities, list):
        raise ValueError(
            "Canonical communities "
            "must be an array"
        )

    # --------------------------------------------------------
    # Platforms
    # --------------------------------------------------------

    platforms = validated.get(
        "platforms"
    )

    if not isinstance(platforms, dict):
        raise ValueError(
            "Canonical platforms "
            "must be an object"
        )

    for platform in SUPPORTED_PLATFORMS:
        if platform not in platforms:
            raise ValueError(
                f"Missing platform block: {platform}"
            )

        validate_platform_block(
            platform,
            platforms[platform],
            sum(
                1
                for event in events
                if event.get("platform") == platform
            ),
        )

    # --------------------------------------------------------
    # Quality
    # --------------------------------------------------------

    quality = validated.get("quality")

    if not isinstance(quality, dict):
        raise ValueError(
            "Canonical quality "
            "must be an object"
        )

    if quality.get(
        "recordsCollected"
    ) != len(events):
        raise ValueError(
            "quality.recordsCollected "
            "does not equal events count"
        )

    return validated


# ============================================================
# REDIS PUBLISH
# ============================================================

def publish_collection(
    payload: dict,
):
    if redis_client is None:
        raise RuntimeError(
            "Redis client is not configured"
        )

    payload = validate_payload(payload)

    serialized = json.dumps(
        payload,
        ensure_ascii=False,
        separators=(",", ":"),
    )

    redis_id = redis_client.xadd(
        STREAM_KEY,
        {
            "data": serialized,
        },
    )

    return redis_id


# ============================================================
# X BUDGET CACHE & SKIP HELPERS
# ============================================================

_X_TREND_CACHE_MAX_ENTRIES = 256
_x_trend_cache: dict[str, dict] = {}
_x_trend_cache_lock = threading.Lock()


def _get_cached_x_result(cache_key: str):
    if X_TREND_CACHE_TTL_S <= 0 or not cache_key:
        return None
    now = time.monotonic()
    with _x_trend_cache_lock:
        entry = _x_trend_cache.get(cache_key)
        if not entry:
            return None
        age_s = now - entry["ts"]
        if age_s >= X_TREND_CACHE_TTL_S:
            _x_trend_cache.pop(cache_key, None)
            return None
        events = copy.deepcopy(entry["events"])
        profiles = copy.deepcopy(entry["profiles"])
        block = copy.deepcopy(entry["block"])

    diag = dict(block.get("diagnostics") or {})
    diag["cached"] = True
    diag["cacheAgeSec"] = round(age_s, 1)
    block["diagnostics"] = diag
    return events, profiles, block


def _store_cached_x_result(
    cache_key: str,
    x_events: list,
    x_profiles: list,
    x_block: dict,
) -> None:
    if X_TREND_CACHE_TTL_S <= 0 or not cache_key:
        return
    if not isinstance(x_block, dict) or x_block.get("status") != "success":
        return
    if not x_events:
        return

    with _x_trend_cache_lock:
        if len(_x_trend_cache) >= _X_TREND_CACHE_MAX_ENTRIES:
            oldest_key = min(
                _x_trend_cache,
                key=lambda k: _x_trend_cache[k]["ts"],
            )
            _x_trend_cache.pop(oldest_key, None)
        _x_trend_cache[cache_key] = {
            "ts": time.monotonic(),
            "events": copy.deepcopy(x_events),
            "profiles": copy.deepcopy(x_profiles),
            "block": copy.deepcopy(x_block),
        }


def _x_budget_skipped_block(
    requested_limit: int,
    reason: str,
    message: str,
) -> dict:
    return {
        "status": "success",
        "pagination": {
            "requestedLimit": requested_limit,
            "primaryResultsReturned": 0,
            "relationshipRecordsCollected": 0,
            "recordsCollected": 0,
            "pagesFetched": 0,
            "hasMore": False,
            "stoppedBecause": reason,
        },
        "diagnostics": {
            "code": reason.upper(),
            "message": message,
            "skippedByBudget": True,
        },
    }


# ============================================================
# ONE TREND
# ============================================================

def _merge_platform_fallback_runs(
    base_events: list[dict],
    base_profiles: list[dict],
    base_block: dict | None,
    extra_runs: list[tuple[list[dict], list[dict], dict | None]],
    cap_limit: int,
) -> tuple[list[dict], list[dict], dict | None]:
    """Merge deduplicated fallback-query events & profiles into a platform collection slice."""
    merged_events = list(base_events or [])
    seen_eids = {ev.get("eventId") for ev in merged_events if isinstance(ev, dict) and ev.get("eventId")}
    merged_profiles = list(base_profiles or [])
    seen_pids = {p.get("authorId") for p in merged_profiles if isinstance(p, dict) and p.get("authorId")}

    for extra_ev, extra_prof, _ in extra_runs:
        for ev in extra_ev or []:
            if len(merged_events) >= cap_limit:
                break
            eid = ev.get("eventId") if isinstance(ev, dict) else None
            if not eid or eid in seen_eids:
                continue
            seen_eids.add(eid)
            merged_events.append(ev)
        for prof in extra_prof or []:
            pid = prof.get("authorId") if isinstance(prof, dict) else None
            if pid and pid not in seen_pids:
                seen_pids.add(pid)
                merged_profiles.append(prof)

    updated_block = dict(base_block) if isinstance(base_block, dict) else base_block
    if isinstance(updated_block, dict) and merged_events:
        updated_block["status"] = "success"
        pag = dict(updated_block.get("pagination") or {})
        pag["recordsCollected"] = len(merged_events)
        updated_block["pagination"] = pag
    return merged_events, merged_profiles, updated_block


def collect_one_trend(
    trend_obj: dict,
    trend_rank: int | None = None,
):
    if not isinstance(
        trend_obj,
        dict,
    ):
        raise ValueError(
            "Trend must be an object"
        )

    target_label = trend_obj.get("label")

    if not isinstance(
        target_label,
        str,
    ) or not target_label.strip():
        raise ValueError(
            "Trend has no valid label"
        )

    target_label = target_label.strip()

    # --------------------------------------------------------
    # Platform-specific query forms
    # --------------------------------------------------------

    query_plan = expand_trend_search_queries(target_label)
    bilingual = expand_bilingual_queries(target_label)

    x_query = query_plan["xQuery"] or x_search_query(target_label)
    reddit_search_query = query_plan["primaryPhrase"] or reddit_query(target_label)
    telegram_query = (
        query_plan["primaryPhrase"]
        if query_plan.get("isCompoundHashtag") and query_plan.get("primaryPhrase")
        else normalize_hashtag(target_label)
    )
    youtube_search_query = reddit_search_query

    if isinstance(trend_obj, dict) and bilingual.get("aliases"):
        trend_obj = dict(trend_obj)
        trend_obj["bilingualAliases"] = bilingual["aliases"]

    fallback_queries = list(
        dict.fromkeys(
            q for q in [
                *query_plan.get("fallbacks", []),
                *(bilingual.get("aliases") or []),
                normalize_hashtag(target_label) if query_plan.get("isCompoundHashtag") else "",
            ]
            if q and q.strip()
        )
    )

    logging.info(
        f"Trend queries: "
        f"X={x_query!r}, "
        f"Reddit={reddit_search_query!r}, "
        f"Telegram={telegram_query!r}"
        + (f", Fallbacks={fallback_queries!r}" if fallback_queries else "")
    )

    collection_id = str(uuid.uuid4())

    started_at = utc_now()

    logging.info(
        f"Starting collection "
        f"{collection_id} "
        f"for trend={target_label}"
    )

    # --------------------------------------------------------
    # X + REDDIT + TELEGRAM (PARALLEL WITH X BUDGET GUARD)
    # --------------------------------------------------------

    effective_rank = (
        trend_rank
        if trend_rank is not None
        else trend_obj.get("rank")
    )
    try:
        effective_rank_num = int(effective_rank) if effective_rank is not None else None
    except (TypeError, ValueError):
        effective_rank_num = None

    x_cache_key = x_query.strip().casefold()
    cached_x = _get_cached_x_result(x_cache_key)
    skip_x_by_cap = (
        cached_x is None
        and X_TOP_TRENDS_LIMIT > 0
        and effective_rank_num is not None
        and effective_rank_num > X_TOP_TRENDS_LIMIT
    )

    with ThreadPoolExecutor(max_workers=4) as platform_pool:
        fut_x = None
        if cached_x is None and not skip_x_by_cap:
            fut_x = platform_pool.submit(
                collect_platform_events,
                platform="x",
                path="/scrape/x/tweets",
                params={
                    "keyword": x_query,
                    "limit": POSTS_PER_TREND,
                },
            )
        fut_reddit = platform_pool.submit(
            collect_platform_events,
            platform="reddit",
            path="/scrape/reddit/search",
            params={
                "keyword": reddit_search_query,
                "limit": REDDIT_POSTS_PER_TREND,
            },
        )
        fut_telegram = platform_pool.submit(
            collect_platform_events,
            platform="telegram",
            path="/scrape/telegram/search",
            params={
                "keyword": telegram_query,
                "limit": TELEGRAM_MESSAGES_PER_TREND,
            },
        )
        fut_youtube = None
        if YOUTUBE_COMMENTS_PER_TREND > 0:
            fut_youtube = platform_pool.submit(
                collect_platform_events,
                platform="youtube",
                path="/scrape/youtube/search",
                params={
                    "keyword": youtube_search_query,
                    "limit": YOUTUBE_COMMENTS_PER_TREND,
                },
            )

        if cached_x is not None:
            x_events, x_profiles, x_block = cached_x
            logging.info(
                f"{target_label}: Reusing cached X payload "
                f"({len(x_events)} events, ttl={X_TREND_CACHE_TTL_S}s)"
            )
        elif skip_x_by_cap:
            x_events = []
            x_profiles = []
            x_block = _x_budget_skipped_block(
                requested_limit=POSTS_PER_TREND,
                reason="x_top_trends_cap",
                message=(
                    f"Rank #{effective_rank_num} skipped X live scrape "
                    f"(X_TOP_TRENDS_LIMIT={X_TOP_TRENDS_LIMIT}); Reddit/Telegram/GT remain active."
                ),
            )
            logging.info(
                f"{target_label}: Skipping X live scrape at rank #{effective_rank_num} "
                f"(X_TOP_TRENDS_LIMIT={X_TOP_TRENDS_LIMIT})"
            )
        else:
            assert fut_x is not None
            x_events, x_profiles, x_block, _ = fut_x.result()
            _store_cached_x_result(x_cache_key, x_events, x_profiles, x_block)

        reddit_events, reddit_profiles, reddit_block, _ = fut_reddit.result()
        telegram_events, telegram_profiles, telegram_block, _ = fut_telegram.result()
        if fut_youtube is not None:
            youtube_events, youtube_profiles, youtube_block, _ = fut_youtube.result()
        else:
            youtube_events, youtube_profiles, youtube_block = [], [], None

    # Multi-query fallback expansion when primary expanded query returns sparse results
    fallback_min_events = int(os.getenv("FALLBACK_MIN_EVENTS", 5))
    if fallback_queries and fallback_min_events > 0:
        fb_specs: list[tuple[str, str, str, int]] = []
        if len(reddit_events) < fallback_min_events and (not reddit_block or reddit_block.get("status") != "error"):
            rd_alts = [q for q in fallback_queries if q.casefold() != reddit_search_query.casefold() and not q.startswith("#")][:2]
            for alt_q in rd_alts:
                fb_specs.append(("reddit", "/scrape/reddit/search", alt_q, REDDIT_POSTS_PER_TREND))
        if len(telegram_events) < fallback_min_events and (not telegram_block or telegram_block.get("status") != "error"):
            tg_alts = [q for q in fallback_queries if q.casefold() != telegram_query.casefold()][:2]
            for alt_q in tg_alts:
                fb_specs.append(("telegram", "/scrape/telegram/search", alt_q, TELEGRAM_MESSAGES_PER_TREND))
        if (
            YOUTUBE_COMMENTS_PER_TREND > 0
            and len(youtube_events) < fallback_min_events
            and (not youtube_block or youtube_block.get("status") != "error")
        ):
            yt_alts = [q for q in fallback_queries if q.casefold() != youtube_search_query.casefold() and not q.startswith("#")][:2]
            for alt_q in yt_alts:
                fb_specs.append(("youtube", "/scrape/youtube/search", alt_q, YOUTUBE_COMMENTS_PER_TREND))

        if fb_specs:
            fb_results: dict[str, list[tuple[list[dict], list[dict], dict | None]]] = {
                "reddit": [],
                "telegram": [],
                "youtube": [],
            }
            with ThreadPoolExecutor(max_workers=min(6, len(fb_specs))) as fb_pool:
                fb_futs = {
                    fb_pool.submit(
                        collect_platform_events,
                        platform=plat,
                        path=api_path,
                        params={"keyword": alt_q, "limit": lim},
                    ): plat
                    for plat, api_path, alt_q, lim in fb_specs
                }
                for fut, plat in fb_futs.items():
                    ev_list, prof_list, blk, _ = fut.result()
                    fb_results[plat].append((ev_list, prof_list, blk))

            if fb_results["reddit"]:
                reddit_events, reddit_profiles, reddit_block = _merge_platform_fallback_runs(
                    reddit_events, reddit_profiles, reddit_block, fb_results["reddit"], REDDIT_POSTS_PER_TREND
                )
            if fb_results["telegram"]:
                telegram_events, telegram_profiles, telegram_block = _merge_platform_fallback_runs(
                    telegram_events, telegram_profiles, telegram_block, fb_results["telegram"], TELEGRAM_MESSAGES_PER_TREND
                )
            if fb_results["youtube"]:
                youtube_events, youtube_profiles, youtube_block = _merge_platform_fallback_runs(
                    youtube_events, youtube_profiles, youtube_block, fb_results["youtube"], YOUTUBE_COMMENTS_PER_TREND
                )

    # Harvest embedded x.com/.../status/<id> links from Reddit/Telegram/YouTube & hydrate free via syndication
    harvested_ids = extract_tweet_ids_from_events(
        reddit_events + telegram_events + youtube_events,
        max_ids=12,
    )
    if harvested_ids:
        existing_x_ids = {
            str(ev.get("platformPostId") or ev.get("eventId") or "").replace("x:", "")
            for ev in x_events
            if isinstance(ev, dict)
        }
        new_ids = [tid for tid in harvested_ids if tid not in existing_x_ids]
        if new_ids:
            syn_events, syn_profiles, syn_block, _ = collect_platform_events(
                platform="x",
                path="/scrape/x/syndication",
                params={
                    "keyword": target_label,
                    "ids": ",".join(new_ids[:12]),
                    "limit": min(12, len(new_ids)),
                },
            )
            if syn_events:
                x_events, x_profiles, x_block = _merge_platform_fallback_runs(
                    x_events,
                    x_profiles,
                    x_block if isinstance(x_block, dict) else syn_block,
                    [(syn_events, syn_profiles, syn_block)],
                    cap_limit=max(POSTS_PER_TREND, len(x_events) + len(syn_events)),
                )
                logging.info(
                    f"{target_label}: Syndication hydrated {len(syn_events)} embedded X post(s) from {len(new_ids)} link(s)"
                )

    logging.info(
        f"{target_label}: "
        f"X={len(x_events)} Reddit={len(reddit_events)} "
        f"Telegram={len(telegram_events)} YouTube={len(youtube_events)}"
    )

    # --------------------------------------------------------
    # COMBINE
    # --------------------------------------------------------

    events = (
        x_events
        + reddit_events
        + telegram_events
        + youtube_events
    )

    expected_event_count = (
        len(x_events)
        + len(reddit_events)
        + len(telegram_events)
        + len(youtube_events)
    )

    if len(events) != expected_event_count:
        raise RuntimeError(
            "Event conservation failed "
            "before collection build"
        )

    validate_events(events)

    # --------------------------------------------------------
    # PROFILES
    # --------------------------------------------------------

    author_profiles = merge_profiles(
        x_profiles,
        reddit_profiles,
        telegram_profiles,
        youtube_profiles,
    )

    if AUTHOR_LOOKUP_LIMIT > 0:
        try:
            enriched_profiles = (
                collect_author_profiles(events)
            )

            author_profiles = merge_profiles(
                author_profiles,
                enriched_profiles,
            )

        except Exception as exc:
            logging.warning(
                f"Author enrichment failed "
                f"for {target_label}: "
                f"{type(exc).__name__}: {exc}"
            )

    validate_profiles(author_profiles)

    # --------------------------------------------------------
    # PLATFORM BLOCKS
    # --------------------------------------------------------

    platform_blocks = {
        "x": x_block,
        "reddit": reddit_block,
        "telegram": telegram_block,
    }
    if youtube_block is not None:
        platform_blocks["youtube"] = youtube_block

    # --------------------------------------------------------
    # BUILD
    # --------------------------------------------------------

    completed_at = utc_now()

    payload = build_collection(
        collection_id=collection_id,
        started_at=started_at,
        completed_at=completed_at,
        trend_obj=trend_obj,
        events=events,
        author_profiles=author_profiles,
        platform_blocks=platform_blocks,
    )

    # --------------------------------------------------------
    # VALIDATE
    # --------------------------------------------------------

    payload = validate_payload(payload)

    # --------------------------------------------------------
    # FINAL CONSERVATION
    # --------------------------------------------------------

    if len(payload["events"]) != expected_event_count:
        raise RuntimeError(
            "Event conservation failed "
            "after validation"
        )

    # --------------------------------------------------------
    # PUBLISH
    # --------------------------------------------------------

    redis_id = publish_collection(
        payload
    )

    logging.info(
        f"Published collection "
        f"{collection_id}: "
        f"redisId={redis_id}, "
        f"trend={target_label}, "
        f"events={len(payload['events'])}"
    )

    return redis_id, len(payload["events"])


# ============================================================
# TIERED PROGRESSIVE TREND EXPANSION (5 -> 10 -> 15)
# ============================================================

_local_tier_stats: dict[str, dict] = {}
_tier_stats_lock = threading.Lock()


def _norm_tier_key(label: str) -> str:
    return str(label or "").strip().casefold()


def _get_tier_stat(label: str) -> dict:
    key = _norm_tier_key(label)
    with _tier_stats_lock:
        if key in _local_tier_stats:
            return dict(_local_tier_stats[key])

    if redis_client is not None:
        try:
            raw = redis_client.hget(TIER_STATS_REDIS_KEY, key)
            if raw:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    stat = {
                        "label": parsed.get("label", label),
                        "events": int(parsed.get("events", 0)),
                        "collections": int(parsed.get("collections", 0)),
                        "attempts": int(parsed.get("attempts", 0)),
                    }
                    with _tier_stats_lock:
                        _local_tier_stats[key] = stat
                    return dict(stat)
        except Exception as exc:
            logging.debug(f"Tier stat Redis read failed for {label}: {exc}")

    return {"label": label, "events": 0, "collections": 0, "attempts": 0}


def _record_tier_stat(label: str, event_count: int) -> dict:
    key = _norm_tier_key(label)
    with _tier_stats_lock:
        if key in _local_tier_stats:
            stat = dict(_local_tier_stats[key])
        else:
            stat = {"label": label, "events": 0, "collections": 0, "attempts": 0}
        stat["label"] = label
        stat["attempts"] = int(stat.get("attempts", 0)) + 1
        stat["events"] = int(stat.get("events", 0)) + max(0, int(event_count))
        if event_count > 0:
            stat["collections"] = int(stat.get("collections", 0)) + 1
        stat["updatedAt"] = utc_now()
        _local_tier_stats[key] = stat

    if redis_client is not None:
        try:
            redis_client.hset(TIER_STATS_REDIS_KEY, key, json.dumps(stat))
        except Exception as exc:
            logging.debug(f"Tier stat Redis write failed for {label}: {exc}")

    return stat


def _is_trend_data_sufficient(stat: dict) -> bool:
    has_volume = stat.get("events", 0) >= TIER_MIN_EVENTS
    has_timestamps = stat.get("collections", 0) >= TIER_MIN_COLLECTIONS
    exhausted_attempts = stat.get("attempts", 0) >= TIER_MAX_ATTEMPTS
    return (has_volume and has_timestamps) or exhausted_attempts


def _evaluate_tier_gate(tier_trends: list[dict]) -> tuple[bool, int, list[str]]:
    """Return (all_ready, ready_count, missing_summaries) for one tier slice."""
    if not tier_trends:
        return False, 0, ["no trends in tier"]

    ready_count = 0
    missing: list[str] = []
    for t in tier_trends:
        label = t["label"]
        stat = _get_tier_stat(label)
        if _is_trend_data_sufficient(stat):
            ready_count += 1
        else:
            missing.append(
                f"{label} (ev={stat['events']}/{TIER_MIN_EVENTS}, "
                f"col={stat['collections']}/{TIER_MIN_COLLECTIONS}, "
                f"try={stat['attempts']}/{TIER_MAX_ATTEMPTS})"
            )

    return len(missing) == 0, ready_count, missing


def _seed_tier_stats_from_frontend():
    """Hydrate initial trend readiness from persisted Postgres trends via /api/trends."""
    if not FRONTEND_API_URL:
        return
    try:
        resp = http.get(f"{FRONTEND_API_URL}/api/trends?limit=50&fields=keys", timeout=5)
        if resp.status_code != 200:
            return
        body = resp.json() or {}
        trends = body.get("trends") or []
        seeded = 0
        for item in trends:
            name = item.get("name")
            vol = int(item.get("vol") or 0)
            if not name or vol <= 0:
                continue
            key = _norm_tier_key(name)
            existing = _get_tier_stat(name)
            if existing["events"] >= vol:
                continue
            stat = {
                "label": name,
                "events": max(existing["events"], vol),
                "collections": max(
                    existing["collections"],
                    TIER_MIN_COLLECTIONS if vol >= TIER_MIN_EVENTS else 1,
                ),
                "attempts": max(existing["attempts"], 1),
                "updatedAt": utc_now(),
            }
            _local_tier_stats[key] = stat
            if redis_client is not None:
                redis_client.hset(TIER_STATS_REDIS_KEY, key, json.dumps(stat))
            seeded += 1
        if seeded > 0:
            logging.info(f"Seeded tier readiness stats for {seeded} existing DB trend(s)")
    except Exception as exc:
        logging.debug(f"Tier seed from frontend API skipped: {exc}")


def _build_tier_slices(unique_trends: list[dict]) -> list[tuple[int, int, list[dict]]]:
    """Partition deduplicated trends into progressive cumulative tier ranges."""
    if not TIERED_SCRAPING_ENABLED:
        return [(1, len(unique_trends), unique_trends)]

    caps = sorted({c for c in TIER_BREAKPOINTS if c > 0})
    slices: list[tuple[int, int, list[dict]]] = []
    start = 0
    for cap in caps:
        end = min(cap, len(unique_trends))
        if end > start:
            slices.append((start + 1, end, unique_trends[start:end]))
            start = end
        if start >= len(unique_trends):
            break
    if start < len(unique_trends):
        slices.append((start + 1, len(unique_trends), unique_trends[start:]))
    return slices


# ============================================================
# DAEMON
# ============================================================

def run_daemon():
    if redis_client is None:
        logging.error(
            "No UPSTASH_REDIS_URL found. Exiting."
        )
        return

    verify_redis()

    if TIERED_SCRAPING_ENABLED:
        _seed_tier_stats_from_frontend()

    logging.info(
        "Starting Continuous Scraper Daemon"
    )

    logging.info(
        f"Scraper API: {SCRAPER_API_URL}"
    )

    logging.info(
        f"Redis Stream: {STREAM_KEY}"
    )

    logging.info(
        f"Schema Version: {SCHEMA_VERSION}"
    )

    logging.info(
        f"Collector Version: {COLLECTOR_VERSION}"
    )

    logging.info(
        f"Top trends cap: {TOP_TREND_LIMIT} | "
        f"Tiered={TIERED_SCRAPING_ENABLED} {TIER_BREAKPOINTS} "
        f"(minEvents={TIER_MIN_EVENTS}, minCollections={TIER_MIN_COLLECTIONS}, maxAttempts={TIER_MAX_ATTEMPTS})"
    )

    logging.info(
        f"X posts/trend: {POSTS_PER_TREND} | "
        f"X top-N cap: {X_TOP_TRENDS_LIMIT or 'unlimited'} | "
        f"X cache TTL: {X_TREND_CACHE_TTL_S}s | "
        f"Author lookup limit: {AUTHOR_LOOKUP_LIMIT} | "
        f"Discovery mode: {TREND_DISCOVERY_MODE}"
    )

    logging.info(
        f"Reddit posts/trend: "
        f"{REDDIT_POSTS_PER_TREND}"
    )

    logging.info(
        f"Telegram messages/trend: "
        f"{TELEGRAM_MESSAGES_PER_TREND} | "
        f"YouTube comments/trend: {YOUTUBE_COMMENTS_PER_TREND}"
    )

    while not _shutdown_requested:

        cycle_started = time.monotonic()

        try:
            # =================================================
            # FETCH TRENDS (X + FREE COOKIE-FREE FALLBACKS)
            # =================================================

            logging.info(
                f"Discovering top {TOP_TREND_LIMIT} India trends (mode={TREND_DISCOVERY_MODE})..."
            )

            trends = fetch_trends()

            if not trends:
                logging.warning(
                    "No trends returned from any discovery source. "
                    f"Retrying in {TREND_REFRESH_INTERVAL}s."
                )

                for _ in range(
                    TREND_REFRESH_INTERVAL
                ):
                    if _shutdown_requested:
                        break
                    time.sleep(1)

                continue

            # =================================================
            # DEDUPLICATE TRENDS
            # =================================================

            unique_trends = []
            seen = set()

            for trend in trends:
                if not isinstance(
                    trend,
                    dict,
                ):
                    continue

                label = trend.get("label")

                if not isinstance(
                    label,
                    str,
                ) or not label.strip():
                    continue

                label = label.strip()

                key = label.casefold()

                if key in seen:
                    continue

                seen.add(key)

                normalized_trend = dict(trend)
                normalized_trend["label"] = label

                unique_trends.append(
                    normalized_trend
                )

                if len(unique_trends) >= TOP_TREND_LIMIT:
                    break

            logging.info(
                f"Selected "
                f"{len(unique_trends)} "
                f"unique trends"
            )

            if not unique_trends:
                logging.warning(
                    "No usable trends after "
                    "deduplication."
                )

                elapsed = (
                    time.monotonic()
                    - cycle_started
                )

                sleep_for = max(
                    0,
                    TREND_REFRESH_INTERVAL
                    - elapsed,
                )

                for _ in range(
                    int(sleep_for)
                ):
                    if _shutdown_requested:
                        break
                    time.sleep(1)

                continue

            # =================================================
            # COLLECT TRENDS CONCURRENTLY BY TIER (OR FULL BATCH)
            # =================================================

            tier_slices = _build_tier_slices(unique_trends)
            for tier_idx, (rank_start, rank_end, tier_trends) in enumerate(tier_slices):
                if _shutdown_requested:
                    break

                workers = min(TREND_CONCURRENCY, len(tier_trends))
                logging.info(
                    f"Starting Tier {tier_idx + 1} (ranks {rank_start}-{rank_end}, "
                    f"{len(tier_trends)} trend(s), concurrency={workers})"
                )

                def _run_one_trend(rank_num: int, trend_obj: dict):
                    label = trend_obj["label"]
                    logging.info(
                        f"Processing trend [{rank_num}/{len(unique_trends)}] {label}"
                    )
                    collected_count = 0
                    try:
                        _, collected_count = collect_one_trend(
                            trend_obj,
                            trend_rank=rank_num,
                        )
                    except Exception as exc:
                        logging.exception(
                            f"Trend collection failed for {label}: {exc}"
                        )
                    finally:
                        if TIERED_SCRAPING_ENABLED:
                            _record_tier_stat(label, collected_count)
                    return label, collected_count

                with ThreadPoolExecutor(max_workers=workers) as trend_pool:
                    future_map = {
                        trend_pool.submit(_run_one_trend, rank_start + offset, trend_obj): trend_obj["label"]
                        for offset, trend_obj in enumerate(tier_trends)
                        if not _shutdown_requested
                    }
                    for fut in as_completed(future_map):
                        fut.result()

                if TIERED_SCRAPING_ENABLED and tier_idx + 1 < len(tier_slices):
                    next_start, next_end, _ = tier_slices[tier_idx + 1]
                    all_ready, ready_count, missing = _evaluate_tier_gate(tier_trends)
                    if not all_ready:
                        logging.info(
                            f"Tier gate [ranks {rank_start}-{rank_end} -> {next_start}-{next_end}] "
                            f"LOCKED ({ready_count}/{len(tier_trends)} ready). "
                            f"Holding compute on current tier. Needs: {'; '.join(missing)}"
                        )
                        break
                    logging.info(
                        f"Tier gate [ranks {rank_start}-{rank_end} -> {next_start}-{next_end}] "
                        f"UNLOCKED ({ready_count}/{len(tier_trends)} ready). Expanding to next tier."
                    )

            # =================================================
            # REFRESH INTERVAL
            # =================================================

            if _shutdown_requested:
                break

            elapsed = (
                time.monotonic()
                - cycle_started
            )

            sleep_for = max(
                0,
                TREND_REFRESH_INTERVAL
                - elapsed,
            )

            logging.info(
                f"Collection cycle complete. "
                f"Elapsed={elapsed:.1f}s. "
                f"Next trend refresh in "
                f"{sleep_for:.1f}s."
            )

            for _ in range(
                int(sleep_for)
            ):
                if _shutdown_requested:
                    break
                time.sleep(1)

        except KeyboardInterrupt:
            break

        except Exception as exc:
            logging.exception(
                f"Daemon cycle failed: {exc}"
            )

            for _ in range(
                TREND_REFRESH_INTERVAL
            ):
                if _shutdown_requested:
                    break
                time.sleep(1)

    logging.info(
        "Continuous Scraper Daemon stopped."
    )


# ============================================================
# ENTRY POINT
# ============================================================

if __name__ == "__main__":
    _acquire_pid_lock()

    try:
        run_daemon()

    finally:
        _release_pid_lock()

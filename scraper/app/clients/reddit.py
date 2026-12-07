"""
Aperture Reddit collector.

Responsibilities:
- Communicate with Reddit.
- Apply bounded concurrency.
- Retry transient failures.
- Preserve upstream failure types.
- Normalize Reddit posts/comments into canonical events.
- Normalize Reddit author profiles.
- Never fabricate unavailable values.

Canonical schema:
    schemaVersion = 1.0.0
"""

import asyncio
import html
import random
import re
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from urllib.parse import quote, urlparse

import httpx

from app.config import (
    REDDIT_CLIENT_ID,
    REDDIT_CLIENT_SECRET,
    REDDIT_SESSION,
    REDDIT_SUBREDDITS,
    REDDIT_USER_AGENT,
    logger,
)
from app.processing.bilingual import expand_bilingual_queries
from app.processing.text import (
    extract_hashtags,
    extract_mentions,
    extract_urls,
    filter_recent_events,
    fingerprint_text,
    get_scrape_max_age_days,
    recent_cutoff_dt,
)


# ============================================================================
# CONFIG
# ============================================================================

SCHEMA_VERSION = "1.0.0"
COLLECTOR_VERSION = "2.1.0"

_SEMAPHORE = asyncio.Semaphore(4)

_MAX_ATTEMPTS = 3
_INITIAL_BACKOFF = 2.0
_MAX_BACKOFF = 15.0

_DEFAULT_LIMIT = 25
_MAX_LIMIT = 100

_USER_AGENT = (
    "ApertureSocialAnalytics/2.1 "
    "(social-media research collector)"
)

REDDIT_BASE_URL = "https://www.reddit.com"
REDDIT_OAUTH_BASE_URL = "https://oauth.reddit.com"
ARCTIC_SHIFT_BASE_URL = "https://arctic-shift.photon-reddit.com"
PULLPUSH_BASE_URL = "https://api.pullpush.io/reddit/search/submission/"

_oauth_token: str | None = None
_oauth_expires_at: float = 0.0
_oauth_lock = asyncio.Lock()

_ARCTIC_SHIFT_LOCK = asyncio.Lock()
_ARCTIC_SHIFT_HTTP_SEM = asyncio.Semaphore(1)
_ARCTIC_SHIFT_MIN_INTERVAL = 0.85
_ARCTIC_SHIFT_CACHE_TTL = 300.0
_ARCTIC_SHIFT_FAIL_TTL = 90.0
_reddit_direct_blocked_until: float = 0.0
_arctic_shift_last_call_at: float = 0.0
_arctic_shift_cooldown_until: float = 0.0
_arctic_shift_cache: dict[str, tuple[float, dict]] = {}
_arctic_shift_fail_cache: dict[str, float] = {}
_arctic_shift_inflight: dict[str, asyncio.Future] = {}

_PULLPUSH_LOCK = asyncio.Lock()
_PULLPUSH_MIN_INTERVAL = 0.4
_PULLPUSH_CACHE_TTL = 180.0
_pullpush_last_call_at: float = 0.0
_pullpush_cooldown_until: float = 0.0
_pullpush_cooldown_logged_until: float = 0.0
_pullpush_cache: dict[str, tuple[float, dict]] = {}

_QUERY_STOPWORDS = frozenset({
    "the", "and", "for", "with", "from", "this", "that", "what", "when", "where",
    "who", "why", "how", "are", "was", "were", "has", "have", "had", "will",
    "can", "not", "but", "all", "new", "day", "top", "ltd", "pvt", "inc",
    "pro", "live", "today", "india", "indian", "news",
})


def _arctic_shift_normalize_query(keyword: str) -> str:
    """Clean hashtags, punctuation, and expand CamelCase tokens while preserving Unicode marks."""
    cleaned = keyword.lstrip("#").replace("_", " ").strip() or keyword.strip()
    if " " not in cleaned:
        spaced = re.sub(
            r"(?<=[a-z0-9])(?=[A-Z])|(?<=[a-z])(?=[0-9])|(?<=[A-Z])(?=[A-Z][a-z])",
            " ",
            cleaned,
        ).strip()
        if spaced:
            cleaned = spaced
    cleaned = re.sub(r"[.,:;!?\"'()\[\]{}<>/\\|@#$%^&*+=~`]+", " ", cleaned).strip()
    return re.sub(r"\s+", " ", cleaned) or keyword.strip()


def _select_arctic_shift_subreddits(clean_kw: str) -> list[str]:
    """Select up to 10 high-signal Indian subreddits tailored to the trend topic."""
    lower = clean_kw.lower()
    ordered: list[str]
    if any(k in lower for k in ("cricket", "ipl", "wicket", "bcci", "kohli", "rohit", "dhoni", "rinku", "harshit", "match", "hockey", "sport")):
        ordered = ["Cricket", "india", "Indiasocial", "IndiaSpeaks", "AskIndia", "indianews", "delhi", "mumbai", "unitedstatesofindia", "indiadiscussion"]
    elif any(k in lower for k in ("scout", "bgmi", "pubg", "valorant", "game", "gaming", "esports", "op")):
        ordered = ["IndianGaming", "Indiasocial", "india", "AskIndia", "delhi", "IndiaSpeaks", "bangalore", "unitedstatesofindia", "mumbai", "developersIndia"]
    elif any(k in lower for k in (
        "picture", "movie", "film", "song", "music", "spotify", "trailer", "bollywood", "cinema", "tollywood", "vrushakarma", "outnow",
        "actor", "actress", "composer", "panchayat", "season", "series", "episode", "prime", "netflix", "ott", "mirzapur",
    )) or re.search(r"\bs\d+\b", lower):
        ordered = ["bollywood", "BollyBlindsNGossip", "IndianCinema", "tollywood", "Indiasocial", "india", "AskIndia", "mumbai", "delhi", "IndiaSpeaks"]
    elif any(k in lower for k in ("ai", "tech", "code", "dev", "software", "startup", "llm", "python", "app", "pictory")):
        ordered = ["developersIndia", "india", "Indiasocial", "AskIndia", "bangalore", "IndiaSpeaks", "unitedstatesofindia", "indiadiscussion", "IndianGaming", "hyderabad"]
    elif any(k in lower for k in ("stock", "ipo", "market", "nifty", "sensex", "finance", "rupee", "buffett", "berkshire", "trading", "focus", "repo", "rbi", "rate", "bank", "economy", "tax", "budget")):
        ordered = ["IndianStockMarket", "IndiaInvestments", "india", "Indiasocial", "AskIndia", "mumbai", "IndiaSpeaks", "indianews", "unitedstatesofindia", "indiadiscussion"]
    elif any(k in lower for k in ("car", "bike", "ev", "express", "vande", "train", "metro", "traffic", "highway")):
        ordered = ["CarsIndia", "india", "Indiasocial", "IndiaSpeaks", "unitedstatesofindia", "AskIndia", "delhi", "mumbai", "bangalore", "indianews"]
    else:
        ordered = [
            "india", "Indiasocial", "IndiaSpeaks", "unitedstatesofindia",
            "indianews", "AskIndia", "indiadiscussion", "delhi", "mumbai", "bangalore",
        ]

    configured = {s.lower(): s for s in REDDIT_SUBREDDITS}
    resolved: list[str] = []
    seen: set[str] = set()
    for name in ordered:
        sub = configured.get(name.lower(), name)
        if sub.lower() not in seen:
            seen.add(sub.lower())
            resolved.append(sub)
    return resolved[:10]


async def _arctic_shift_get(
    client: httpx.AsyncClient,
    url: str,
    *,
    retry_422: bool = True,
) -> dict:
    """
    Rate-limited, TTL-cached, single-flight deduplicated HTTP GET helper for Arctic Shift.
    """
    global _arctic_shift_last_call_at, _arctic_shift_cooldown_until

    now = time.monotonic()
    cached = _arctic_shift_cache.get(url)
    if cached is not None:
        expires_at, payload = cached
        if expires_at > now:
            return payload
        _arctic_shift_cache.pop(url, None)

    fail_until = _arctic_shift_fail_cache.get(url, 0.0)
    if fail_until > now:
        raise RedditUpstreamError("Arctic Shift negative-cache cooldown active")

    # Single-flight deduplication so concurrent trends don't hammer identical subreddit URLs
    loop = asyncio.get_running_loop()
    owner = False
    async with _ARCTIC_SHIFT_LOCK:
        cached = _arctic_shift_cache.get(url)
        if cached is not None and cached[0] > time.monotonic():
            return cached[1]
        existing_fut = _arctic_shift_inflight.get(url)
        if existing_fut is None or existing_fut.done():
            existing_fut = loop.create_future()
            existing_fut.add_done_callback(
                lambda fut: fut.exception() if not fut.cancelled() else None
            )
            _arctic_shift_inflight[url] = existing_fut
            owner = True

    if not owner:
        return await asyncio.shield(existing_fut)

    try:
        last_exc: Exception | None = None
        attempts = 2 if retry_422 else 1
        for attempt in range(attempts):
            async with _ARCTIC_SHIFT_HTTP_SEM:
                now = time.monotonic()
                if _arctic_shift_cooldown_until > now:
                    remaining = _arctic_shift_cooldown_until - now
                    if remaining > 5.0:
                        raise RedditRateLimitError(
                            f"Arctic Shift rate limit cooldown ({remaining:.1f}s remaining)"
                        )
                    await asyncio.sleep(remaining)
                    now = time.monotonic()
                wait_gap = (_arctic_shift_last_call_at + _ARCTIC_SHIFT_MIN_INTERVAL) - now
                if wait_gap > 0:
                    await asyncio.sleep(wait_gap)

                try:
                    resp = await client.get(url, timeout=10.0)
                except (httpx.TimeoutException, httpx.NetworkError) as exc:
                    _arctic_shift_last_call_at = time.monotonic()
                    last_exc = RedditUpstreamError(f"Arctic Shift network error: {exc}")
                    if attempt == 0 and retry_422:
                        await asyncio.sleep(0.75)
                        continue
                    _arctic_shift_fail_cache[url] = time.monotonic() + _ARCTIC_SHIFT_FAIL_TTL
                    raise last_exc
                finally:
                    _arctic_shift_last_call_at = time.monotonic()

            if resp.status_code == 200:
                payload = resp.json() or {}
                if len(_arctic_shift_cache) >= 250:
                    expired_keys = [
                        k for k, (exp, _) in _arctic_shift_cache.items() if exp <= time.monotonic()
                    ]
                    for k in expired_keys:
                        _arctic_shift_cache.pop(k, None)
                    if len(_arctic_shift_cache) >= 250:
                        _arctic_shift_cache.clear()
                _arctic_shift_cache[url] = (
                    time.monotonic() + _ARCTIC_SHIFT_CACHE_TTL,
                    payload,
                )
                if not existing_fut.done():
                    existing_fut.set_result(payload)
                return payload

            if resp.status_code == 429:
                reset_hdr = resp.headers.get("x-ratelimit-reset")
                retry_hdr = resp.headers.get("retry-after")
                cooldown = 15.0
                for raw_hdr in (retry_hdr, reset_hdr):
                    if raw_hdr:
                        try:
                            cooldown = max(1.0, float(raw_hdr))
                            break
                        except ValueError:
                            pass
                _arctic_shift_cooldown_until = time.monotonic() + min(cooldown, 20.0)
                raise RedditRateLimitError(
                    f"Arctic Shift rate limited (reset in {cooldown:.0f}s)"
                )

            if resp.status_code == 422 and retry_422 and attempt == 0:
                await asyncio.sleep(1.4)
                continue

            _arctic_shift_fail_cache[url] = time.monotonic() + _ARCTIC_SHIFT_FAIL_TTL
            raise RedditUpstreamError(
                f"Arctic Shift returned HTTP {resp.status_code}: {resp.text[:160]}"
            )

        if last_exc is not None:
            raise last_exc
        raise RedditUpstreamError("Arctic Shift request failed")
    except Exception as exc:
        if not existing_fut.done():
            existing_fut.set_exception(exc)
        raise
    finally:
        if owner:
            _arctic_shift_inflight.pop(url, None)


async def _get_oauth_token() -> str | None:
    """
    Fetch and cache an app-only Reddit OAuth token when credentials are set.
    """
    global _oauth_token, _oauth_expires_at

    if not (REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET):
        return None

    now = time.monotonic()
    if _oauth_token and now < _oauth_expires_at - 60:
        return _oauth_token

    async with _oauth_lock:
        now = time.monotonic()
        if _oauth_token and now < _oauth_expires_at - 60:
            return _oauth_token

        ua = REDDIT_USER_AGENT or _USER_AGENT
        try:
            async with httpx.AsyncClient(timeout=10.0) as auth_client:
                resp = await auth_client.post(
                    "https://www.reddit.com/api/v1/access_token",
                    auth=(REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET),
                    data={"grant_type": "client_credentials"},
                    headers={"User-Agent": ua},
                )
                if resp.status_code == 200:
                    payload = resp.json()
                    token = payload.get("access_token")
                    expires_in = float(payload.get("expires_in") or 3600)
                    if token:
                        _oauth_token = token
                        _oauth_expires_at = time.monotonic() + expires_in
                        return _oauth_token
        except Exception as exc:
            logger.warning("reddit_oauth_token_failed", extra={"error": str(exc)})

    return None


def _active_reddit_base_url(token: str | None) -> str:
    return REDDIT_OAUTH_BASE_URL if token else REDDIT_BASE_URL


# ============================================================================
# TIME
# ============================================================================

def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat()
        .replace("+00:00", "Z")
    )


def reddit_timestamp(value):
    """
    Convert a Reddit Unix timestamp into UTC ISO-8601.

    Returns None when the source value is unavailable or invalid.
    """

    if value is None:
        return None

    try:
        return (
            datetime.fromtimestamp(
                float(value),
                tz=timezone.utc,
            )
            .isoformat()
            .replace("+00:00", "Z")
        )

    except (
        TypeError,
        ValueError,
        OverflowError,
        OSError,
    ):
        return None


# ============================================================================
# REDDIT TEXT CLEANING
# ============================================================================

def clean_reddit_text(value):
    """
    Decode Reddit HTML entities and remove zero-width placeholders.

    This is Reddit-specific source cleanup.

    None means unavailable/not present.
    Empty strings are not fabricated.
    """

    if value is None:
        return None

    if not isinstance(
        value,
        str,
    ):
        return None

    text = value

    # Reddit content can occasionally contain repeatedly encoded
    # HTML entities, so decode a small bounded number of times.
    for _ in range(3):

        decoded = html.unescape(
            text
        )

        if decoded == text:
            break

        text = decoded

    # Remove zero-width spaces that can appear as placeholders.
    text = text.replace(
        "\u200b",
        "",
    )

    if not text:
        return None

    return text


# ============================================================================
# REDDIT IDS
# ============================================================================

def reddit_author_id(value):
    """
    Normalize a Reddit author fullname to t2_* form.
    """

    if value is None:
        return None

    value = str(
        value
    ).strip()

    if not value:
        return None

    if value.startswith(
        "t2_"
    ):
        return value

    return f"t2_{value}"


def reddit_post_id(value):
    """
    Normalize a Reddit post ID to t3_* form.
    """

    if value is None:
        return None

    value = str(
        value
    ).strip()

    if not value:
        return None

    if value.startswith(
        "t3_"
    ):
        return value

    return f"t3_{value}"


def reddit_comment_id(value):
    """
    Normalize a Reddit comment ID to t1_* form.
    """

    if value is None:
        return None

    value = str(
        value
    ).strip()

    if not value:
        return None

    if value.startswith(
        "t1_"
    ):
        return value

    return f"t1_{value}"


# ============================================================================
# HTTP
# ============================================================================

def _make_headers(oauth_token: str | None = None):
    headers = {
        "User-Agent": REDDIT_USER_AGENT or _USER_AGENT,
        "Accept": "application/json",
    }
    if oauth_token:
        headers["Authorization"] = f"Bearer {oauth_token}"
    return headers


def _make_cookies():
    if not REDDIT_SESSION:
        return {}

    return {
        "reddit_session": REDDIT_SESSION,
    }


@asynccontextmanager
async def get_reddit_client():
    """
    Create a bounded async HTTP client for Reddit (OAuth when configured).
    """

    oauth_token = await _get_oauth_token()

    timeout = httpx.Timeout(
        connect=10.0,
        read=20.0,
        write=10.0,
        pool=10.0,
    )

    limits = httpx.Limits(
        max_connections=12,
        max_keepalive_connections=6,
    )

    async with httpx.AsyncClient(
        headers=_make_headers(oauth_token),
        cookies={} if oauth_token else _make_cookies(),
        timeout=timeout,
        limits=limits,
        follow_redirects=True,
    ) as client:
        client._aperture_reddit_base_url = _active_reddit_base_url(oauth_token)  # type: ignore[attr-defined]
        yield client


# ============================================================================
# LIMIT
# ============================================================================

def _safe_limit(
    value,
    default=_DEFAULT_LIMIT,
):
    """
    Clamp requested collection size to a safe range.
    """

    if value is None:
        return default

    try:
        value = int(value)

    except (
        TypeError,
        ValueError,
    ):
        return default

    return max(
        1,
        min(
            value,
            _MAX_LIMIT,
        ),
    )


# ============================================================================
# ERRORS
# ============================================================================

class RedditRateLimitError(Exception):

    def __init__(
        self,
        retry_after=None,
        message="Reddit rate limit exceeded",
    ):
        super().__init__(
            message
        )

        self.retry_after = retry_after


class RedditAuthError(Exception):
    pass


class RedditPermissionError(Exception):
    pass


class RedditNotFoundError(Exception):
    pass


class RedditUpstreamError(Exception):
    pass


# ============================================================================
# RETRY
# ============================================================================

def _retry_after_seconds(
    response: httpx.Response,
):
    """
    Read Reddit Retry-After header when available.
    """

    value = response.headers.get(
        "Retry-After"
    )

    if value is None:
        return None

    try:
        return max(
            0,
            int(value),
        )

    except (
        TypeError,
        ValueError,
    ):
        return None


def _classify_response(
    response: httpx.Response,
):
    """
    Convert Reddit HTTP responses into typed collector errors.
    """

    status = response.status_code

    if 200 <= status < 300:
        return

    if status == 401:
        raise RedditAuthError(
            "Reddit authentication/session expired"
        )

    if status == 403:
        raise RedditPermissionError(
            "Reddit denied access"
        )

    if status == 404:
        raise RedditNotFoundError(
            "Reddit resource was not found"
        )

    if status == 429:
        raise RedditRateLimitError(
            retry_after=_retry_after_seconds(
                response
            )
        )

    if 500 <= status <= 599:
        raise RedditUpstreamError(
            f"Reddit upstream returned HTTP {status}"
        )

    raise httpx.HTTPStatusError(
        f"Reddit returned HTTP {status}",
        request=response.request,
        response=response,
    )


async def _sleep_before_retry(
    attempt,
    retry_after=None,
):
    """
    Exponential backoff with small jitter.
    """

    if retry_after is not None:

        delay = min(
            float(retry_after),
            _MAX_BACKOFF,
        )

    else:

        delay = min(
            _INITIAL_BACKOFF
            * (
                2 ** (
                    attempt - 1
                )
            ),
            _MAX_BACKOFF,
        )

        delay += random.uniform(
            0.0,
            0.5,
        )

    await asyncio.sleep(
        delay
    )


async def _get(
    client: httpx.AsyncClient,
    url: str,
):
    """
    Perform a Reddit GET request with bounded concurrency and retry handling.
    """

    for attempt in range(
        1,
        _MAX_ATTEMPTS + 1,
    ):

        try:

            async with _SEMAPHORE:

                response = await client.get(
                    url
                )

            try:

                _classify_response(
                    response
                )

            except RedditRateLimitError as exc:

                if attempt >= _MAX_ATTEMPTS:
                    raise

                logger.warning(
                    "reddit_rate_limited",
                    extra={
                        "attempt": attempt,
                        "retryAfter": exc.retry_after,
                    },
                )

                await _sleep_before_retry(
                    attempt,
                    exc.retry_after,
                )

                continue

            except RedditUpstreamError as exc:

                if attempt >= _MAX_ATTEMPTS:
                    raise

                logger.warning(
                    "reddit_upstream_retry",
                    extra={
                        "attempt": attempt,
                        "status": response.status_code,
                        "error": str(exc),
                    },
                )

                await _sleep_before_retry(
                    attempt
                )

                continue

            return response

        except (
            httpx.ConnectError,
            httpx.ConnectTimeout,
            httpx.ReadTimeout,
            httpx.WriteTimeout,
            httpx.PoolTimeout,
            httpx.NetworkError,
            httpx.ProtocolError,
        ) as exc:

            if attempt >= _MAX_ATTEMPTS:

                logger.error(
                    "reddit_network_error",
                    extra={
                        "attempt": attempt,
                        "errorType": type(
                            exc
                        ).__name__,
                    },
                )

                raise RedditUpstreamError(
                    f"Reddit network request failed: {exc}"
                ) from exc

            logger.warning(
                "reddit_network_retry",
                extra={
                    "attempt": attempt,
                    "errorType": type(
                        exc
                    ).__name__,
                },
            )

            await _sleep_before_retry(
                attempt
            )

    raise RedditUpstreamError(
        "Reddit request failed after retries"
    )


def _parse_json(
    response: httpx.Response,
):
    """
    Parse and minimally validate Reddit JSON.
    """

    try:

        data = response.json()

    except ValueError as exc:

        raise RedditUpstreamError(
            "Reddit returned invalid JSON"
        ) from exc

    if not isinstance(
        data,
        (
            dict,
            list,
        ),
    ):
        raise RedditUpstreamError(
            "Reddit returned an unexpected JSON structure"
        )

    return data


# ============================================================================
# SUBREDDIT
# ============================================================================

async def fetch_subreddit(
    client: httpx.AsyncClient,
    sub: str,
    limit: int = _DEFAULT_LIMIT,
):
    """
    Fetch hot posts from a subreddit.

    This function returns the upstream Reddit response.
    Main.py is responsible for canonical wrapping if this endpoint is exposed.
    """

    if not isinstance(
        sub,
        str,
    ) or not sub.strip():

        raise ValueError(
            "subreddit must be a non-empty string"
        )

    subreddit = sub.strip()

    if subreddit.startswith(
        "r/"
    ):
        subreddit = subreddit[2:]

    if not subreddit:
        raise ValueError(
            "subreddit must be a non-empty string"
        )

    limit = _safe_limit(
        limit
    )

    configured_subs = {s.lower(): s for s in REDDIT_SUBREDDITS}
    canonical_sub = configured_subs.get(subreddit.lower(), subreddit)
    encoded_subreddit = quote(
        canonical_sub,
        safe="",
    )

    base_url = getattr(
        client,
        "_aperture_reddit_base_url",
        REDDIT_BASE_URL,
    )

    url = (
        f"{base_url}/r/"
        f"{encoded_subreddit}/hot.json"
        f"?limit={limit}"
        "&raw_json=1"
    )

    global _reddit_direct_blocked_until

    async def _arctic_subreddit_fallback():
        as_url = (
            f"{ARCTIC_SHIFT_BASE_URL}/api/posts/search"
            f"?subreddit={encoded_subreddit}&limit=100&sort=desc"
        )
        payload = await _arctic_shift_get(client, as_url)
        items = payload.get("data") or []
        return {
            "data": {
                "children": [
                    {"kind": "t3", "data": item}
                    for item in items[:limit]
                    if isinstance(item, dict)
                ],
                "after": None,
            }
        }

    if base_url == REDDIT_BASE_URL and _reddit_direct_blocked_until > time.monotonic():
        return await _arctic_subreddit_fallback()

    try:
        response = await _get(
            client,
            url
        )
        return _parse_json(
            response
        )
    except (RedditPermissionError, RedditRateLimitError, RedditUpstreamError) as exc:
        if isinstance(exc, RedditPermissionError) and base_url == REDDIT_BASE_URL:
            _reddit_direct_blocked_until = time.monotonic() + 300.0
        logger.warning(
            "reddit_subreddit_fallback_arctic_shift",
            extra={"subreddit": canonical_sub},
        )
        return await _arctic_subreddit_fallback()


# ============================================================================
# REDDIT URL
# ============================================================================

async def fetch_reddit_url(
    client: httpx.AsyncClient,
    url: str,
):
    """
    Fetch a Reddit URL.

    Kept as a low-level client helper.
    """

    if not isinstance(
        url,
        str,
    ) or not url.strip():

        raise ValueError(
            "url must be a non-empty string"
        )

    response = await _get(
        client,
        url.strip()
    )

    return _parse_json(
        response
    )


# ============================================================================
# AUTHOR HELPERS
# ============================================================================

def _reddit_author(
    data: dict,
):
    """
    Extract the author information available directly on a post/comment.

    Do not infer profile information here.
    """

    if not isinstance(
        data,
        dict,
    ):
        return {
            "authorId": None,
            "authorHandle": None,
            "authorName": None,
            "authorBio": None,
            "authorLocation": None,
        }

    author_name = data.get(
        "author"
    )

    if not isinstance(
        author_name,
        str,
    ) or not author_name.strip():

        author_name = None

    return {
        "authorId": reddit_author_id(
            data.get(
                "author_fullname"
            )
        ),

        "authorHandle": author_name,

        "authorName": author_name,

        "authorBio": None,

        "authorLocation": None,
    }


def _reddit_urls(
    data,
    text,
):
    """
    Extract text URLs and the Reddit post destination URL.

    Text extraction itself is delegated to app.processing.text.
    """

    urls = extract_urls(
        text
    )

    if not isinstance(
        data,
        dict,
    ):
        return urls

    post_url = data.get(
        "url_overridden_by_dest"
    )

    if not post_url:
        post_url = data.get(
            "url"
        )

    if not isinstance(
        post_url,
        str,
    ):
        return urls

    post_url = html.unescape(
        post_url
    ).strip()

    if not post_url.startswith(
        (
            "http://",
            "https://",
        )
    ):
        return urls

    existing = {
        item.get(
            "raw"
        )
        for item in urls
        if isinstance(
            item,
            dict,
        )
    }

    if post_url in existing:
        return urls

    try:

        domain = (
            urlparse(
                post_url
            )
            .netloc
            .lower()
            or None
        )

    except Exception:

        domain = None

    urls.append(
        {
            "raw": post_url,
            "resolved": None,
            "domain": domain,
            "resolutionStatus": "unresolved",
        }
    )

    return urls


# ============================================================================
# ATTACHMENTS
# ============================================================================

def _attachment(
    attachment_type,
    url,
    **extra,
):
    """
    Construct one canonical attachment object.
    """

    if not url:
        return None

    item = {
        "type": attachment_type,
        "url": html.unescape(
            str(url)
        ),
    }

    for key, value in extra.items():

        if value is not None:
            item[key] = value

    return item


def _extract_reddit_attachments(
    data,
):
    """
    Extract media available in Reddit listing data.

    Supports:
    - direct images
    - Reddit-hosted video
    - galleries
    - preview images
    """

    if not isinstance(
        data,
        dict,
    ):
        return []

    result = []
    seen = set()

    def add(item):

        if not item:
            return

        key = (
            item.get("type"),
            item.get("url"),
        )

        if key in seen:
            return

        seen.add(
            key
        )

        result.append(
            item
        )

    # ------------------------------------------------------------------------
    # Direct image
    # ------------------------------------------------------------------------

    post_url = data.get(
        "url_overridden_by_dest"
    )

    if not post_url:
        post_url = data.get(
            "url"
        )

    post_hint = data.get(
        "post_hint"
    )

    if isinstance(
        post_url,
        str,
    ):

        post_url = html.unescape(
            post_url
        )

        lower_url = (
            post_url
            .lower()
            .split("?")[0]
        )

        is_image = (
            post_hint == "image"
            or lower_url.endswith(
                (
                    ".jpg",
                    ".jpeg",
                    ".png",
                    ".gif",
                    ".webp",
                )
            )
            or "i.redd.it" in lower_url
        )

        if is_image:

            add(
                _attachment(
                    "image",
                    post_url,
                )
            )

    # ------------------------------------------------------------------------
    # Reddit video
    # ------------------------------------------------------------------------

    if data.get(
        "is_video"
    ) is True:

        media = data.get(
            "media"
        )

        if isinstance(
            media,
            dict,
        ):

            reddit_video = media.get(
                "reddit_video"
            )

            if isinstance(
                reddit_video,
                dict,
            ):

                add(
                    _attachment(
                        "video",
                        reddit_video.get(
                            "fallback_url"
                        ),
                        duration=reddit_video.get(
                            "duration"
                        ),
                        width=reddit_video.get(
                            "width"
                        ),
                        height=reddit_video.get(
                            "height"
                        ),
                    )
                )

    # ------------------------------------------------------------------------
    # Gallery
    # ------------------------------------------------------------------------

    gallery_data = data.get(
        "gallery_data"
    )

    media_metadata = data.get(
        "media_metadata"
    )

    if (
        isinstance(
            gallery_data,
            dict,
        )
        and isinstance(
            media_metadata,
            dict,
        )
    ):

        items = gallery_data.get(
            "items"
        )

        if isinstance(
            items,
            list,
        ):

            for item in items:

                if not isinstance(
                    item,
                    dict,
                ):
                    continue

                media_id = item.get(
                    "media_id"
                )

                if not media_id:
                    continue

                metadata = media_metadata.get(
                    media_id
                )

                if not isinstance(
                    metadata,
                    dict,
                ):
                    continue

                source = metadata.get(
                    "s"
                )

                if not isinstance(
                    source,
                    dict,
                ):
                    continue

                image_url = source.get(
                    "u"
                )

                if not image_url:
                    continue

                image_url = html.unescape(
                    image_url
                )

                add(
                    _attachment(
                        "image",
                        image_url,
                        mediaId=media_id,
                    )
                )

    # ------------------------------------------------------------------------
    # Preview image
    # ------------------------------------------------------------------------

    preview = data.get(
        "preview"
    )

    if isinstance(
        preview,
        dict,
    ):

        images = preview.get(
            "images"
        )

        if isinstance(
            images,
            list,
        ):

            for image in images:

                if not isinstance(
                    image,
                    dict,
                ):
                    continue

                source = image.get(
                    "source"
                )

                if not isinstance(
                    source,
                    dict,
                ):
                    continue

                image_url = source.get(
                    "url"
                )

                if not image_url:
                    continue

                image_url = html.unescape(
                    image_url
                )

                add(
                    _attachment(
                        "image",
                        image_url,
                    )
                )

    return result


# ============================================================================
# POST NORMALIZATION
# ============================================================================

def normalize_reddit_post(
    data: dict,
    keyword=None,
):
    """
    Normalize a Reddit post into the canonical event schema.
    """

    if not isinstance(
        data,
        dict,
    ):
        return None

    reddit_id = data.get(
        "id"
    )

    if not reddit_id:
        return None

    event_id = reddit_post_id(
        reddit_id
    )

    if not event_id:
        return None

    # ------------------------------------------------------------------------
    # Title
    # ------------------------------------------------------------------------

    title = clean_reddit_text(
        data.get(
            "title"
        )
    )

    if title:
        title = title.strip()

    # ------------------------------------------------------------------------
    # Body
    # ------------------------------------------------------------------------

    selftext = clean_reddit_text(
        data.get(
            "selftext"
        )
    )

    if selftext in (
        "[removed]",
        "[deleted]",
    ):
        selftext = None

    if selftext:
        selftext = selftext.strip()

    # No body is represented as null.
    text = selftext

    # ------------------------------------------------------------------------
    # Fingerprint / extraction source
    # ------------------------------------------------------------------------

    fingerprint_source = "\n\n".join(
        value
        for value in (
            title,
            text,
        )
        if value
    )

    # ------------------------------------------------------------------------
    # Author
    # ------------------------------------------------------------------------

    author = _reddit_author(
        data
    )

    # ------------------------------------------------------------------------
    # Time
    # ------------------------------------------------------------------------

    observed_at = utc_now()

    published_at = reddit_timestamp(
        data.get(
            "created_utc"
        )
    )

    # ------------------------------------------------------------------------
    # Edited
    # ------------------------------------------------------------------------

    edited_value = data.get(
        "edited"
    )

    edited_at = None

    if (
        edited_value is not None
        and edited_value is not False
    ):

        edited_at = reddit_timestamp(
            edited_value
        )

    # ------------------------------------------------------------------------
    # URLs / attachments
    # ------------------------------------------------------------------------

    urls = _reddit_urls(
        data,
        fingerprint_source,
    )

    attachments = _extract_reddit_attachments(
        data
    )

    # ------------------------------------------------------------------------
    # Event
    # ------------------------------------------------------------------------

    return {
        "eventId": event_id,

        "platform": "reddit",

        "platformPostId": event_id,

        "source": {
            "sourceLayer": "reddit_search",

            "retrievalQuery": keyword,

            "discoveredTrend": keyword,

            "observedAt": observed_at,

            "collectedAt": observed_at,

            "collectorVersion": COLLECTOR_VERSION,
        },

        "content": {
            "text": text,

            "title": title,

            "language": None,

            "detectedLang": None,

            "languageDetectionConfidence": None,

            "hashtags": extract_hashtags(
                fingerprint_source
            ),

            "mentions": extract_mentions(
                fingerprint_source
            ),

            "urls": urls,

            "attachments": attachments,

            "contentFingerprint": fingerprint_text(
                fingerprint_source
            ),
        },

        "author": author,

        "time": {
            "publishedAt": published_at,

            "observedAt": observed_at,

            "editedAt": edited_at,
        },

        "engagement": {
            "likes": None,

            "replies": (
                data.get(
                    "num_comments"
                )
                if isinstance(
                    data.get(
                        "num_comments"
                    ),
                    int,
                )
                else None
            ),

            "reposts": None,

            "quotes": None,

            "bookmarks": None,

            "views": None,

            "impressions": None,
        },

        "relationships": {
            "replyToId": None,

            "replyToAuthorId": None,

            "quoteOfId": None,

            "forwardOfId": None,

            "crosspostOfId": None,

            "conversationId": None,
        },

        "platformData": {
            "subreddit": data.get(
                "subreddit"
            ),

            "subredditId": data.get(
                "subreddit_id"
            ),

            "subredditNamePrefixed": data.get(
                "subreddit_name_prefixed"
            ),

            "score": data.get(
                "score"
            ),

            "upvoteRatio": data.get(
                "upvote_ratio"
            ),

            "domain": data.get(
                "domain"
            ),

            "isSelf": data.get(
                "is_self"
            ),

            "isVideo": data.get(
                "is_video"
            ),

            "over18": data.get(
                "over_18"
            ),

            "stickied": data.get(
                "stickied"
            ),

            "locked": data.get(
                "locked"
            ),

            "spoiler": data.get(
                "spoiler"
            ),

            "distinguished": data.get(
                "distinguished"
            ),

            "permalink": data.get(
                "permalink"
            ),

            "postHint": data.get(
                "post_hint"
            ),
        },

        "retrieval": {
            "matchType": "search",

            "matchedTerms": (
                [keyword]
                if keyword
                else []
            ),
        },
    }


# ============================================================================
# COMMENT NORMALIZATION
# ============================================================================

def normalize_reddit_comment(
    data: dict,
    *,
    keyword: str | None = None,
    post_title: str | None = None,
    source_layer: str = "reddit_comments",
    match_type: str = "comment",
):
    """
    Normalize a Reddit comment into the canonical event schema.
    """

    if not isinstance(
        data,
        dict,
    ):
        return None

    reddit_id = data.get(
        "id"
    )

    if not reddit_id:
        return None

    event_id = reddit_comment_id(
        reddit_id
    )

    if not event_id:
        return None

    # ------------------------------------------------------------------------
    # Body
    # ------------------------------------------------------------------------

    body = clean_reddit_text(
        data.get(
            "body"
        )
    )

    if body in (
        "[removed]",
        "[deleted]",
    ):
        body = None

    if body:
        body = body.strip()

    # ------------------------------------------------------------------------
    # Author
    # ------------------------------------------------------------------------

    author = _reddit_author(
        data
    )

    # ------------------------------------------------------------------------
    # Time
    # ------------------------------------------------------------------------

    observed_at = utc_now()

    published_at = reddit_timestamp(
        data.get(
            "created_utc"
        )
    )

    # ------------------------------------------------------------------------
    # Edited
    # ------------------------------------------------------------------------

    edited_value = data.get(
        "edited"
    )

    edited_at = None

    if (
        edited_value is not None
        and edited_value is not False
    ):

        edited_at = reddit_timestamp(
            edited_value
        )

    # ------------------------------------------------------------------------
    # Parent
    # ------------------------------------------------------------------------

    parent_id = data.get(
        "parent_id"
    )

    if not isinstance(
        parent_id,
        str,
    ):
        parent_id = None

    if parent_id:
        parent_id = parent_id.strip()

    if parent_id:

        if parent_id.startswith(
            "t1_"
        ):

            parent_id = reddit_comment_id(
                parent_id
            )

        elif parent_id.startswith(
            "t3_"
        ):

            parent_id = reddit_post_id(
                parent_id
            )

    link_id = data.get("link_id")
    if isinstance(link_id, str):
        link_id = link_id.strip() or None
    else:
        link_id = None

    permalink = data.get("permalink")
    if isinstance(permalink, str):
        permalink = permalink.strip() or None
    else:
        permalink = None
    if not permalink and link_id and event_id.startswith("t1_"):
        raw_post_id = link_id[3:] if link_id.startswith("t3_") else link_id
        if raw_post_id:
            permalink = f"/comments/{raw_post_id}/_/{event_id[3:]}/"

    # ------------------------------------------------------------------------
    # Event
    # ------------------------------------------------------------------------

    return {
        "eventId": event_id,

        "platform": "reddit",

        "platformPostId": event_id,

        "source": {
            "sourceLayer": source_layer,

            "retrievalQuery": keyword,

            "discoveredTrend": keyword,

            "observedAt": observed_at,

            "collectedAt": observed_at,

            "collectorVersion": COLLECTOR_VERSION,
        },

        "content": {
            "text": body,

            "title": post_title,

            "language": None,

            "detectedLang": None,

            "languageDetectionConfidence": None,

            "hashtags": extract_hashtags(
                body
            ),

            "mentions": extract_mentions(
                body
            ),

            "urls": extract_urls(
                body
            ),

            "attachments": [],

            "contentFingerprint": fingerprint_text(
                body
            ),
        },

        "author": author,

        "time": {
            "publishedAt": published_at,

            "observedAt": observed_at,

            "editedAt": edited_at,
        },

        "engagement": {
            "likes": None,

            "replies": None,

            "reposts": None,

            "quotes": None,

            "bookmarks": None,

            "views": None,

            "impressions": None,
        },

        "relationships": {
            "replyToId": parent_id,

            "replyToAuthorId": None,

            "quoteOfId": None,

            "forwardOfId": None,

            "crosspostOfId": None,

            "conversationId": link_id,
        },

        "platformData": {
            "subreddit": data.get(
                "subreddit"
            ),

            "subredditId": data.get(
                "subreddit_id"
            ),

            "score": data.get(
                "score"
            ),

            "permalink": permalink,

            "linkId": link_id,

            "depth": data.get(
                "depth"
            ),

            "stickied": data.get(
                "stickied"
            ),

            "edited": (
                True
                if edited_at is not None
                else (
                    False
                    if edited_value is False
                    else None
                )
            ),

            "distinguished": data.get(
                "distinguished"
            ),
        },

        "retrieval": {
            "matchType": match_type,

            "matchedTerms": [keyword] if keyword else [],
        },
    }


# ============================================================================
# SEARCH
# ============================================================================

def _extract_search_children(
    response: dict,
):
    """
    Extract Reddit search listing children.
    """

    if not isinstance(
        response,
        dict,
    ):
        return []

    data = response.get(
        "data"
    )

    if not isinstance(
        data,
        dict,
    ):
        return []

    children = data.get(
        "children"
    )

    if not isinstance(
        children,
        list,
    ):
        return []

    return children


def _extract_meaningful_tokens(query: str) -> list[str]:
    """Split a normalized query into distinctive tokens for loose/partial matching."""
    raw_tokens = [
        tok.strip()
        for tok in re.split(r"[\s_.,:;!?\"'/\\-]+", query.lower().strip())
        if tok.strip()
    ]
    meaningful = [
        tok
        for tok in raw_tokens
        if tok not in _QUERY_STOPWORDS and (len(tok) >= 3 or any(ord(ch) > 127 for ch in tok))
    ]
    if meaningful:
        return meaningful
    return [tok for tok in raw_tokens if len(tok) >= 2]


def _token_boundary_match(token: str, haystack: str) -> bool:
    """Boundary check against title/selftext that preserves Unicode combining marks."""
    if not token:
        return False
    if token.isascii():
        return bool(re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", haystack))
    return token in haystack


_GENERIC_SINGLE_TOKENS = frozenset({
    "singh", "kumar", "sharma", "verma", "patel", "khan", "yadav", "gupta",
    "rana", "shinde", "rao", "reddy", "nair", "kapoor", "mishra", "tiwari",
    "series", "express", "edition", "minister", "court", "state", "party",
    "government", "report", "video", "photo", "update", "world", "times",
})


def _post_matches_query(
    post: dict,
    query: str,
    *,
    allow_partial: bool = False,
) -> bool:
    """
    Match post title/selftext against query.
    - allow_partial=False: exact phrase, compact CamelCase, or all meaningful tokens.
    - allow_partial=True: allows strong partial/OR token hits for 3+ token trends;
      2-token person/entity names require both tokens so e.g. 'Rinku Singh' never matches 'Manmohan Singh'.
    """
    haystack = f"{post.get('title') or ''} {post.get('selftext') or ''}".lower()
    needle = query.lower().strip()
    if not needle:
        return False

    compact_needle = re.sub(r"[\s_]+", "", needle)
    if _token_boundary_match(needle, haystack):
        return True
    if compact_needle != needle and _token_boundary_match(compact_needle, haystack):
        return True

    tokens = _extract_meaningful_tokens(needle)
    if not tokens:
        return False

    matched_tokens = [tok for tok in tokens if _token_boundary_match(tok, haystack)]
    matched_count = len(matched_tokens)
    if not allow_partial or len(tokens) <= 2:
        return matched_count == len(tokens)

    # Relaxed matching for 3+ token queries (e.g. multi-word hashtags or regional headlines)
    if matched_count >= 2:
        return True
    return any(
        tok not in _GENERIC_SINGLE_TOKENS
        and (len(tok) >= 6 or any(ord(ch) > 127 for ch in tok) or any(ch.isdigit() for ch in tok))
        for tok in matched_tokens
    )


def _comment_matches_query(
    comment: dict,
    query: str,
    *,
    allow_partial: bool = True,
) -> bool:
    """Match non-bot human comment body against trend query."""
    author = str(comment.get("author") or "").strip().lower()
    if author in ("automoderator", "[deleted]"):
        return False
    body = comment.get("body")
    if not isinstance(body, str) or body.strip() in ("", "[removed]", "[deleted]"):
        return False
    return _post_matches_query({"title": "", "selftext": body}, query, allow_partial=allow_partial)


async def _pullpush_get(
    client: httpx.AsyncClient,
    url: str,
) -> dict:
    """Rate-limited, cached GET helper for PullPush global Reddit submission search."""
    global _pullpush_last_call_at, _pullpush_cooldown_until, _pullpush_cooldown_logged_until

    now = time.monotonic()
    cached = _pullpush_cache.get(url)
    if cached is not None:
        expires_at, payload = cached
        if expires_at > now:
            return payload
        _pullpush_cache.pop(url, None)

    async with _PULLPUSH_LOCK:
        now = time.monotonic()
        cached = _pullpush_cache.get(url)
        if cached is not None and cached[0] > now:
            return cached[1]

        if _pullpush_cooldown_until > now:
            raise RedditRateLimitError(
                f"PullPush cooldown active ({_pullpush_cooldown_until - now:.0f}s left)"
            )

        wait_gap = _PULLPUSH_MIN_INTERVAL - (now - _pullpush_last_call_at)
        if wait_gap > 0:
            await asyncio.sleep(wait_gap)

        _pullpush_last_call_at = time.monotonic()
        try:
            async with _SEMAPHORE:
                resp = await client.get(url, timeout=12.0)
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise RedditUpstreamError(f"PullPush network error: {exc}") from exc

        if resp.status_code == 200:
            payload = resp.json() or {}
            if len(_pullpush_cache) >= 200:
                expired_keys = [
                    k for k, (exp, _) in _pullpush_cache.items() if exp <= time.monotonic()
                ]
                for k in expired_keys:
                    _pullpush_cache.pop(k, None)
                if len(_pullpush_cache) >= 200:
                    _pullpush_cache.clear()
            _pullpush_cache[url] = (time.monotonic() + _PULLPUSH_CACHE_TTL, payload)
            return payload

        if resp.status_code == 429:
            body_lower = (resp.text or "").lower()
            is_agent_block = "does not provide free scraping" in body_lower
            cooldown = 1800.0 if is_agent_block else 60.0
            _pullpush_cooldown_until = time.monotonic() + cooldown
            _pullpush_cooldown_logged_until = time.monotonic() + cooldown
            if is_agent_block:
                logger.warning(
                    "pullpush_agent_block_cooldown",
                    extra={"cooldownSeconds": int(cooldown)},
                )
            raise RedditRateLimitError("PullPush rate limited (HTTP 429)")

        raise RedditUpstreamError(
            f"PullPush returned HTTP {resp.status_code}: {resp.text[:160]}"
        )


async def _fetch_pullpush_submissions(
    client: httpx.AsyncClient,
    clean_kw: str,
    limit: int,
    deadline: float,
    seen_ids: set[str],
) -> tuple[list[dict], int]:
    """Query PullPush globally for matching Reddit submissions (phrase then OR tokens)."""
    results: list[dict] = []
    pages = 0
    if _pullpush_cooldown_until > time.monotonic():
        return results, pages

    fetch_size = min(50, max(25, limit * 2))

    candidate_queries = [clean_kw]
    tokens = _extract_meaningful_tokens(clean_kw)
    if len(tokens) >= 2:
        ranked = sorted(tokens, key=lambda t: (any(ch.isdigit() for ch in t), len(t)), reverse=True)
        or_query = "|".join(ranked[:3])
        if or_query and or_query != clean_kw:
            candidate_queries.append(or_query)

    after_unix = (int(recent_cutoff_dt().timestamp()) // 3600) * 3600
    max_age_seconds = get_scrape_max_age_days() * 86400
    for q_idx, pp_query in enumerate(candidate_queries):
        if len(results) >= limit or time.monotonic() >= deadline:
            break
        if q_idx > 0 and len(results) >= max(5, limit // 2):
            break

        url = (
            f"{PULLPUSH_BASE_URL}"
            f"?q={quote(pp_query, safe='|')}"
            f"&after={after_unix}&size={fetch_size}&sort=desc"
        )
        try:
            payload = await _pullpush_get(client, url)
        except (RedditRateLimitError, RedditUpstreamError) as exc:
            if time.monotonic() >= _pullpush_cooldown_logged_until:
                logger.warning(
                    "pullpush_search_failed",
                    extra={"keyword": clean_kw, "query": pp_query, "error": str(exc)},
                )
            break

        pages += 1
        data = payload.get("data")
        if not isinstance(data, list):
            continue

        for item in data:
            if not isinstance(item, dict):
                continue
            created_utc = float(item.get("created_utc") or 0)
            if created_utc > 0 and (time.time() - created_utc) > max_age_seconds:
                continue
            if not _post_matches_query(item, clean_kw, allow_partial=True):
                continue
            pid = item.get("id")
            if not pid or pid in seen_ids:
                continue
            seen_ids.add(pid)
            item_copy = dict(item)
            item_copy["_aperture_fallback_layer"] = "pullpush_fallback"
            results.append(item_copy)
            if len(results) >= limit:
                break

    return results, pages


async def _fetch_arctic_shift_search(
    client: httpx.AsyncClient,
    keyword: str,
    limit: int,
):
    """
    High-yield fallback search across Indian subreddit post feeds, recent Indian subreddit
    comment feeds, PullPush global search (when unblocked), targeted subreddit queries,
    and comment threads of matched submissions when direct reddit.com is blocked (403/429).
    """
    bilingual = expand_bilingual_queries(keyword)
    clean_kw = _arctic_shift_normalize_query(keyword)
    latin_aliases = [
        _arctic_shift_normalize_query(a)
        for a in (bilingual.get("aliases") or [])
        if a and not any(ord(ch) > 127 for ch in a)
    ]
    match_queries: list[str] = []
    seen_q: set[str] = set()
    for cand in [clean_kw, *latin_aliases]:
        c = (cand or "").strip()
        if c and c.casefold() not in seen_q:
            seen_q.add(c.casefold())
            match_queries.append(c)

    primary_ascii = next((q for q in match_queries if q.isascii()), clean_kw)
    encoded_kw = quote(primary_ascii, safe="")
    subreddits = _select_arctic_shift_subreddits(" ".join(match_queries))

    def _matches_post(item: dict) -> bool:
        return any(_post_matches_query(item, q, allow_partial=True) for q in match_queries)

    def _matches_comment(item: dict) -> bool:
        return any(_comment_matches_query(item, q, allow_partial=True) for q in match_queries)

    seen_ids: set[str] = set()
    raw_posts: list[dict] = []
    raw_comments: list[dict] = []
    post_titles_by_link_id: dict[str, str] = {}
    pages_fetched = 0
    last_rate_limit_exc: RedditRateLimitError | None = None
    deadline = time.monotonic() + 26.0

    after_unix = (int(recent_cutoff_dt().timestamp()) // 3600) * 3600

    # Stage 1: Recent-100 posts across up to 10 relevant Indian subreddits (single-flight cached 300s)
    async def _run_stage1_feeds() -> tuple[list[dict], int, RedditRateLimitError | None]:
        feed_sem = asyncio.Semaphore(2)
        feed_rl: RedditRateLimitError | None = None

        async def _fetch_one_sub(sub: str) -> tuple[list[dict], int]:
            nonlocal feed_rl
            if time.monotonic() >= deadline or feed_rl is not None:
                return [], 0
            feed_url = (
                f"{ARCTIC_SHIFT_BASE_URL}/api/posts/search"
                f"?subreddit={quote(sub, safe='')}&limit=100&sort=desc&after={after_unix}"
            )
            async with feed_sem:
                if time.monotonic() >= deadline or feed_rl is not None:
                    return [], 0
                try:
                    payload = await _arctic_shift_get(client, feed_url, retry_422=True)
                except RedditRateLimitError as exc:
                    feed_rl = exc
                    return [], 0
                except RedditUpstreamError as exc:
                    if "negative-cache" not in str(exc):
                        logger.warning(
                            "arctic_shift_subreddit_feed_failed",
                            extra={"subreddit": sub, "error": str(exc)},
                        )
                    return [], 0
            matched: list[dict] = []
            data = payload.get("data")
            if isinstance(data, list):
                for item in data:
                    if not isinstance(item, dict):
                        continue
                    pid = item.get("id")
                    ptitle = clean_reddit_text(item.get("title"))
                    if pid and ptitle:
                        post_titles_by_link_id[f"t3_{pid}"] = ptitle
                    if _matches_post(item):
                        matched.append(item)
            return matched, 1

        batches = await asyncio.gather(*[_fetch_one_sub(sub) for sub in subreddits])
        items: list[dict] = []
        p_count = 0
        for sub_items, p in batches:
            items.extend(sub_items)
            p_count += p
        return items, p_count, feed_rl

    # Stage 2A: Recent-100 comments across top 4 high-traffic Indian subreddits (single-flight cached 300s)
    async def _run_stage2_comment_feeds() -> tuple[list[dict], int]:
        comment_subs = subreddits[:4]
        comment_sem = asyncio.Semaphore(2)

        async def _fetch_sub_comments(sub: str) -> tuple[list[dict], int]:
            if time.monotonic() >= deadline:
                return [], 0
            curl = (
                f"{ARCTIC_SHIFT_BASE_URL}/api/comments/search"
                f"?subreddit={quote(sub, safe='')}&limit=100&sort=desc&after={after_unix}"
            )
            async with comment_sem:
                if time.monotonic() >= deadline:
                    return [], 0
                try:
                    payload = await _arctic_shift_get(client, curl, retry_422=False)
                except (RedditRateLimitError, RedditUpstreamError):
                    return [], 0
            matched: list[dict] = []
            data = payload.get("data")
            if isinstance(data, list):
                for item in data:
                    if isinstance(item, dict) and _matches_comment(item):
                        item_copy = dict(item)
                        item_copy["_aperture_fallback_layer"] = "arctic_shift_comment_feed"
                        matched.append(item_copy)
            return matched, 1

        batches = await asyncio.gather(*[_fetch_sub_comments(sub) for sub in comment_subs])
        c_items: list[dict] = []
        c_pages = 0
        for sub_items, p in batches:
            c_items.extend(sub_items)
            c_pages += p
        return c_items, c_pages

    pp_seen_ids: set[str] = set()
    stage1_res, stage2_comments_res, pullpush_res = await asyncio.gather(
        _run_stage1_feeds(),
        _run_stage2_comment_feeds(),
        _fetch_pullpush_submissions(
            client=client,
            clean_kw=primary_ascii,
            limit=limit,
            deadline=deadline,
            seen_ids=pp_seen_ids,
        ),
    )

    s1_items, s1_pages, last_rate_limit_exc = stage1_res
    s2_comments, s2_pages = stage2_comments_res
    pp_posts, pp_pages = pullpush_res
    pages_fetched += s1_pages + s2_pages + pp_pages

    for item in [*s1_items, *pp_posts]:
        pid = item.get("id")
        if not pid or pid in seen_ids:
            continue
        seen_ids.add(pid)
        ptitle = clean_reddit_text(item.get("title"))
        if ptitle:
            post_titles_by_link_id[f"t3_{pid}"] = ptitle
        raw_posts.append(item)

    seen_comment_ids: set[str] = set()
    for c_item in s2_comments:
        cid = c_item.get("id")
        if not cid or cid in seen_comment_ids:
            continue
        seen_comment_ids.add(cid)
        raw_comments.append(c_item)

    # Stage 3: Targeted Arctic Shift full-text query (ASCII queries on top 4 subs when sparse)
    total_so_far = len(raw_posts) + len(raw_comments)
    has_ascii_tokens = any(tok.isascii() and len(tok) >= 3 for tok in _extract_meaningful_tokens(primary_ascii))
    if (
        has_ascii_tokens
        and len(raw_posts) < min(4, limit)
        and last_rate_limit_exc is None
        and time.monotonic() < deadline
    ):
        per_sub = max(5, min(15, limit))

        async def _search_one_sub(sub: str) -> tuple[list[dict], int]:
            if time.monotonic() >= deadline:
                return [], 0
            # Omit sort=desc when query= is passed; Arctic Shift returns 422 Timeout otherwise.
            url = (
                f"{ARCTIC_SHIFT_BASE_URL}/api/posts/search"
                f"?subreddit={quote(sub, safe='')}&query={encoded_kw}&after={after_unix}&limit={per_sub}"
            )
            try:
                payload = await _arctic_shift_get(client, url, retry_422=False)
            except RedditRateLimitError:
                return [], 0
            except RedditUpstreamError:
                return [], 0
            matched: list[dict] = []
            data = payload.get("data")
            if isinstance(data, list):
                for item in data:
                    if isinstance(item, dict) and _matches_post(item):
                        matched.append(item)
            return matched, 1

        for sub in subreddits[:4]:
            if time.monotonic() >= deadline or len(raw_posts) >= limit:
                break
            sub_items, p = await _search_one_sub(sub)
            pages_fetched += p
            for item in sub_items:
                pid = item.get("id")
                if not pid or pid in seen_ids:
                    continue
                seen_ids.add(pid)
                ptitle = clean_reddit_text(item.get("title"))
                if ptitle:
                    post_titles_by_link_id[f"t3_{pid}"] = ptitle
                raw_posts.append(item)

    # Stage 4: Pull comments from matched Reddit threads via link_id (mirrors YouTube comment yield)
    if (
        raw_posts
        and (len(raw_posts) + len(raw_comments)) < limit
        and last_rate_limit_exc is None
        and time.monotonic() < deadline
    ):
        remaining_budget = max(0, limit - len(raw_posts) - len(raw_comments))
        candidate_posts = sorted(
            [p for p in raw_posts if int(p.get("num_comments") or 0) > 0 and p.get("id")],
            key=lambda p: (int(p.get("score") or 0) + int(p.get("num_comments") or 0) * 2),
            reverse=True,
        )[:3]
        per_thread_limit = max(8, min(20, remaining_budget + 4))

        for post_item in candidate_posts:
            if len(raw_posts) + len(raw_comments) >= limit or time.monotonic() >= deadline:
                break
            pid = str(post_item["id"])
            link_id = pid if pid.startswith("t3_") else f"t3_{pid}"
            ptitle = clean_reddit_text(post_item.get("title"))
            if ptitle:
                post_titles_by_link_id[link_id] = ptitle
            t_url = (
                f"{ARCTIC_SHIFT_BASE_URL}/api/comments/search"
                f"?link_id={quote(link_id, safe='')}&limit={per_thread_limit}"
            )
            try:
                t_payload = await _arctic_shift_get(client, t_url, retry_422=False)
            except (RedditRateLimitError, RedditUpstreamError):
                continue
            pages_fetched += 1
            t_items = t_payload.get("data")
            if not isinstance(t_items, list):
                continue
            # Prefer highest-signal comments on the matched thread
            ranked_comments = sorted(
                [c for c in t_items if isinstance(c, dict) and c.get("id")],
                key=lambda c: float(c.get("score") or 0),
                reverse=True,
            )
            added_from_thread = 0
            for c_item in ranked_comments:
                cid = c_item.get("id")
                c_author = str(c_item.get("author") or "").strip().lower()
                if not cid or cid in seen_comment_ids or c_author in ("automoderator", "[deleted]"):
                    continue
                c_copy = dict(c_item)
                c_copy["_aperture_fallback_layer"] = "arctic_shift_thread_comments"
                if ptitle:
                    c_copy["_aperture_post_title"] = ptitle
                seen_comment_ids.add(cid)
                raw_comments.append(c_copy)
                added_from_thread += 1
                if added_from_thread >= per_thread_limit or (len(raw_posts) + len(raw_comments)) >= limit:
                    break

    if not raw_posts and not raw_comments and last_rate_limit_exc is not None:
        raise last_rate_limit_exc

    raw_posts.sort(
        key=lambda p: float(p.get("created_utc") or 0),
        reverse=True,
    )
    raw_comments.sort(
        key=lambda c: float(c.get("created_utc") or 0),
        reverse=True,
    )

    events = []
    seen_event_ids: set[str] = set()
    extra_terms = [a for a in (bilingual.get("aliases") or []) if a]
    for post_data in raw_posts:
        event = normalize_reddit_post(post_data, keyword=keyword)
        if event is None or event["eventId"] in seen_event_ids:
            continue
        seen_event_ids.add(event["eventId"])
        if isinstance(event.get("source"), dict):
            event["source"]["sourceLayer"] = post_data.get(
                "_aperture_fallback_layer",
                "arctic_shift_subreddit_fallback",
            )
        if extra_terms and isinstance(event.get("retrieval"), dict):
            existing_terms = event["retrieval"].get("matchedTerms") or []
            merged_terms = list(dict.fromkeys([*existing_terms, *extra_terms]))
            event["retrieval"]["matchedTerms"] = merged_terms
        events.append(event)
        if len(events) >= limit:
            break

    if len(events) < limit:
        for c_data in raw_comments:
            link_key = str(c_data.get("link_id") or "")
            ptitle = c_data.get("_aperture_post_title") or post_titles_by_link_id.get(link_key)
            c_event = normalize_reddit_comment(
                c_data,
                keyword=keyword,
                post_title=ptitle,
                source_layer=c_data.get("_aperture_fallback_layer", "arctic_shift_comment_fallback"),
                match_type="comment",
            )
            if c_event is None or c_event["eventId"] in seen_event_ids:
                continue
            seen_event_ids.add(c_event["eventId"])
            if extra_terms and isinstance(c_event.get("retrieval"), dict):
                existing_terms = c_event["retrieval"].get("matchedTerms") or []
                c_event["retrieval"]["matchedTerms"] = list(dict.fromkeys([*existing_terms, *extra_terms]))
            events.append(c_event)
            if len(events) >= limit:
                break

    events = filter_recent_events(events)
    records_collected = len(events)

    # Build lightweight non-X authorProfiles for canonical t2_* authors using observed post karma & subreddit reach
    profiles_by_id: dict[str, dict] = {}
    post_meta_by_author: dict[str, dict] = {}
    for pd in raw_posts:
        aid = pd.get("author_fullname")
        ahandle = pd.get("author")
        if not isinstance(aid, str) or not aid.startswith("t2_") or not ahandle:
            continue
        meta = post_meta_by_author.setdefault(
            aid,
            {
                "handle": ahandle,
                "score": 0,
                "sub_subs": 0,
                "sub": pd.get("subreddit"),
            },
        )
        meta["score"] = max(meta["score"], int(pd.get("score") or 0))
        meta["sub_subs"] = max(meta["sub_subs"], int(pd.get("subreddit_subscribers") or 0))

    for ev in events:
        auth = ev.get("author") if isinstance(ev.get("author"), dict) else {}
        aid = auth.get("authorId")
        ahandle = auth.get("authorHandle")
        if not isinstance(aid, str) or not aid.startswith("t2_") or aid in profiles_by_id:
            continue
        pmeta = post_meta_by_author.get(aid)
        if not pmeta:
            continue
        sub_subs = pmeta["sub_subs"]
        score = pmeta["score"]
        est_reach = max(score * 15, min(sub_subs // 100, 15000)) if sub_subs > 0 or score > 0 else None
        profiles_by_id[aid] = {
            "authorId": aid,
            "platform": "reddit",
            "authorHandle": ahandle or pmeta["handle"],
            "authorName": ahandle or pmeta["handle"],
            "authorBio": None,
            "authorLocation": None,
            "createdAt": None,
            "followerCount": est_reach,
            "verified": None,
            "profileImageUrl": None,
            "observedAt": utc_now(),
            "platformData": {
                "homeSubreddit": pmeta["sub"],
                "subredditSubscribers": sub_subs or None,
                "observedPostScore": score,
            },
        }

    return {
        "status": "success" if events else "success_empty",
        "events": events,
        "authorProfiles": list(profiles_by_id.values()),
        "pagination": {
            "requestedLimit": limit,
            "primaryResultsReturned": records_collected,
            "relationshipRecordsCollected": 0,
            "recordsCollected": records_collected,
            "pagesFetched": pages_fetched,
            "hasMore": False,
            "stoppedBecause": (
                "limit_reached"
                if records_collected >= limit
                else "no_more_results"
            ),
        },
    }


async def fetch_reddit_search(
    client: httpx.AsyncClient,
    keyword: str,
    limit: int = _DEFAULT_LIMIT,
):
    """
    Search Reddit and return normalized canonical events.
    """

    if not isinstance(
        keyword,
        str,
    ) or not keyword.strip():

        raise ValueError(
            "keyword must be a non-empty string"
        )

    keyword = keyword.strip()

    limit = _safe_limit(
        limit
    )

    encoded_keyword = quote(
        keyword,
        safe="",
    )

    base_url = getattr(
        client,
        "_aperture_reddit_base_url",
        REDDIT_BASE_URL,
    )

    url = (
        f"{base_url}/search.json"
        f"?q={encoded_keyword}"
        f"&limit={limit}"
        "&sort=new"
        "&t=week"
        "&raw_json=1"
    )

    global _reddit_direct_blocked_until

    if base_url == REDDIT_BASE_URL and _reddit_direct_blocked_until > time.monotonic():
        return await _fetch_arctic_shift_search(
            client,
            keyword=keyword,
            limit=limit,
        )

    try:
        response = await _get(
            client,
            url
        )
    except (RedditPermissionError, RedditRateLimitError, RedditUpstreamError) as exc:
        if isinstance(exc, RedditPermissionError) and base_url == REDDIT_BASE_URL:
            _reddit_direct_blocked_until = time.monotonic() + 300.0
        logger.warning(
            "reddit_search_fallback_arctic_shift",
            extra={"keyword": keyword, "error": str(exc)},
        )
        return await _fetch_arctic_shift_search(
            client,
            keyword=keyword,
            limit=limit,
        )

    raw = _parse_json(
        response
    )

    if not isinstance(
        raw,
        dict,
    ):
        raise RedditUpstreamError(
            "Reddit search returned an unexpected structure"
        )

    children = _extract_search_children(
        raw
    )

    events = []

    for child in children:

        if not isinstance(
            child,
            dict,
        ):
            continue

        if child.get(
            "kind"
        ) != "t3":
            continue

        data = child.get(
            "data"
        )

        if not isinstance(
            data,
            dict,
        ):
            continue

        event = normalize_reddit_post(
            data,
            keyword=keyword,
        )

        if event is None:
            continue

        events.append(
            event
        )

        if len(events) >= limit:
            break

    events = filter_recent_events(events)
    raw_data = raw.get(
        "data"
    )

    after = None

    if isinstance(
        raw_data,
        dict,
    ):
        after = raw_data.get(
            "after"
        )

    records_collected = len(
        events
    )

    return {
        "status": (
            "success"
            if events
            else "success_empty"
        ),

        "events": events,

        "authorProfiles": [],

        "pagination": {
            "requestedLimit": limit,

            "primaryResultsReturned": records_collected,

            "relationshipRecordsCollected": 0,

            "recordsCollected": records_collected,

            "pagesFetched": 1,

            "hasMore": (
                bool(after)
                if isinstance(
                    raw_data,
                    dict,
                )
                else None
            ),

            "stoppedBecause": (
                "limit_reached"
                if records_collected >= limit
                else (
                    "no_more_results"
                    if not after
                    else "source_returned_page"
                )
            ),
        },
    }


# ============================================================================
# COMMENTS
# ============================================================================

def _extract_comment_nodes(
    listing,
):
    """
    Extract direct comment children from a Reddit listing.
    """

    if not isinstance(
        listing,
        dict,
    ):
        return []

    data = listing.get(
        "data"
    )

    if not isinstance(
        data,
        dict,
    ):
        return []

    children = data.get(
        "children"
    )

    if not isinstance(
        children,
        list,
    ):
        return []

    return children


def _walk_comment_children(
    children,
    output,
):
    """
    Recursively walk Reddit comment trees.

    Events are emitted in source traversal order.
    """

    if not isinstance(
        children,
        list,
    ):
        return

    for child in children:

        if not isinstance(
            child,
            dict,
        ):
            continue

        if child.get(
            "kind"
        ) != "t1":
            continue

        data = child.get(
            "data"
        )

        if not isinstance(
            data,
            dict,
        ):
            continue

        event = normalize_reddit_comment(
            data
        )

        if event is not None:

            output.append(
                event
            )

        replies = data.get(
            "replies"
        )

        if isinstance(
            replies,
            dict,
        ):

            nested = _extract_comment_nodes(
                replies
            )

            _walk_comment_children(
                nested,
                output
            )


async def fetch_reddit_comments(
    client: httpx.AsyncClient,
    post_id: str,
    limit: int = _DEFAULT_LIMIT,
):
    """
    Fetch Reddit comments and normalize them into canonical events.

    `limit` is the maximum number of emitted comment events.
    """

    if not isinstance(
        post_id,
        str,
    ) or not post_id.strip():

        raise ValueError(
            "post_id must be a non-empty string"
        )

    post_id = post_id.strip()

    if post_id.startswith(
        "t3_"
    ):

        clean_post_id = post_id[3:]

    else:

        clean_post_id = post_id

    if not clean_post_id:

        raise ValueError(
            "Invalid Reddit post ID"
        )

    limit = _safe_limit(
        limit
    )

    encoded_post_id = quote(
        clean_post_id,
        safe="",
    )

    base_url = getattr(
        client,
        "_aperture_reddit_base_url",
        REDDIT_BASE_URL,
    )

    url = (
        f"{base_url}/comments/"
        f"{encoded_post_id}.json"
        f"?limit={limit}"
        "&sort=top"
        "&raw_json=1"
    )

    try:
        response = await _get(
            client,
            url
        )
    except (RedditPermissionError, RedditRateLimitError, RedditUpstreamError):
        logger.warning(
            "reddit_comments_fallback_arctic_shift",
            extra={"postId": clean_post_id},
        )
        link_param = encoded_post_id if encoded_post_id.startswith("t3_") else f"t3_{encoded_post_id}"
        as_url = (
            f"{ARCTIC_SHIFT_BASE_URL}/api/comments/search"
            f"?link_id={link_param}&limit={limit}"
        )
        payload = await _arctic_shift_get(client, as_url)
        items = payload.get("data") or []
        events = []
        for item in items:
            if not isinstance(item, dict):
                continue
            ev = normalize_reddit_comment(item)
            if ev is not None:
                if isinstance(ev.get("source"), dict):
                    ev["source"]["sourceLayer"] = "arctic_shift_comments_fallback"
                events.append(ev)
                if len(events) >= limit:
                    break
        records_collected = len(events)
        return {
            "status": "success" if events else "success_empty",
            "events": events,
            "authorProfiles": [],
            "pagination": {
                "requestedLimit": limit,
                "primaryResultsReturned": records_collected,
                "relationshipRecordsCollected": records_collected,
                "recordsCollected": records_collected,
                "pagesFetched": 1,
                "hasMore": False,
                "stoppedBecause": (
                    "limit_reached"
                    if records_collected >= limit
                    else "no_more_results"
                ),
            },
        }

    raw = _parse_json(
        response
    )

    if not isinstance(
        raw,
        list,
    ):
        raise RedditUpstreamError(
            "Reddit comments returned an unexpected structure"
        )

    if len(raw) < 2:

        raise RedditUpstreamError(
            "Reddit comments response is missing comments listing"
        )

    events = []

    comments_listing = raw[1]

    children = _extract_comment_nodes(
        comments_listing
    )

    _walk_comment_children(
        children,
        events
    )

    # Enforce collector limit after recursive traversal.
    events = events[:limit]

    records_collected = len(
        events
    )

    return {
        "status": (
            "success"
            if events
            else "success_empty"
        ),

        "events": events,

        "authorProfiles": [],

        "pagination": {
            "requestedLimit": limit,

            "primaryResultsReturned": records_collected,

            "relationshipRecordsCollected": records_collected,

            "recordsCollected": records_collected,

            "pagesFetched": 1,

            # Reddit's nested comment listing does not expose a reliable
            # pagination cursor for this collector implementation.
            "hasMore": None,

            "stoppedBecause": (
                "limit_reached"
                if records_collected >= limit
                else "no_more_results"
            ),
        },
    }


# ============================================================================
# AUTHOR PROFILE
# ============================================================================

def normalize_reddit_author(
    data: dict,
):
    """
    Normalize a Reddit /user/<name>/about response.
    """

    if not isinstance(
        data,
        dict,
    ):
        return None

    profile_data = data.get(
        "data"
    )

    if not isinstance(
        profile_data,
        dict,
    ):
        return None

    name = profile_data.get(
        "name"
    )

    if not isinstance(
        name,
        str,
    ) or not name.strip():

        return None

    author_id = reddit_author_id(
        profile_data.get(
            "id"
        )
    )

    subreddit_data = profile_data.get(
        "subreddit"
    )

    author_bio = None

    if isinstance(
        subreddit_data,
        dict,
    ):

        description = clean_reddit_text(
            subreddit_data.get(
                "public_description"
            )
        )

        if description:
            author_bio = description.strip()

    return {
        "authorId": author_id,

        "platform": "reddit",

        "authorHandle": name,

        "authorName": name,

        "authorBio": author_bio,

        "authorLocation": None,

        "createdAt": reddit_timestamp(
            profile_data.get(
                "created_utc"
            )
        ),

        "platformData": {
            "linkKarma": profile_data.get(
                "link_karma"
            ),

            "commentKarma": profile_data.get(
                "comment_karma"
            ),

            "totalKarma": profile_data.get(
                "total_karma"
            ),

            "verified": profile_data.get(
                "verified"
            ),

            "isGold": profile_data.get(
                "is_gold"
            ),

            "isMod": profile_data.get(
                "is_mod"
            ),

            "hasVerifiedEmail": profile_data.get(
                "has_verified_email"
            ),
        },
    }


async def fetch_reddit_author(
    client: httpx.AsyncClient,
    handle: str,
):
    """
    Fetch and normalize a Reddit author profile.
    """

    if not isinstance(
        handle,
        str,
    ) or not handle.strip():

        raise ValueError(
            "handle must be a non-empty string"
        )

    handle = handle.strip()

    if handle.startswith(
        "/u/"
    ):

        handle = handle[3:]

    elif handle.startswith(
        "u/"
    ):

        handle = handle[2:]

    if not handle:

        raise ValueError(
            "handle must be a non-empty string"
        )

    encoded_handle = quote(
        handle,
        safe="",
    )

    base_url = getattr(
        client,
        "_aperture_reddit_base_url",
        REDDIT_BASE_URL,
    )

    url = (
        f"{base_url}/user/"
        f"{encoded_handle}/about.json"
        "?raw_json=1"
    )

    profile = None
    if not (base_url == REDDIT_BASE_URL and _reddit_direct_blocked_until > time.monotonic()):
        try:
            response = await _get(client, url)
            raw = _parse_json(response)
            if isinstance(raw, dict):
                profile = normalize_reddit_author(raw)
        except (RedditPermissionError, RedditRateLimitError, RedditUpstreamError):
            pass

    if profile is None:
        try:
            as_posts = await _arctic_shift_get(
                client,
                f"{ARCTIC_SHIFT_BASE_URL}/api/posts/search?author={encoded_handle}&limit=10&sort=desc",
            )
            items = as_posts.get("data") if isinstance(as_posts, dict) else None
            if isinstance(items, list) and items:
                first_aid = next(
                    (
                        str(p.get("author_fullname"))
                        for p in items
                        if isinstance(p.get("author_fullname"), str) and p["author_fullname"].startswith("t2_")
                    ),
                    None,
                )
                if first_aid:
                    total_score = sum(max(0, int(p.get("score") or 0)) for p in items if isinstance(p, dict))
                    max_sub_subs = max((int(p.get("subreddit_subscribers") or 0) for p in items if isinstance(p, dict)), default=0)
                    subs_list = list(dict.fromkeys(str(p.get("subreddit")) for p in items if isinstance(p, dict) and p.get("subreddit")))[:5]
                    est_reach = max(total_score * 15, min(max_sub_subs // 100, 15000)) if (total_score > 0 or max_sub_subs > 0) else None
                    profile = {
                        "authorId": first_aid,
                        "platform": "reddit",
                        "authorHandle": handle,
                        "authorName": handle,
                        "authorBio": None,
                        "authorLocation": None,
                        "createdAt": None,
                        "followerCount": est_reach,
                        "platformData": {
                            "totalKarma": total_score,
                            "recentPostCount": len(items),
                            "subreddits": subs_list,
                            "subredditSubscribers": max_sub_subs or None,
                        },
                    }
        except Exception:
            profile = None

    profiles = (
        [profile]
        if profile is not None
        else []
    )

    return {
        "status": (
            "success"
            if profiles
            else "success_empty"
        ),

        "authorProfiles": profiles,

        "events": [],

        "pagination": {
            "requestedLimit": 1,

            "primaryResultsReturned": len(
                profiles
            ),

            "relationshipRecordsCollected": 0,

            "recordsCollected": 0,

            "pagesFetched": 1,

            "hasMore": False,

            "stoppedBecause": "no_more_results",
        },
    }

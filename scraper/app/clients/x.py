"""
X (Twitter) Twikit client.

Production rules:
- Real X data only.
- No mock/fake fallback data.
- Source-unavailable conditions raise HTTP 503.
- Missing source fields remain None/null.
- Canonical normalization is performed through app.processing.schema.
"""

import asyncio
import copy
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import math
import random
import time
from types import SimpleNamespace
from urllib.parse import urlparse
import re

from fastapi import HTTPException
import httpx
from twikit import Client
import twikit.client.gql as twikit_gql
from twikit.errors import (
    AccountLocked as TwikitAccountLocked,
    AccountSuspended as TwikitAccountSuspended,
    Forbidden as TwikitForbidden,
    NotFound as TwikitNotFound,
    TooManyRequests as TwikitTooManyRequests,
    Unauthorized as TwikitUnauthorized,
)

# Current X GraphQL SearchTimeline queryId (self-refreshed automatically on 404)
twikit_gql.Endpoint.SEARCH_TIMELINE = "https://x.com/i/api/graphql/vLHjqbDv7TPFMBkIIO1nOA/SearchTimeline"
_last_gql_refresh_at: float = 0.0

from app.config import (
    TWITTERAPI_IO_BASE_URL,
    TWITTERAPI_IO_KEYS,
    X_ACCOUNTS_POOL,
    X_AUTH_TOKEN,
    X_CT0,
    X_MAX_SEARCHES_PER_HOUR,
    X_PROVIDER,
    X_SEARCH_CACHE_TTL_S,
    X_SEARCH_MIN_INTERVAL,
    logger,
)


from app.processing.text import filter_recent_events, get_scrape_max_age_days

SCHEMA_VERSION = "1.0.0"
COLLECTOR_VERSION = "2.1.0"


@dataclass
class XAccountSlot:
    label: str
    auth_token: str
    ct0: str
    proxy: str | None = None
    user_agent: str | None = None
    client: Client | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    last_search_at: float = 0.0
    search_timestamps: list[float] = field(default_factory=list)
    cooldown_until: float = 0.0
    cooldown_reason: str = ""
    suspended: bool = False
    last_graphql_error: str = ""
    requests_ok: int = 0
    requests_err: int = 0


_x_slots: list[XAccountSlot] | None = None
_x_slot_cursor: int = 0


_TWITTERAPI_IO_MIN_INTERVAL_S = 5.5


@dataclass
class TwitterApiIoSlot:
    label: str
    api_key: str
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    last_request_at: float = 0.0
    cooldown_until: float = 0.0
    cooldown_reason: str = ""
    exhausted: bool = False
    requests_ok: int = 0
    requests_err: int = 0


_twitterapi_slots: list[TwitterApiIoSlot] | None = None
_twitterapi_cursor: int = 0


def _ensure_twitterapi_slots() -> list[TwitterApiIoSlot]:
    global _twitterapi_slots
    if _twitterapi_slots is not None:
        return _twitterapi_slots
    _twitterapi_slots = [
        TwitterApiIoSlot(label=f"key-{idx + 1}", api_key=key)
        for idx, key in enumerate(TWITTERAPI_IO_KEYS)
    ]
    if _twitterapi_slots:
        logger.info(
            "twitterapi_io_pool_initialized",
            extra={"keys": len(_twitterapi_slots)},
        )
    return _twitterapi_slots


def _has_available_twitterapi_slot() -> bool:
    api_slots = _ensure_twitterapi_slots()
    if not api_slots:
        return False
    now = time.monotonic()
    for slot in api_slots:
        if slot.cooldown_until <= now:
            slot.exhausted = False
            return True
        if not slot.exhausted and slot.cooldown_until <= now:
            return True
    return False


def _resolve_x_backend() -> str:
    """Resolve active X tweets/author backend ('twitterapi_io' or 'twikit')."""
    if X_PROVIDER == "twitterapi_io":
        return "twitterapi_io"
    if X_PROVIDER == "twikit":
        return "twikit"
    if _has_available_twitterapi_slot():
        return "twitterapi_io"
    if _ensure_x_slots():
        return "twikit"
    return "twitterapi_io" if _ensure_twitterapi_slots() else "twikit"


def _ensure_x_slots() -> list[XAccountSlot]:
    global _x_slots
    if _x_slots is not None:
        return _x_slots
    slots: list[XAccountSlot] = []
    for cfg in X_ACCOUNTS_POOL:
        slots.append(
            XAccountSlot(
                label=cfg["label"],
                auth_token=cfg["auth_token"],
                ct0=cfg["ct0"],
                proxy=cfg.get("proxy"),
                user_agent=cfg.get("user_agent"),
            )
        )
    if not slots and X_AUTH_TOKEN and X_CT0:
        slots.append(
            XAccountSlot(
                label="primary",
                auth_token=X_AUTH_TOKEN,
                ct0=X_CT0,
            )
        )
    _x_slots = slots
    if slots:
        logger.info(
            "x_account_pool_initialized",
            extra={"accounts": len(slots), "labels": [s.label for s in slots]},
        )
    else:
        logger.warning("x_client_missing_credentials")
    return _x_slots


def _get_slot_client(slot: XAccountSlot) -> Client:
    if slot.client is not None:
        return slot.client

    kwargs: dict = {}
    if slot.proxy:
        kwargs["proxy"] = slot.proxy
    if slot.user_agent:
        kwargs["user_agent"] = slot.user_agent

    client = Client("en-IN", **kwargs)
    client.set_cookies({
        "auth_token": slot.auth_token,
        "ct0": slot.ct0,
    })

    # Guard against X's x-web rollout omitting ondemand.s / loading-x-anim SVG
    orig_tx_init = client.client_transaction.init
    orig_tx_gen = client.client_transaction.generate_transaction_id

    async def _safe_tx_init(session, headers):
        try:
            await orig_tx_init(session, headers)
        except Exception as tx_exc:
            logger.warning(
                "x_client_tx_init_fallback",
                extra={"slot": slot.label, "error": str(tx_exc)},
            )
            client.client_transaction.key = getattr(client.client_transaction, "key", None)
            client.client_transaction.animation_key = None

    def _safe_tx_gen(method, path, response=None, key=None, animation_key=None, time_now=None):
        try:
            if not getattr(client.client_transaction, "key", None) or not getattr(
                client.client_transaction, "DEFAULT_KEY_BYTES_INDICES", None
            ):
                return ""
            return orig_tx_gen(method, path, response, key, animation_key, time_now)
        except Exception:
            return ""

    client.client_transaction.init = _safe_tx_init
    client.client_transaction.generate_transaction_id = _safe_tx_gen

    def _dedupe_cookie_jar():
        jar = getattr(client.http.cookies, "jar", None)
        if jar is None:
            return
        by_name: dict[str, object] = {}
        for c in list(jar):
            if c.name not in by_name or "x.com" in (getattr(c, "domain", "") or ""):
                by_name[c.name] = c
        if len(by_name) < len(list(jar)):
            jar.clear()
            for c in by_name.values():
                jar.set_cookie(c)

    def _safe_get_cookies() -> dict:
        _dedupe_cookie_jar()
        jar = getattr(client.http.cookies, "jar", None)
        if jar is None:
            return {}
        return {c.name: c.value for c in list(jar)}

    client.get_cookies = _safe_get_cookies

    orig_request = client.http.request

    async def _request_with_error_capture(*args, **kwargs):
        _dedupe_cookie_jar()
        resp = await orig_request(*args, **kwargs)
        _dedupe_cookie_jar()
        try:
            ctype = resp.headers.get("content-type", "")
            if "json" in ctype and b'"errors"' in resp.content:
                payload = resp.json()
                errs = payload.get("errors")
                if isinstance(errs, list) and errs:
                    msg = errs[0].get("message") or errs[0].get("name") or ""
                    if msg:
                        slot.last_graphql_error = str(msg)[:240]
        except Exception:
            pass
        return resp

    client.http.request = _request_with_error_capture
    slot.client = client
    return client


def _mark_slot_cooldown(slot: XAccountSlot, seconds: float, reason: str, *, suspended: bool = False) -> None:
    now = time.monotonic()
    slot.cooldown_until = max(slot.cooldown_until, now + seconds)
    slot.cooldown_reason = reason
    slot.requests_err += 1
    if suspended:
        slot.suspended = True


def get_x_pool_status() -> dict:
    slots = _ensure_x_slots()
    now = time.monotonic()
    healthy = 0
    cooling = 0
    suspended = 0
    slot_summaries = []
    for slot in slots:
        rem = max(0, round(slot.cooldown_until - now))
        if slot.suspended and rem > 0:
            state = "suspended"
            suspended += 1
        elif rem > 0:
            state = "cooling"
            cooling += 1
        else:
            slot.suspended = False
            state = "healthy"
            healthy += 1
        slot_summaries.append({
            "label": slot.label,
            "state": state,
            "ok": slot.requests_ok,
            "err": slot.requests_err,
            "cooldownSec": rem,
            "hasProxy": bool(slot.proxy),
            "reason": slot.cooldown_reason or None,
        })
    api_slots = _ensure_twitterapi_slots()
    api_healthy = 0
    api_cooling = 0
    api_exhausted = 0
    api_slot_summaries = []
    for api_slot in api_slots:
        rem = max(0, round(api_slot.cooldown_until - now))
        if api_slot.exhausted and rem > 0:
            astate = "exhausted"
            api_exhausted += 1
        elif rem > 0:
            astate = "cooling"
            api_cooling += 1
        else:
            api_slot.exhausted = False
            astate = "healthy"
            api_healthy += 1
        api_slot_summaries.append({
            "label": api_slot.label,
            "state": astate,
            "ok": api_slot.requests_ok,
            "err": api_slot.requests_err,
            "cooldownSec": rem,
            "reason": api_slot.cooldown_reason or None,
        })

    return {
        "providerMode": X_PROVIDER,
        "activeProvider": _resolve_x_backend(),
        "total": len(slots),
        "healthy": healthy,
        "cooling": cooling,
        "suspended": suspended,
        "minIntervalSec": X_SEARCH_MIN_INTERVAL,
        "slots": slot_summaries,
        "twitterApiConfigured": len(api_slots) > 0,
        "twitterApiTotal": len(api_slots),
        "twitterApiHealthy": api_healthy,
        "twitterApiCooling": api_cooling,
        "twitterApiExhausted": api_exhausted,
        "apiSlots": api_slot_summaries,
    }


async def _run_with_x_rotation(operation: str, call_fn, *, enforce_spacing: bool = False):
    global _x_slot_cursor
    slots = _ensure_x_slots()
    if not slots:
        raise TwikitUnauthorized("No X_AUTH_TOKEN/X_CT0 credentials configured")

    now = time.monotonic()
    for slot in slots:
        if slot.cooldown_until <= now:
            slot.suspended = False
        slot.search_timestamps = [ts for ts in slot.search_timestamps if (now - ts) < 3600.0]
        if enforce_spacing and len(slot.search_timestamps) >= X_MAX_SEARCHES_PER_HOUR:
            oldest_age = now - slot.search_timestamps[0]
            wait_s = max(30.0, 3600.0 - oldest_age + 5.0)
            _mark_slot_cooldown(
                slot,
                wait_s,
                f"[{slot.label}] hourly safety budget reached ({X_MAX_SEARCHES_PER_HOUR}/hr)",
            )

    n = len(slots)
    rotated = [slots[(_x_slot_cursor + i) % n] for i in range(n)]
    ready = sorted(
        [s for s in rotated if not s.suspended and s.cooldown_until <= now],
        key=lambda s: s.last_search_at,
    )

    if not ready:
        # Check if any non-suspended slot has a very short wait <= 8s
        soonest = min(
            [s for s in rotated if not s.suspended] or rotated,
            key=lambda s: s.cooldown_until,
        )
        wait_rem = max(0.0, soonest.cooldown_until - now)
        if not soonest.suspended and wait_rem <= 8.0:
            ready = [soonest]
        else:
            status = get_x_pool_status()
            reasons = "; ".join(
                f"{item['label']}:{item['state']}({item['cooldownSec']}s)"
                for item in status["slots"]
            )
            raise TwikitTooManyRequests(
                f"All {status['total']} X account(s) unavailable [{reasons}] — {soonest.cooldown_reason or 'cooldown active'}"
            )

    last_exc: Exception | None = None
    for slot in ready:
        _x_slot_cursor = (slots.index(slot) + 1) % n
        client = _get_slot_client(slot)
        try:
            async with slot.lock:
                cur = time.monotonic()
                if enforce_spacing:
                    base_interval = max(X_SEARCH_MIN_INTERVAL, 20.0) if n == 1 else X_SEARCH_MIN_INTERVAL
                    jitter = random.uniform(2.0, 6.5) if n == 1 else random.uniform(0.8, 2.8)
                    target_gap = base_interval + jitter
                    gap = target_gap - (cur - slot.last_search_at)
                    if gap > 0:
                        await asyncio.sleep(min(gap, 35.0))
                    now_req = time.monotonic()
                    slot.last_search_at = now_req
                    slot.search_timestamps.append(now_req)

                slot.last_graphql_error = ""
                result = await call_fn(client, slot)
                slot.requests_ok += 1
                slot.cooldown_reason = ""
                slot.suspended = False
                return result
        except (TwikitAccountSuspended, TwikitAccountLocked) as exc:
            is_locked = isinstance(exc, TwikitAccountLocked)
            reason = f"[{slot.label}] account {'locked' if is_locked else 'suspended'} ({exc})"
            _mark_slot_cooldown(slot, 21600.0, reason, suspended=True)
            logger.warning("x_slot_suspended", extra={"slot": slot.label, "op": operation, "locked": is_locked, "reason": reason})
            last_exc = exc
        except (TwikitUnauthorized, TwikitForbidden) as exc:
            reason = f"[{slot.label}] unauthorized/expired ({exc})"
            _mark_slot_cooldown(slot, 3600.0, reason)
            logger.warning("x_slot_auth_failed", extra={"slot": slot.label, "op": operation, "reason": reason})
            last_exc = exc
        except KeyError as key_exc:
            gql_err = slot.last_graphql_error or f"GraphQL missing key {key_exc}"
            is_susp = "susp" in gql_err.lower() or "productdisabled" in gql_err.lower()
            reason = f"[{slot.label}] {gql_err}"
            _mark_slot_cooldown(slot, 21600.0 if is_susp else 300.0, reason, suspended=is_susp)
            logger.warning(
                "x_slot_graphql_error",
                extra={"slot": slot.label, "op": operation, "suspended": is_susp, "reason": gql_err},
            )
            last_exc = TwikitTooManyRequests(reason)
        except TwikitNotFound:
            if slot.client is not None:
                try:
                    if await slot.client._get_user_state() == "suspended":
                        reason = f"[{slot.label}] account suspended by X SearchTimeline gate"
                        _mark_slot_cooldown(slot, 21600.0, reason, suspended=True)
                        logger.warning("x_slot_search_suspended", extra={"slot": slot.label, "op": operation})
                except Exception:
                    pass
            raise
        except TwikitTooManyRequests as rl_exc:
            hdrs = getattr(rl_exc, "headers", None) or {}
            reset_ts = hdrs.get("x-rate-limit-reset") if hasattr(hdrs, "get") else None
            cooldown = 180.0
            if reset_ts:
                try:
                    cooldown = max(60.0, min(600.0, float(reset_ts) - time.time()))
                except (TypeError, ValueError):
                    pass
            reason = f"[{slot.label}] 429 rate-limit ({cooldown:.0f}s)"
            _mark_slot_cooldown(slot, cooldown, reason)
            logger.warning("x_slot_rate_limited", extra={"slot": slot.label, "op": operation, "cooldown": cooldown})
            last_exc = rl_exc

    if last_exc is not None:
        raise last_exc
    raise TwikitTooManyRequests("X account rotation exhausted")


# ─────────────────────────────────────────────────────────────────────────────
# Generic helpers
# ─────────────────────────────────────────────────────────────────────────────

def _optional_int(value):
    """
    Preserve source-reported zero.

    None means the source did not provide the metric.
    """
    if value is None:
        return None

    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _optional_bool(value):
    """
    Only accept a genuine boolean.
    """
    return value if isinstance(value, bool) else None


def _tweet_payload(tweet) -> dict:
    """
    Return Twikit's raw payload internally for normalization.

    The payload is NOT included in canonical output.
    """
    payload = getattr(tweet, "_data", None)

    return payload if isinstance(payload, dict) else {}


def _legacy_payload(tweet) -> dict:
    """
    Return the legacy portion of an X tweet payload when available.
    """
    payload = _tweet_payload(tweet)
    legacy = payload.get("legacy")

    return legacy if isinstance(legacy, dict) else {}


def _get_tweet_text(tweet) -> str:
    """
    Safely obtain tweet text.
    """
    text = (
        getattr(tweet, "full_text", None)
        or getattr(tweet, "text", None)
        or ""
    )

    return str(text)


def _x_id(value):
    """
    Normalize an X platform ID to canonical x:<id> form.

    None remains None.
    """
    if value is None:
        return None

    value = str(value)

    if not value:
        return None

    if value.startswith("x:"):
        return value

    return f"x:{value}"


def _utc_now() -> str:
    """
    Current UTC timestamp in canonical ISO-8601 form.
    """
    return (
        datetime.now(timezone.utc)
        .isoformat()
        .replace("+00:00", "Z")
    )


# ─────────────────────────────────────────────────────────────────────────────
# Timestamp extraction
# ─────────────────────────────────────────────────────────────────────────────

def _extract_published_at(tweet):
    """
    Extract original X publication timestamp.

    Sources checked in order:
      1. Twikit tweet.created_at
      2. raw payload created_at
      3. raw legacy.created_at
      4. ISO-8601 fallback

    No timestamp is fabricated if X does not provide one.
    """
    from app.processing.schema import parse_twitter_date

    payload = _tweet_payload(tweet)
    legacy = _legacy_payload(tweet)

    candidates = [
        getattr(tweet, "created_at", None),
        payload.get("created_at"),
        legacy.get("created_at"),
    ]

    for value in candidates:

        if value is None:
            continue

        if isinstance(value, datetime):

            if value.tzinfo is None:
                value = value.replace(
                    tzinfo=timezone.utc
                )

            return (
                value.astimezone(timezone.utc)
                .isoformat()
                .replace("+00:00", "Z")
            )

        if isinstance(value, (int, float)):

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
                ValueError,
                OSError,
                OverflowError,
            ):
                continue

        if not isinstance(value, str):
            continue

        value = value.strip()

        if not value:
            continue

        try:
            parsed = parse_twitter_date(value)

            if parsed:
                return parsed

        except Exception:
            pass

        try:

            normalized = value.replace(
                "Z",
                "+00:00",
            )

            parsed = datetime.fromisoformat(
                normalized
            )

            if parsed.tzinfo is None:
                parsed = parsed.replace(
                    tzinfo=timezone.utc
                )

            return (
                parsed.astimezone(timezone.utc)
                .isoformat()
                .replace("+00:00", "Z")
            )

        except ValueError:
            pass

    return None


# ─────────────────────────────────────────────────────────────────────────────
# URL extraction
# ─────────────────────────────────────────────────────────────────────────────

_URL_RE = re.compile(
    r"https?://[^\s<>\"]+",
    re.IGNORECASE,
)


def _extract_x_urls(tweet, text: str) -> list[dict]:
    """
    Extract URLs from:

      - generic text extraction
      - URLs visibly present in tweet text
      - X entities
      - X legacy entities

    X expanded URL metadata is used when supplied.

    No network URL resolution is performed by this collector.
    """

    from app.processing.text import extract_urls

    try:
        extracted = extract_urls(text)

    except Exception:
        extracted = []

    if not isinstance(extracted, list):
        extracted = []

    extracted = [
        item
        for item in extracted
        if isinstance(item, dict)
    ]

    existing_raw = {
        item.get("raw")
        for item in extracted
        if item.get("raw")
    }

    # Regex fallback.
    for match in _URL_RE.findall(text):

        raw = match.rstrip(
            ".,!?;:)]}"
        )

        if not raw:
            continue

        if raw in existing_raw:
            continue

        extracted.append({
            "raw": raw,
            "resolved": None,
            "domain": (
                urlparse(raw)
                .netloc
                .replace("www.", "")
                or None
            ),
            "resolutionStatus": "unresolved",
        })

        existing_raw.add(raw)

    # X entity metadata.
    payload = _tweet_payload(tweet)
    legacy = _legacy_payload(tweet)

    entity_containers = [
        payload.get("entities"),
        payload.get("extended_entities"),
        legacy.get("entities"),
        legacy.get("extended_entities"),
    ]

    entity_urls = []

    for container in entity_containers:

        if not isinstance(container, dict):
            continue

        urls = container.get("urls")

        if isinstance(urls, list):

            entity_urls.extend(
                item
                for item in urls
                if isinstance(item, dict)
            )

    by_raw = {
        item.get("url"): item
        for item in entity_urls
        if item.get("url")
    }

    for url_obj in extracted:

        raw = url_obj.get("raw")

        if not raw:
            continue

        entity = by_raw.get(raw)

        if entity:

            expanded = (
                entity.get("expanded_url")
                or entity.get("unwound_url")
                or entity.get("display_url")
            )

            if expanded:

                url_obj["resolved"] = expanded

                url_obj["domain"] = (
                    urlparse(expanded)
                    .netloc
                    .replace("www.", "")
                    or None
                )

                url_obj["resolutionStatus"] = (
                    "platform_expanded"
                )

            else:

                url_obj.setdefault(
                    "resolutionStatus",
                    "unresolved",
                )

        else:

            url_obj.setdefault(
                "resolutionStatus",
                (
                    "resolved"
                    if url_obj.get("resolved")
                    else "unresolved"
                ),
            )

    return extracted


# ─────────────────────────────────────────────────────────────────────────────
# Media / attachment extraction
# ─────────────────────────────────────────────────────────────────────────────

def _payload_media(tweet) -> list[dict]:
    """
    Extract raw X media objects from known payload locations.

    Duplicate media entries are removed using media ID or URL.
    """
    payload = _tweet_payload(tweet)
    legacy = _legacy_payload(tweet)

    containers = [
        payload.get("extended_entities"),
        payload.get("entities"),
        legacy.get("extended_entities"),
        legacy.get("entities"),
    ]

    media_items = []
    seen = set()

    for container in containers:

        if not isinstance(container, dict):
            continue

        media = container.get("media")

        if not isinstance(media, list):
            continue

        for item in media:

            if not isinstance(item, dict):
                continue

            media_id = (
                item.get("id_str")
                or item.get("id")
            )

            media_url = (
                item.get("media_url_https")
                or item.get("media_url")
            )

            dedupe_key = (
                f"id:{media_id}"
                if media_id is not None
                else f"url:{media_url}"
            )

            if dedupe_key in seen:
                continue

            seen.add(dedupe_key)
            media_items.append(item)

    return media_items


def _extract_x_attachments(tweet) -> list[dict]:
    """
    Extract genuine X media.

    Returns [] when the tweet has no actual media.
    """

    attachments = []

    # Twikit media objects.
    twikit_media = getattr(
        tweet,
        "media",
        None,
    ) or []

    seen_media = set()

    for index, media in enumerate(
        twikit_media,
        start=1,
    ):

        media_url = (
            getattr(
                media,
                "media_url_https",
                None,
            )
            or getattr(
                media,
                "media_url",
                None,
            )
        )

        media_id = (
            getattr(
                media,
                "id_str",
                None,
            )
            or getattr(
                media,
                "id",
                None,
            )
        )

        dedupe_key = (
            f"id:{media_id}"
            if media_id is not None
            else f"url:{media_url}"
        )

        if dedupe_key in seen_media:
            continue

        seen_media.add(dedupe_key)

        media_type = (
            getattr(
                media,
                "type",
                None,
            )
            or "unknown"
        )

        item = {
            "type": media_type,
            "url": media_url,
            "mediaId": (
                str(media_id)
                if media_id is not None
                else None
            ),
            "order": index,
            "altText": getattr(
                media,
                "ext_alt_text",
                None,
            ),
            "width": None,
            "height": None,
            "durationMillis": None,
        }

        original_info = getattr(
            media,
            "original_info",
            None,
        )

        if original_info:

            item["width"] = getattr(
                original_info,
                "width",
                None,
            )

            item["height"] = getattr(
                original_info,
                "height",
                None,
            )

        video_info = getattr(
            media,
            "video_info",
            None,
        )

        if video_info:

            item["durationMillis"] = getattr(
                video_info,
                "duration_millis",
                None,
            )

        if any([
            item["url"],
            item["mediaId"],
            item["width"],
            item["height"],
            item["durationMillis"],
        ]):

            attachments.append(item)

    if attachments:
        return attachments

    # Raw X payload fallback.
    for index, media in enumerate(
        _payload_media(tweet),
        start=1,
    ):

        media_id = (
            media.get("id_str")
            or media.get("id")
        )

        media_url = (
            media.get("media_url_https")
            or media.get("media_url")
        )

        media_type = (
            media.get("type")
            or "unknown"
        )

        item = {
            "type": media_type,
            "url": media_url,
            "mediaId": (
                str(media_id)
                if media_id is not None
                else None
            ),
            "order": index,
            "altText": media.get(
                "ext_alt_text"
            ),
            "width": None,
            "height": None,
            "durationMillis": None,
        }

        original_info = media.get(
            "original_info"
        )

        if isinstance(
            original_info,
            dict,
        ):

            item["width"] = (
                original_info.get("width")
            )

            item["height"] = (
                original_info.get("height")
            )

        video_info = media.get(
            "video_info"
        )

        if isinstance(
            video_info,
            dict,
        ):

            item["durationMillis"] = (
                video_info.get(
                    "duration_millis"
                )
            )

        attachments.append(item)

    return attachments


# ─────────────────────────────────────────────────────────────────────────────
# Relationship extraction
# ─────────────────────────────────────────────────────────────────────────────

def _extract_relationships(tweet) -> dict:
    """
    Extract reply, quote, retweet/forward and conversation relationships.
    """

    payload = _tweet_payload(tweet)
    legacy = _legacy_payload(tweet)

    reply_to_id = (
        legacy.get(
            "in_reply_to_status_id_str"
        )
        or payload.get(
            "in_reply_to_status_id_str"
        )
    )

    reply_to_author_id = (
        legacy.get(
            "in_reply_to_user_id_str"
        )
        or payload.get(
            "in_reply_to_user_id_str"
        )
    )

    conversation_id = (
        legacy.get(
            "conversation_id_str"
        )
        or payload.get(
            "conversation_id_str"
        )
        or getattr(
            tweet,
            "conversation_id",
            None,
        )
    )

    if isinstance(
        conversation_id,
        list,
    ):

        conversation_id = (
            conversation_id[0]
            if conversation_id
            else None
        )

    forward_from_id = None

    retweeted_tweet = getattr(
        tweet,
        "retweeted_tweet",
        None,
    )

    if retweeted_tweet:

        retweeted_id = getattr(
            retweeted_tweet,
            "id",
            None,
        )

        if retweeted_id is not None:
            forward_from_id = str(
                retweeted_id
            )

    quote_tweet_id = None

    for attr in (
        "quote",
        "quoted_tweet",
    ):

        quoted = getattr(
            tweet,
            attr,
            None,
        )

        if not quoted:
            continue

        quoted_id = getattr(
            quoted,
            "id",
            None,
        )

        if quoted_id is not None:

            quote_tweet_id = str(
                quoted_id
            )

            break

    return {
        "replyToId": (
            str(reply_to_id)
            if reply_to_id
            else None
        ),

        "replyToAuthorId": (
            str(reply_to_author_id)
            if reply_to_author_id
            else None
        ),

        "quoteOfId": (
            str(quote_tweet_id)
            if quote_tweet_id
            else None
        ),

        "forwardOfId": (
            str(forward_from_id)
            if forward_from_id
            else None
        ),

        "conversationId": (
            str(conversation_id)
            if conversation_id
            else None
        ),
    }


# ─────────────────────────────────────────────────────────────────────────────
# Tweet normalization
# ─────────────────────────────────────────────────────────────────────────────

def _normalize_tweet(
    tweet,
    keyword: str,
    source_layer: str,
):
    """
    Convert a Twikit Tweet object into one canonical event.
    """

    from app.processing.text import (
        extract_hashtags,
        extract_mentions,
        detect_language,
        fingerprint_text,
    )

    from app.processing.schema import (
        make_canonical_event,
    )

    tweet_id = getattr(
        tweet,
        "id",
        None,
    )

    if tweet_id is None:
        raise ValueError(
            "X tweet has no platform ID"
        )

    text = _get_tweet_text(tweet)

    hashtags = extract_hashtags(text)
    mentions = extract_mentions(text)

    urls = _extract_x_urls(
        tweet,
        text,
    )

    language = getattr(
        tweet,
        "lang",
        None,
    )

    detected = detect_language(text)

    relationships = _extract_relationships(
        tweet
    )

    reply_to_id = relationships[
        "replyToId"
    ]

    reply_to_author_id = relationships[
        "replyToAuthorId"
    ]

    quote_tweet_id = relationships[
        "quoteOfId"
    ]

    forward_from_id = relationships[
        "forwardOfId"
    ]

    conversation_id = relationships[
        "conversationId"
    ]

    # Relevance classification.
    text_lower = text.lower()
    keyword_lower = keyword.lower()

    if keyword_lower in text_lower:

        relevance_label = "lexical"

    elif any(
        term in text_lower
        for term in keyword_lower.split()
    ):

        relevance_label = "partial_lexical"

    else:

        relevance_label = "unknown"

    # Media.
    attachments = _extract_x_attachments(
        tweet
    )

    # Timestamp.
    published_at = _extract_published_at(
        tweet
    )

    # Edit state.
    payload = _tweet_payload(tweet)

    edit_info = payload.get(
        "edit_control",
        {},
    )

    if not isinstance(
        edit_info,
        dict,
    ):
        edit_info = {}

    edit_ids = edit_info.get(
        "edit_tweet_ids",
        [],
    )

    if not isinstance(
        edit_ids,
        list,
    ):
        edit_ids = []

    is_edited = (
        len(edit_ids) > 1
        or edit_info.get(
            "is_edited"
        ) is True
    )

    # Author.
    user = getattr(
        tweet,
        "user",
        None,
    )

    author_id_raw = getattr(
        user,
        "id",
        None,
    )

    author_id = (
        _x_id(author_id_raw)
        if author_id_raw is not None
        else None
    )

    return make_canonical_event(
        event_id=_x_id(tweet_id),

        platform="x",

        platform_post_id=str(
            tweet_id
        ),

        source_layer=source_layer,

        retrieval_query=keyword,

        discovered_trend=keyword,

        observed_at=_utc_now(),

        text=text,

        title=None,

        language=language,

        detected_lang=detected.get(
            "lang"
        ),

        language_detection_confidence=(
            detected.get(
                "confidence"
            )
        ),

        hashtags=hashtags,

        mentions=mentions,

        urls=urls,

        attachments=attachments,

        content_fingerprint=(
            fingerprint_text(text)
        ),

        author_id=author_id,

        author_handle=getattr(
            user,
            "screen_name",
            None,
        ),

        author_name=getattr(
            user,
            "name",
            None,
        ),

        author_bio=getattr(
            user,
            "description",
            None,
        ),

        author_location=getattr(
            user,
            "location",
            None,
        ),

        published_at=published_at,

        edited_at=None,

        likes=_optional_int(
            getattr(
                tweet,
                "favorite_count",
                None,
            )
        ),

        replies=_optional_int(
            getattr(
                tweet,
                "reply_count",
                None,
            )
        ),

        reposts=_optional_int(
            getattr(
                tweet,
                "retweet_count",
                None,
            )
        ),

        quotes=_optional_int(
            getattr(
                tweet,
                "quote_count",
                None,
            )
        ),

        bookmarks=_optional_int(
            getattr(
                tweet,
                "bookmark_count",
                None,
            )
        ),

        views=_optional_int(
            getattr(
                tweet,
                "view_count",
                None,
            )
        ),

        impressions=_optional_int(
            getattr(
                tweet,
                "impression_count",
                None,
            )
        ),

        reply_to_id=_x_id(
            reply_to_id
        ),

        reply_to_author_id=_x_id(
            reply_to_author_id
        ),

        quote_of_id=_x_id(
            quote_tweet_id
        ),

        forward_of_id=_x_id(
            forward_from_id
        ),

        conversation_id=_x_id(
            conversation_id
        ),

        platform_data={
            "possiblySensitive": (
                _optional_bool(
                    getattr(
                        tweet,
                        "possibly_sensitive",
                        None,
                    )
                )
            ),

            "isEdited": is_edited,

            "authorFollowers": (
                _optional_int(
                    getattr(
                        user,
                        "followers_count",
                        None,
                    )
                )
            ),

            "authorVerified": (
                _optional_bool(
                    getattr(
                        user,
                        "verified",
                        None,
                    )
                )
            ),

            "authorCreatedAt": (
                parse_twitter_date(
                    getattr(
                        user,
                        "created_at",
                        None,
                    )
                )
                if getattr(user, "created_at", None)
                else None
            ),

            "authorFollowing": (
                _optional_int(
                    getattr(
                        user,
                        "following_count",
                        None,
                    )
                )
            ),

            "authorTweets": (
                _optional_int(
                    getattr(
                        user,
                        "statuses_count",
                        None,
                    )
                )
            ),
        },

        match_type=relevance_label,

        matched_terms=(
            [keyword]
            if relevance_label != "unknown"
            else []
        ),
    )


# ─────────────────────────────────────────────────────────────────────────────
# Client
# ─────────────────────────────────────────────────────────────────────────────

def get_x_client() -> Client:
    slots = _ensure_x_slots()
    if slots:
        now = time.monotonic()
        for slot in slots:
            if not slot.suspended and slot.cooldown_until <= now:
                return _get_slot_client(slot)
        return _get_slot_client(slots[0])
    # Fallback bare client if credentials are absent
    return Client("en-IN")


# ─────────────────────────────────────────────────────────────────────────────
# Trends
# ─────────────────────────────────────────────────────────────────────────────

async def fetch_x_trends() -> dict:
    """
    Fetch real X trends using credential pool rotation.

    Returns a platform-level result using `trends`.
    """

    try:

        trends = await _run_with_x_rotation(
            "get_trends",
            lambda client, _slot: client.get_trends("trending", count=20),
            enforce_spacing=True,
        )

        if not isinstance(
            trends,
            list,
        ):
            raise ValueError(
                "X trends client returned "
                f"unexpected type: {type(trends).__name__}"
            )

        formatted = []

        for index, trend in enumerate(
            trends,
            start=1,
        ):

            volume = getattr(
                trend,
                "tweet_volume",
                None,
            )

            if volume is None:

                volume = getattr(
                    trend,
                    "tweet_count",
                    None,
                )

            volume = _optional_int(
                volume
            )

            label = getattr(
                trend,
                "name",
                None,
            )

            formatted.append({
                "platform": "x",

                "label": (
                    str(label)
                    if label is not None
                    else None
                ),

                "volume": volume,

                "rank": index,

                "observedAt": _utc_now(),
            })

        return {
            "status": "success" if events else "success_empty",
            "trends": formatted,
        }

    except HTTPException:
        raise

    except Exception as e:

        logger.error(
            "x_trends_failed",
            extra={
                "error": str(e),
            },
        )

        raise HTTPException(
            status_code=503,
            detail=(
                f"X trends unavailable: {e}"
            ),
        )


# ─────────────────────────────────────────────────────────────────────────────
# Tweets
# ─────────────────────────────────────────────────────────────────────────────

async def _refresh_x_graphql_endpoints() -> bool:
    """Resolve current SearchTimeline/UserByScreenName GraphQL queryIds from X main.js on 404."""
    global _last_gql_refresh_at
    now = time.monotonic()
    if now - _last_gql_refresh_at < 300.0:
        return False
    _last_gql_refresh_at = now
    slots = _ensure_x_slots()
    if not slots:
        return False
    slot = slots[0]
    client = _get_slot_client(slot)
    try:
        hdrs = {
            "User-Agent": client._user_agent,
            "Cookie": f"auth_token={slot.auth_token}; ct0={slot.ct0}",
        }
        r = await client.http.get("https://x.com/home", headers=hdrs, follow_redirects=True)
        js_urls = re.findall(
            r"https://abs\.twimg\.com/responsive-web/client-web(?:-legacy)?/[^\s\"'<>]*main\.[^\s\"'<>]+\.js",
            r.text,
        )
        updated = False
        for u in js_urls[:3]:
            rj = await client.http.get(u)
            m_search = re.search(r'queryId:"([A-Za-z0-9_-]+)",operationName:"SearchTimeline"', rj.text)
            if m_search:
                twikit_gql.Endpoint.SEARCH_TIMELINE = (
                    f"https://x.com/i/api/graphql/{m_search.group(1)}/SearchTimeline"
                )
                updated = True
            m_user = re.search(r'queryId:"([A-Za-z0-9_-]+)",operationName:"UserByScreenName"', rj.text)
            if m_user:
                twikit_gql.Endpoint.USER_BY_SCREEN_NAME = (
                    f"https://x.com/i/api/graphql/{m_user.group(1)}/UserByScreenName"
                )
            if updated:
                logger.info("x_graphql_query_id_refreshed", extra={"search": m_search.group(1)})
                return True
    except Exception as exc:
        logger.warning("x_graphql_refresh_failed", extra={"error": str(exc)})
    return False


# ─────────────────────────────────────────────────────────────────────────────
# TwitterAPI.io Provider (Key-Based / Zero X Cookies)
# ─────────────────────────────────────────────────────────────────────────────


def _adapt_twitterapi_io_user(author: dict | None) -> SimpleNamespace | None:
    if not isinstance(author, dict) or not author:
        return None
    pinned = author.get("pinnedTweetIds")
    if not pinned and author.get("pinnedTweetId"):
        pinned = [str(author["pinnedTweetId"])]
    followers = author.get("followers") if author.get("followers") is not None else author.get("followersCount")
    following = author.get("following") if author.get("following") is not None else author.get("followingCount")
    statuses = author.get("statusesCount") if author.get("statusesCount") is not None else author.get("tweetsCount")
    verified = (
        author.get("isBlueVerified")
        if isinstance(author.get("isBlueVerified"), bool)
        else author.get("isVerified")
    )
    return SimpleNamespace(
        id=author.get("id") or author.get("userId"),
        screen_name=author.get("userName") or author.get("username") or author.get("screen_name"),
        name=author.get("name"),
        description=author.get("description"),
        location=author.get("location"),
        followers_count=followers,
        following_count=following,
        statuses_count=statuses,
        verified=verified,
        created_at=author.get("createdAt"),
        profile_image_url=author.get("profilePicture") or author.get("profileImageUrl"),
        url=author.get("url"),
        pinned_tweet_ids=pinned,
    )


def _adapt_twitterapi_io_tweet(raw: dict) -> SimpleNamespace:
    entities = raw.get("entities") if isinstance(raw.get("entities"), dict) else {}
    ext_entities = (
        raw.get("extendedEntities")
        or raw.get("extended_entities")
        or {}
    )
    if not isinstance(ext_entities, dict):
        ext_entities = {}

    quoted_raw = raw.get("quoted_tweet")
    quoted_obj = (
        _adapt_twitterapi_io_tweet(quoted_raw)
        if isinstance(quoted_raw, dict) and quoted_raw.get("id")
        else None
    )
    retweeted_raw = raw.get("retweeted_tweet")
    retweeted_obj = (
        _adapt_twitterapi_io_tweet(retweeted_raw)
        if isinstance(retweeted_raw, dict) and retweeted_raw.get("id")
        else None
    )

    legacy = {
        "in_reply_to_status_id_str": raw.get("inReplyToId") or raw.get("in_reply_to_status_id_str"),
        "in_reply_to_user_id_str": raw.get("inReplyToUserId") or raw.get("in_reply_to_user_id_str"),
        "conversation_id_str": raw.get("conversationId") or raw.get("conversation_id_str"),
        "entities": entities,
        "extended_entities": ext_entities,
    }
    return SimpleNamespace(
        id=raw.get("id"),
        text=raw.get("text") or raw.get("fullText") or "",
        full_text=raw.get("fullText") or raw.get("text") or "",
        lang=raw.get("lang"),
        created_at=raw.get("createdAt"),
        favorite_count=raw.get("likeCount"),
        reply_count=raw.get("replyCount"),
        retweet_count=raw.get("retweetCount"),
        quote_count=raw.get("quoteCount"),
        bookmark_count=raw.get("bookmarkCount"),
        view_count=raw.get("viewCount"),
        impression_count=raw.get("impressionCount"),
        possibly_sensitive=raw.get("possiblySensitive"),
        conversation_id=raw.get("conversationId"),
        user=_adapt_twitterapi_io_user(raw.get("author")),
        quoted_tweet=quoted_obj,
        retweeted_tweet=retweeted_obj,
        _data={
            "entities": entities,
            "extended_entities": ext_entities,
            "legacy": legacy,
        },
    )


async def _twitterapi_io_get(path: str, params: dict) -> dict:
    global _twitterapi_cursor
    slots = _ensure_twitterapi_slots()
    if not slots:
        raise ValueError("No TWITTERAPI_IO_KEY configured")

    now = time.monotonic()
    for slot in slots:
        if slot.cooldown_until <= now:
            slot.exhausted = False

    n = len(slots)
    rotated = [slots[(_twitterapi_cursor + i) % n] for i in range(n)]
    ready = [s for s in rotated if not s.exhausted and s.cooldown_until <= now]
    if not ready:
        soonest = min(rotated, key=lambda s: s.cooldown_until)
        rem = max(0, round(soonest.cooldown_until - now))
        raise RuntimeError(
            f"All {n} TwitterAPI.io key(s) unavailable ({soonest.cooldown_reason or f'cooldown {rem}s'})"
        )

    url = f"{TWITTERAPI_IO_BASE_URL}{path}"
    last_exc: Exception | None = None
    async with httpx.AsyncClient(timeout=30.0) as client:
        for slot in ready:
            _twitterapi_cursor = (slots.index(slot) + 1) % n
            try:
                async with slot.lock:
                    for attempt in range(2):
                        gap = _TWITTERAPI_IO_MIN_INTERVAL_S - (time.monotonic() - slot.last_request_at)
                        if gap > 0:
                            await asyncio.sleep(gap)
                        slot.last_request_at = time.monotonic()

                        resp = await client.get(
                            url,
                            params=params,
                            headers={"X-API-Key": slot.api_key, "Accept": "application/json"},
                        )
                        if resp.status_code == 429:
                            if attempt == 0 and len(ready) == 1:
                                await asyncio.sleep(5.8)
                                continue
                            slot.cooldown_until = time.monotonic() + 30.0
                            slot.cooldown_reason = f"[{slot.label}] 429 rate-limit"
                            slot.requests_err += 1
                            last_exc = RuntimeError(slot.cooldown_reason)
                            break
                        if resp.status_code in (401, 402, 403):
                            msg = resp.text[:160].strip() or f"HTTP {resp.status_code}"
                            slot.exhausted = True
                            slot.cooldown_until = time.monotonic() + 1800.0
                            slot.cooldown_reason = f"[{slot.label}] key rejected/out-of-credits ({msg})"
                            slot.requests_err += 1
                            logger.warning("twitterapi_io_key_exhausted", extra={"slot": slot.label, "status": resp.status_code})
                            last_exc = RuntimeError(slot.cooldown_reason)
                            break
                        resp.raise_for_status()
                        payload = resp.json()
                        if isinstance(payload, dict) and str(payload.get("status", "")).lower() == "error":
                            msg = str(payload.get("msg") or payload.get("message") or "TwitterAPI.io error")
                            if "credit" in msg.lower() or "balance" in msg.lower() or "unauthorized" in msg.lower():
                                slot.exhausted = True
                                slot.cooldown_until = time.monotonic() + 1800.0
                                slot.cooldown_reason = f"[{slot.label}] {msg[:140]}"
                                slot.requests_err += 1
                                last_exc = RuntimeError(slot.cooldown_reason)
                                break
                            raise RuntimeError(msg)
                        slot.requests_ok += 1
                        slot.cooldown_reason = ""
                        slot.exhausted = False
                        return payload if isinstance(payload, dict) else {}
            except httpx.HTTPError as exc:
                slot.requests_err += 1
                slot.cooldown_reason = f"[{slot.label}] {type(exc).__name__}"
                last_exc = exc

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("TwitterAPI.io request failed")


def _with_recent_since(keyword: str) -> str:
    """Constrain X search queries to recent tweets unless caller set since:."""
    clean = str(keyword or "").strip()
    if not clean or re.search(r"\bsince:\d{4}-\d{2}-\d{2}\b", clean, re.IGNORECASE):
        return clean
    window_days = min(7, get_scrape_max_age_days())
    since_date = (datetime.now(timezone.utc) - timedelta(days=window_days)).strftime("%Y-%m-%d")
    return f"{clean} since:{since_date}"


async def _fetch_twitterapi_io_tweets(keyword: str, limit: int) -> dict:
    raw_primary: list[dict] = []
    cursor: str | None = None
    pages_fetched = 0
    max_pages = max(1, (limit + 19) // 20)
    has_more = False
    scoped_query = _with_recent_since(keyword)

    while len(raw_primary) < limit and pages_fetched < max_pages:
        params: dict[str, str] = {
            "query": scoped_query,
            "queryType": "Latest",
        }
        if cursor:
            params["cursor"] = cursor
        data = await _twitterapi_io_get("/twitter/tweet/advanced_search", params)
        pages_fetched += 1
        batch = data.get("tweets") if isinstance(data.get("tweets"), list) else []
        if not batch:
            has_more = False
            break
        raw_primary.extend(t for t in batch if isinstance(t, dict))
        has_more = bool(data.get("has_next_page"))
        next_cursor = data.get("next_cursor")
        if not has_more or not next_cursor or len(raw_primary) >= limit:
            break
        cursor = str(next_cursor)

    raw_primary = raw_primary[:limit]
    formatted: list[dict] = []
    referenced_events: list[dict] = []
    seen_ref_ids: set[str] = set()

    for raw in raw_primary:
        adapted = _adapt_twitterapi_io_tweet(raw)
        formatted.append(_normalize_tweet(adapted, keyword, "twitterapi_io_search"))
        for nested_key in ("quoted_tweet", "retweeted_tweet"):
            nested_raw = raw.get(nested_key)
            if not isinstance(nested_raw, dict) or not nested_raw.get("id"):
                continue
            nid = str(nested_raw["id"])
            if nid in seen_ref_ids:
                continue
            seen_ref_ids.add(nid)
            referenced_events.append(
                _normalize_tweet(_adapt_twitterapi_io_tweet(nested_raw), keyword, "relationship_resolution")
            )

    events: list[dict] = []
    seen_event_ids: set[str] = set()
    for ev in formatted + referenced_events:
        eid = ev.get("eventId")
        if eid:
            if eid in seen_event_ids:
                continue
            seen_event_ids.add(eid)
        events.append(ev)

    events = filter_recent_events(events)
    primary_ids = {ev.get("eventId") for ev in formatted if ev.get("eventId")}
    relationship_count = sum(1 for ev in events if ev.get("eventId") not in primary_ids)

    return {
        "status": "success" if events else "success_empty",
        "events": events,
        "pagination": {
            "requestedLimit": limit,
            "primaryResultsReturned": len(formatted),
            "relationshipRecordsCollected": relationship_count,
            "recordsCollected": len(events),
            "pagesFetched": max(1, pages_fetched),
            "hasMore": has_more or len(formatted) >= limit,
            "stoppedBecause": (
                "limit_reached"
                if len(formatted) >= limit
                else "no_more_results"
            ),
        },
    }


async def _fetch_twitterapi_io_author(clean_handle: str) -> dict:
    payload = await _twitterapi_io_get("/twitter/user/info", {"userName": clean_handle})
    user_data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    user = _adapt_twitterapi_io_user(user_data)
    if not user or user.id is None:
        raise ValueError(f"TwitterAPI.io returned no user for @{clean_handle}")
    return _build_x_author_profile_payload(user)


_x_search_cache: dict[tuple[str, int], tuple[float, dict]] = {}
_X_SEARCH_CACHE_MAX = 200


def _syndication_token(tweet_id: str) -> str:
    val = (int(tweet_id) / 1e15) * math.pi
    base36_digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    int_part = int(val)
    frac = val - int_part
    out = ""
    while int_part > 0:
        out = base36_digits[int_part % 36] + out
        int_part //= 36
    out = out or "0"
    frac_chars = []
    for _ in range(12):
        frac *= 36
        d = int(frac)
        frac_chars.append(base36_digits[d])
        frac -= d
    return (out + "".join(frac_chars)).replace("0", "") or "x"


_STATUS_URL_RE = re.compile(
    r"https?://(?:www\.|mobile\.)?(?:x|twitter)\.com/[A-Za-z0-9_]{1,25}/status/(\d{10,22})",
    re.IGNORECASE,
)


def extract_tweet_ids_from_events(events: list[dict] | None, max_ids: int = 12) -> list[str]:
    """Extract unique numeric X/Twitter status IDs embedded in event URLs or text."""
    if not events or max_ids <= 0:
        return []
    found: list[str] = []
    seen: set[str] = set()

    def _scan_str(s: object) -> None:
        if not isinstance(s, str) or "status/" not in s:
            return
        for m in _STATUS_URL_RE.finditer(s):
            tid = m.group(1)
            if tid not in seen:
                seen.add(tid)
                found.append(tid)
                if len(found) >= max_ids:
                    return

    for ev in events:
        if not isinstance(ev, dict):
            continue
        urls = ev.get("urls") or ((ev.get("entities") or {}).get("urls") if isinstance(ev.get("entities"), dict) else [])
        if isinstance(urls, list):
            for u in urls:
                if isinstance(u, str):
                    _scan_str(u)
                elif isinstance(u, dict):
                    _scan_str(u.get("resolved") or u.get("url") or u.get("raw"))
                if len(found) >= max_ids:
                    return found
        content = ev.get("content") if isinstance(ev.get("content"), dict) else {}
        _scan_str(content.get("text"))
        if len(found) >= max_ids:
            return found
        _scan_str(content.get("title"))
        if len(found) >= max_ids:
            return found
    return found


async def _fetch_syndication_tweet_async(tweet_id: str) -> SimpleNamespace | None:
    """Hydrate referenced or embedded tweets unauthenticated to avoid burning X session quota."""
    clean_id = str(tweet_id or "").strip()
    if clean_id.startswith("x:"):
        clean_id = clean_id[2:]
    if not clean_id.isdigit():
        return None
    token = _syndication_token(clean_id)
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                "https://cdn.syndication.twimg.com/tweet-result",
                params={"id": clean_id, "lang": "en", "token": token},
            )
            if resp.status_code != 200:
                return None
            raw = resp.json()
            if not isinstance(raw, dict) or not raw.get("id_str"):
                return None
            user_raw = raw.get("user") if isinstance(raw.get("user"), dict) else {}
            entities = raw.get("entities") if isinstance(raw.get("entities"), dict) else {}
            url_objs = [
                u.get("expanded_url") or u.get("url")
                for u in (entities.get("urls") or [])
                if isinstance(u, dict) and (u.get("expanded_url") or u.get("url"))
            ]
            hashtags = [
                h.get("text")
                for h in (entities.get("hashtags") or [])
                if isinstance(h, dict) and h.get("text")
            ]
            return SimpleNamespace(
                id=raw.get("id_str"),
                text=raw.get("text") or "",
                full_text=raw.get("text") or "",
                created_at=raw.get("created_at"),
                created_at_datetime=None,
                favorite_count=raw.get("favorite_count"),
                retweet_count=raw.get("retweet_count"),
                reply_count=raw.get("conversation_count"),
                quote_count=None,
                bookmark_count=None,
                view_count=None,
                lang=raw.get("lang"),
                hashtags=hashtags,
                media=None,
                urls=url_objs,
                user=_adapt_twitterapi_io_user({
                    "id": user_raw.get("id_str"),
                    "userName": user_raw.get("screen_name"),
                    "name": user_raw.get("name"),
                    "description": user_raw.get("description"),
                    "location": user_raw.get("location"),
                    "followers": user_raw.get("followers_count"),
                    "following": user_raw.get("friends_count"),
                    "createdAt": user_raw.get("created_at"),
                    "isBlueVerified": user_raw.get("is_blue_verified"),
                    "verified": user_raw.get("verified"),
                    "profilePicture": user_raw.get("profile_image_url_https"),
                }) if user_raw else None,
                in_reply_to=None,
                in_reply_to_user_id=None,
                quote=None,
                quoted_tweet=None,
                retweeted_tweet=None,
                possibly_sensitive=raw.get("possibly_sensitive"),
                _data={},
            )
    except Exception:
        return None


async def hydrate_syndication_tweets(
    tweet_ids: list[str],
    keyword: str,
    limit: int = 12,
) -> dict:
    """
    Hydrate a list of X tweet IDs harvested from cross-platform embeds using the free
    cookie-free cdn.syndication.twimg.com endpoint.
    """
    clean_ids: list[str] = []
    seen_in: set[str] = set()
    for raw_id in tweet_ids or []:
        tid = str(raw_id or "").strip()
        if tid.startswith("x:"):
            tid = tid[2:]
        if tid.isdigit() and tid not in seen_in:
            seen_in.add(tid)
            clean_ids.append(tid)
            if len(clean_ids) >= max(1, min(int(limit or 12), 30)):
                break

    if not clean_ids:
        return {
            "status": "success_empty",
            "events": [],
            "authorProfiles": [],
            "pagination": {
                "requestedLimit": limit,
                "primaryResultsReturned": 0,
                "relationshipRecordsCollected": 0,
                "recordsCollected": 0,
                "pagesFetched": 0,
                "hasMore": False,
                "stoppedBecause": "no_more_results",
            },
        }

    sem = asyncio.Semaphore(4)

    async def _fetch_one(tid: str):
        async with sem:
            return await _fetch_syndication_tweet_async(tid)

    tweets = await asyncio.gather(*[_fetch_one(tid) for tid in clean_ids], return_exceptions=True)

    raw_events: list[dict] = []
    profiles_by_id: dict[str, dict] = {}
    for tweet_ns in tweets:
        if isinstance(tweet_ns, Exception) or tweet_ns is None:
            continue
        ev = _normalize_tweet(tweet_ns, keyword or "India", "syndication_harvest")
        raw_events.append(ev)
        user_obj = getattr(tweet_ns, "user", None)
        if user_obj is not None and getattr(user_obj, "id", None):
            prof_payload = _build_x_author_profile_payload(user_obj)
            prof_list = prof_payload.get("authorProfiles") if isinstance(prof_payload, dict) else None
            prof = prof_list[0] if isinstance(prof_list, list) and prof_list else None
            aid = prof.get("authorId") if isinstance(prof, dict) else None
            if aid and aid not in profiles_by_id:
                profiles_by_id[aid] = prof

    events = filter_recent_events(raw_events)
    active_author_ids = {
        ev.get("author", {}).get("authorId")
        for ev in events
        if isinstance(ev.get("author"), dict) and ev["author"].get("authorId")
    }
    author_profiles = [p for aid, p in profiles_by_id.items() if aid in active_author_ids]

    return {
        "status": "success" if events else "success_empty",
        "events": events,
        "authorProfiles": author_profiles,
        "pagination": {
            "requestedLimit": limit,
            "primaryResultsReturned": len(events),
            "relationshipRecordsCollected": 0,
            "recordsCollected": len(events),
            "pagesFetched": len(clean_ids),
            "hasMore": False,
            "stoppedBecause": "no_more_results",
        },
    }


async def fetch_x_tweets(
    keyword: str,
    limit: int = 30,
) -> dict:
    """
    Fetch and normalize real X tweets.

    Returns:

        {
            "status": "success",
            "events": [...],
            "pagination": {...}
        }

    The response intentionally contains no legacy `data`
    or `referenced_posts` fields.
    """

    try:

        if not keyword or not keyword.strip():

            raise ValueError(
                "X tweet search keyword cannot be empty"
            )

        limit = int(limit)

        if limit < 1:

            raise ValueError(
                "X tweet search limit must be >= 1"
            )

        cache_key = (keyword.strip().casefold(), limit)
        if X_SEARCH_CACHE_TTL_S > 0:
            cached = _x_search_cache.get(cache_key)
            if cached and (time.monotonic() - cached[0]) < X_SEARCH_CACHE_TTL_S:
                return copy.deepcopy(cached[1])

        backend = _resolve_x_backend()
        if backend == "twitterapi_io":
            try:
                res_payload = await _fetch_twitterapi_io_tweets(keyword, limit)
                if X_SEARCH_CACHE_TTL_S > 0:
                    if len(_x_search_cache) >= _X_SEARCH_CACHE_MAX:
                        _x_search_cache.pop(next(iter(_x_search_cache)), None)
                    _x_search_cache[cache_key] = (time.monotonic(), copy.deepcopy(res_payload))
                return res_payload
            except Exception as api_exc:
                if X_PROVIDER == "auto" and _ensure_x_slots():
                    logger.warning(
                        "x_auto_failover_to_twikit",
                        extra={"keyword": keyword, "reason": str(api_exc)[:180]},
                    )
                else:
                    raise

        async def _search_with_retry(q: str):
            for attempt in range(2):
                try:
                    return await _run_with_x_rotation(
                        "search_tweet",
                        lambda client, _slot: client.search_tweet(
                            q,
                            product="Latest",
                            count=limit,
                        ),
                        enforce_spacing=True,
                    )
                except TwikitNotFound:
                    if attempt == 0:
                        await _refresh_x_graphql_endpoints()
                        await asyncio.sleep(0.8)
                        continue
                    raise

        tweets = await _search_with_retry(_with_recent_since(keyword))

        if tweets is None:

            raise ValueError(
                "X tweet client returned None"
            )

        # Twikit normally returns a list-like object.
        try:

            tweets = list(tweets)

        except TypeError as exc:

            raise ValueError(
                "X tweet client returned "
                "a non-iterable response"
            ) from exc

        formatted = []

        referenced_tweets_to_fetch = set()

        # ────────────────────────────────────────────────────────────────
        # Primary tweets
        # ────────────────────────────────────────────────────────────────

        for tweet in tweets:

            event = _normalize_tweet(
                tweet,
                keyword,
                "keyword_search",
            )

            formatted.append(event)

            relationships = _extract_relationships(
                tweet
            )

            if relationships["replyToId"]:

                referenced_tweets_to_fetch.add(
                    relationships["replyToId"]
                )

            if relationships["quoteOfId"]:

                referenced_tweets_to_fetch.add(
                    relationships["quoteOfId"]
                )

            if relationships["forwardOfId"]:

                referenced_tweets_to_fetch.add(
                    relationships["forwardOfId"]
                )

        # ────────────────────────────────────────────────────────────────
        # Relationship resolution (unauthenticated syndication so Twikit quota stays safe)
        # ────────────────────────────────────────────────────────────────

        referenced_events = []

        for tweet_id in list(
            referenced_tweets_to_fetch
        )[:2]:

            try:
                ref_t = await _fetch_syndication_tweet_async(str(tweet_id))
                if not ref_t:
                    continue

                referenced_events.append(
                    _normalize_tweet(
                        ref_t,
                        keyword,
                        "relationship_resolution",
                    )
                )

            except Exception as e:

                # Relationship failure must not invalidate
                # an already-collected primary tweet.
                logger.debug(
                    "x_relationship_resolution_failed",
                    extra={
                        "tweet_id": tweet_id,
                        "error": str(e),
                    },
                )

        # ────────────────────────────────────────────────────────────────
        # Combine events
        # ────────────────────────────────────────────────────────────────

        events = []

        seen_event_ids = set()

        for event in (
            formatted + referenced_events
        ):

            event_id = event.get(
                "eventId"
            )

            if event_id:

                if event_id in seen_event_ids:
                    continue

                seen_event_ids.add(
                    event_id
                )

            events.append(event)

        events = filter_recent_events(events)

        # Count actual relationship events that survived deduplication & recency filter.
        primary_ids = {
            event.get("eventId")
            for event in formatted
            if event.get("eventId")
        }

        relationship_count = sum(
            1
            for event in events
            if (
                event.get("eventId")
                not in primary_ids
            )
        )

        # ────────────────────────────────────────────────────────────────
        # Platform-level response
        # ────────────────────────────────────────────────────────────────

        res_payload = {
            "status": "success" if events else "success_empty",

            "events": events,

            "pagination": {
                "requestedLimit": limit,

                "primaryResultsReturned": (
                    len(formatted)
                ),

                "relationshipRecordsCollected": (
                    relationship_count
                ),

                "recordsCollected": len(events),

                "pagesFetched": 1,

                "hasMore": (
                    len(formatted) >= limit
                ),

                "stoppedBecause": (
                    "limit_reached"
                    if len(formatted) >= limit
                    else "no_more_results"
                ),
            },
        }
        if X_SEARCH_CACHE_TTL_S > 0:
            if len(_x_search_cache) >= _X_SEARCH_CACHE_MAX:
                _x_search_cache.pop(next(iter(_x_search_cache)), None)
            _x_search_cache[cache_key] = (time.monotonic(), copy.deepcopy(res_payload))
        return res_payload

    except HTTPException:
        raise

    except Exception as e:

        logger.error(
            "x_tweets_failed",
            extra={
                "keyword": keyword,
                "limit": limit,
                "error": str(e),
            },
        )

        raise HTTPException(
            status_code=503,
            detail=f"X API unavailable: {e}",
        )


# ─────────────────────────────────────────────────────────────────────────────
# Author
# ─────────────────────────────────────────────────────────────────────────────

_X_AUTHOR_CACHE_TTL_S = 21600.0  # 6 hours
_X_AUTHOR_CACHE_MAX = 1000
_x_author_cache: dict[str, tuple[float, dict]] = {}


def _build_x_author_profile_payload(user) -> dict:
    from app.processing.schema import parse_twitter_date

    bio = getattr(user, "description", None)
    bio = str(bio).strip() if bio else None
    location = getattr(user, "location", None)
    location = str(location).strip() if location else None

    pinned = None
    pinned_ids = getattr(user, "pinned_tweet_ids", None)
    if pinned_ids:
        pinned = str(pinned_ids[0])

    follower_count = _optional_int(getattr(user, "followers_count", None))
    verified = _optional_bool(getattr(user, "verified", None))
    created_at = getattr(user, "created_at", None)
    account_created = parse_twitter_date(created_at) if created_at else None

    profile = {
        "authorId": _x_id(user.id),
        "platform": "x",
        "authorHandle": getattr(user, "screen_name", None),
        "authorName": getattr(user, "name", None),
        "authorBio": bio,
        "authorLocation": location,
        "createdAt": account_created,
        "followerCount": follower_count,
        "verified": verified,
        "profileImageUrl": getattr(user, "profile_image_url", None),
        "observedAt": _utc_now(),
        "platformData": {
            "pinnedTweetId": pinned,
            "url": (
                str(getattr(user, "url")).strip()
                if getattr(user, "url", None)
                else None
            ),
            "followingCount": _optional_int(getattr(user, "following_count", None)),
            "tweetCount": _optional_int(getattr(user, "statuses_count", None)),
        },
    }

    return {
        "schemaVersion": SCHEMA_VERSION,
        "platforms": {
            "x": {
                "status": "success",
                "pagination": {
                    "requestedLimit": 1,
                    "primaryResultsReturned": 1,
                    "relationshipRecordsCollected": 0,
                    "recordsCollected": 0,
                    "pagesFetched": 1,
                    "hasMore": False,
                    "stoppedBecause": "no_more_results",
                },
            }
        },
        "events": [],
        "authorProfiles": [profile],
        "communities": [],
        "quality": {
            "recordsCollected": 0,
            "warnings": [],
            "errors": [],
        },
    }


async def fetch_x_author(
    handle: str,
) -> dict:
    """
    Fetch a real X user profile (6h in-memory cache to conserve account/API quota).

    No mock fallback.
    """
    clean_handle = str(handle or "").lstrip("@").strip().lower()
    cached = _x_author_cache.get(clean_handle)
    if cached and (time.monotonic() - cached[0]) < _X_AUTHOR_CACHE_TTL_S:
        return cached[1]

    try:
        if _resolve_x_backend() == "twitterapi_io":
            try:
                payload = await _fetch_twitterapi_io_author(clean_handle)
            except Exception as api_exc:
                if X_PROVIDER == "auto" and _ensure_x_slots():
                    logger.warning(
                        "x_author_auto_failover_to_twikit",
                        extra={"handle": clean_handle, "reason": str(api_exc)[:180]},
                    )
                    user = await _run_with_x_rotation(
                        "get_user_by_screen_name",
                        lambda client, _slot: client.get_user_by_screen_name(handle),
                        enforce_spacing=True,
                    )
                    payload = _build_x_author_profile_payload(user)
                else:
                    raise
        else:
            user = await _run_with_x_rotation(
                "get_user_by_screen_name",
                lambda client, _slot: client.get_user_by_screen_name(handle),
                enforce_spacing=True,
            )
            payload = _build_x_author_profile_payload(user)

        if len(_x_author_cache) >= _X_AUTHOR_CACHE_MAX:
            _x_author_cache.pop(next(iter(_x_author_cache)), None)
        if clean_handle:
            _x_author_cache[clean_handle] = (time.monotonic(), payload)
        return payload

    except HTTPException:
        raise

    except Exception as e:

        logger.error(
            "x_author_failed",
            extra={
                "handle": handle,
                "error": str(e),
            },
        )

        raise HTTPException(
            status_code=503,
            detail=(
                f"X author lookup unavailable: {e}"
            ),
        )

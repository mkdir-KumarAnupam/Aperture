"""
Shared text-processing utilities for Aperture.

Responsibilities:
- Language detection.
- Text normalization for fingerprints.
- Content fingerprinting.
- Hashtag extraction.
- Mention extraction.
- URL extraction.
- Generic keyword matching.
- Optional local raw-data debugging dumps.

This module contains platform-independent extraction logic.

It does NOT:
- infer demographics.
- classify trends.
- resolve URLs over the network.
- modify canonical source text.
"""

import hashlib
import html
import json
import os
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from langdetect import LangDetectException, detect_langs

from app.config import logger


# ============================================================================
# LANGUAGE DETECTION
# ============================================================================

def detect_language(text: str) -> dict:
    """
    Detect the most likely language while preserving detector confidence.

    Returns:
        {
            "lang": "en",
            "confidence": 0.86
        }

    If detection fails:
        {
            "lang": "unknown",
            "confidence": 0.0
        }

    This function does not modify the supplied text.
    """

    if not isinstance(
        text,
        str,
    ) or not text.strip():

        return {
            "lang": "unknown",
            "confidence": 0.0,
        }

    try:

        languages = detect_langs(
            text
        )

        if languages:

            result = languages[0]

            return {
                "lang": result.lang,
                "confidence": round(
                    float(result.prob),
                    2,
                ),
            }

    except LangDetectException:
        pass

    except Exception as exc:

        logger.debug(
            "language_detection_failed",
            extra={
                "error": str(exc),
            },
        )

    return {
        "lang": "unknown",
        "confidence": 0.0,
    }


# ============================================================================
# TEXT NORMALIZATION / FINGERPRINTING
# ============================================================================

def normalize_text_for_fingerprint(
    text: str,
) -> str:
    """
    Normalize text only for fingerprint generation.

    The canonical event's original text must remain untouched.

    Normalization:
    - Decode HTML entities.
    - Collapse repeated whitespace.
    - Strip surrounding whitespace.
    """

    if not isinstance(
        text,
        str,
    ):
        return ""

    # Decode entities such as:
    # &amp; -> &
    # &lt;  -> <
    # &gt;  -> >
    # &#39; -> '
    text = html.unescape(
        text
    )

    # Normalize whitespace.
    text = re.sub(
        r"\s+",
        " ",
        text,
    )

    return text.strip()


def fingerprint_text(
    text: str,
):
    """
    Generate a deterministic SHA-256 content fingerprint.

    Returns:
        SHA-256 hex string when content exists.
        None when content is unavailable/empty.

    Important:
    This is content identity, not event identity.

    eventId/platformPostId identify the source event.
    contentFingerprint identifies normalized content.
    """

    normalized = normalize_text_for_fingerprint(
        text
    )

    if not normalized:
        return None

    return hashlib.sha256(
        normalized.encode(
            "utf-8"
        )
    ).hexdigest()


# ============================================================================
# HASHTAGS
# ============================================================================

_HASHTAG_RE = re.compile(
    r"(?<![\w#])"
    r"#("
    r"[^\W\d_]"
    r"[\w-]*"
    r")",
    re.UNICODE,
)


def extract_hashtags(
    text: str,
) -> list[str]:
    """
    Extract hashtags from text.

    Returns:
        Hashtags WITHOUT the leading '#'.

    Example:
        "#GaneshChaturthi #India"
        ->
        ["GaneshChaturthi", "India"]

    Ordering:
        Deterministic, preserving first occurrence.

    Deduplication:
        Case-insensitive.
    """

    if not isinstance(
        text,
        str,
    ) or not text:

        return []

    text = html.unescape(
        text
    )

    seen = set()
    result = []

    for match in _HASHTAG_RE.finditer(
        text
    ):

        hashtag = match.group(
            1
        ).strip()

        if not hashtag:
            continue

        key = hashtag.casefold()

        if key in seen:
            continue

        seen.add(
            key
        )

        result.append(
            hashtag
        )

    return result


# ============================================================================
# MENTIONS
# ============================================================================

_MENTION_RE = re.compile(
    r"(?<![\w@])"
    r"@([A-Za-z0-9_]+)"
)


def extract_mentions(
    text: str,
) -> list[str]:
    """
    Extract conventional @mentions.

    Returns:
        Mentions WITHOUT the leading '@'.

    Example:
        "@elonmusk @reddit"
        ->
        ["elonmusk", "reddit"]

    Ordering:
        Deterministic, preserving first occurrence.

    Deduplication:
        Case-insensitive.
    """

    if not isinstance(
        text,
        str,
    ) or not text:

        return []

    text = html.unescape(
        text
    )

    seen = set()
    result = []

    for match in _MENTION_RE.finditer(
        text
    ):

        mention = match.group(
            1
        ).strip()

        if not mention:
            continue

        key = mention.casefold()

        if key in seen:
            continue

        seen.add(
            key
        )

        result.append(
            mention
        )

    return result


# ============================================================================
# URL EXTRACTION
# ============================================================================

_MARKDOWN_URL_RE = re.compile(
    r"\]\("
    r"(https?://[^\s)]+|www\.[^\s)]+)"
    r"\)",
    re.IGNORECASE,
)

_PLAIN_URL_RE = re.compile(
    r"(?<![\]\(])"
    r"(?:https?://|www\.)"
    r"[^\s<>\[\]()\"]+",
    re.IGNORECASE,
)

_TRAILING_URL_PUNCTUATION = re.compile(
    r"[\)\]\.,;:!?'\"]+$"
)


def _clean_url(
    url: str,
) -> str:
    """
    Remove punctuation accidentally captured after a URL.

    Does not resolve or otherwise transform the URL.
    """

    if not isinstance(
        url,
        str,
    ):
        return ""

    url = url.strip()

    url = _TRAILING_URL_PUNCTUATION.sub(
        "",
        url,
    )

    return url


def extract_urls(
    text: str,
) -> list[dict]:
    """
    Extract URLs from text.

    Important:
    - No network requests.
    - No URL resolution.
    - `raw` preserves the source URL.
    - `resolved` remains None.
    - `domain` is derived locally when possible.
    - `resolutionStatus` is "unresolved".

    Example:
        "Visit https://example.com"

    Returns:
        [
            {
                "raw": "https://example.com",
                "resolved": None,
                "domain": "example.com",
                "resolutionStatus": "unresolved"
            }
        ]
    """

    if not isinstance(
        text,
        str,
    ) or not text:

        return []

    text = html.unescape(
        text
    )

    candidates = []

    # Markdown URLs.
    candidates.extend(
        _MARKDOWN_URL_RE.findall(
            text
        )
    )

    # Plain URLs.
    candidates.extend(
        _PLAIN_URL_RE.findall(
            text
        )
    )

    result = []
    seen = set()

    for candidate in candidates:

        raw_url = _clean_url(
            candidate
        )

        if not raw_url:
            continue

        # Used only for parsing.
        parse_url = raw_url

        if raw_url.lower().startswith(
            "www."
        ):
            parse_url = (
                "http://"
                + raw_url
            )

        try:

            parsed = urlparse(
                parse_url
            )

        except Exception:

            continue

        if parsed.scheme not in {
            "http",
            "https",
        }:
            continue

        if not parsed.netloc:
            continue

        domain = (
            parsed.netloc
            .lower()
            or None
        )

        # Strip username/password from domain representation.
        if "@" in domain:
            domain = domain.rsplit(
                "@",
                1,
            )[-1]

        # Preserve first occurrence.
        key = raw_url.casefold()

        if key in seen:
            continue

        seen.add(
            key
        )

        result.append(
            {
                "raw": raw_url,
                "resolved": None,
                "domain": domain,
                "resolutionStatus": "unresolved",
            }
        )

    return result


# ============================================================================
# KEYWORD MATCHING
# ============================================================================

def has_keyword(
    text: str,
    keyword: str,
) -> bool:
    """
    Word-boundary-aware keyword matching.

    This is a generic helper.

    It must NOT be used for:
    - demographic inference.
    - trend classification.
    - inferred user attributes.

    Those operations belong outside the raw collection layer.
    """

    if not isinstance(
        text,
        str,
    ):
        return False

    if not isinstance(
        keyword,
        str,
    ):
        return False

    if not text or not keyword:
        return False

    return bool(
        re.search(
            rf"\b{re.escape(keyword)}\b",
            text,
            flags=re.IGNORECASE,
        )
    )


# ============================================================================
# RECENCY FILTERING
# ============================================================================

def get_scrape_max_age_days() -> int:
    """Maximum age (in days) allowed for scraped live trend events."""
    raw = os.getenv("SCRAPE_MAX_AGE_DAYS", "14").strip()
    try:
        return max(1, min(90, int(raw)))
    except ValueError:
        return 14


DEFAULT_SCRAPE_MAX_AGE_DAYS = get_scrape_max_age_days()


def recent_cutoff_dt(max_age_days: int | None = None) -> datetime:
    """UTC datetime representing the oldest acceptable publication timestamp."""
    days = get_scrape_max_age_days() if max_age_days is None else max(1, int(max_age_days))
    return datetime.now(timezone.utc) - timedelta(days=days)


def recent_cutoff_iso(max_age_days: int | None = None) -> str:
    """UTC RFC3339 cutoff string for upstream search APIs (e.g. YouTube publishedAfter)."""
    return recent_cutoff_dt(max_age_days).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_event_datetime(value: str | None) -> datetime | None:
    """Parse an ISO-8601 timestamp into UTC-aware datetime, returning None if invalid."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def is_recent_timestamp(
    value: str | None,
    max_age_days: int | None = None,
    *,
    allow_missing: bool = False,
) -> bool:
    """Return True if timestamp is within [now - max_age_days, now + 1 day]."""
    dt = parse_event_datetime(value)
    if dt is None:
        return allow_missing
    now = datetime.now(timezone.utc)
    if dt > now + timedelta(days=1):
        return False
    return dt >= recent_cutoff_dt(max_age_days)


def filter_recent_events(
    events: list[dict] | None,
    max_age_days: int | None = None,
    *,
    allow_missing: bool = False,
) -> list[dict]:
    """Filter normalized canonical events to exclude stale multi-month/multi-year posts."""
    if not events:
        return []
    days = get_scrape_max_age_days() if max_age_days is None else max(1, int(max_age_days))
    kept: list[dict] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        time_block = ev.get("time") or ev.get("timestamps")
        pub = time_block.get("publishedAt") if isinstance(time_block, dict) else ev.get("publishedAt")
        if is_recent_timestamp(pub, days, allow_missing=allow_missing):
            kept.append(ev)
    return kept


_ORDINAL_PREFIX_RE = re.compile(r"(?<=[A-Za-z])(?=\d+(?:st|nd|rd|th)(?=[A-Z]|$))")
_ORDINAL_BOUNDARY_RE = re.compile(r"(?<=\d)(?:st|nd|rd|th)(?=[A-Z])")
_CAMEL_BOUNDARY_RE = re.compile(
    r"(?<=[a-z0-9])(?=[A-Z])|(?<=[a-z])(?=[0-9])|(?<=[A-Z])(?=[A-Z][a-z])"
)
_HASHTAG_TRAILING_NOISE = frozenset({
    "live", "update", "updates", "today", "official", "news",
    "breaking", "trend", "trending", "alert",
})
_QUERY_FILLER_TOKENS = frozenset({
    "a", "an", "the", "to", "of", "in", "on", "for", "at", "by", "from", "with",
    "and", "or", "is", "are", "was", "were", "be", "has", "have",
    "ki", "ka", "ke", "se", "ko", "me", "mein", "par", "hai", "aur",
    "live", "update", "updates", "today", "official", "news", "breaking",
    "trend", "trending", "ratify", "day", "1st", "2nd", "3rd", "4th",
})


def expand_trend_search_queries(label: str) -> dict:
    """
    Expand CamelCase/underscore India trend hashtags into natural search phrases
    plus concise core fallback phrases for Reddit, Telegram, and YouTube.
    """
    raw = str(label or "").strip()
    if not raw:
        return {
            "xQuery": "",
            "spaced": "",
            "primaryPhrase": "",
            "fallbacks": [],
            "isCompoundHashtag": False,
        }

    is_hashtag = raw.startswith("#")
    body = raw.lstrip("#").replace("_", " ").replace("-", " ").strip() or raw
    body = _ORDINAL_PREFIX_RE.sub(" ", body)
    body = _ORDINAL_BOUNDARY_RE.sub(lambda m: m.group(0) + " ", body)
    spaced = _CAMEL_BOUNDARY_RE.sub(" ", body)
    spaced = re.sub(r"\s+", " ", spaced).strip() or body

    tokens = spaced.split()
    trimmed_tokens = list(tokens)
    while len(trimmed_tokens) >= 3 and trimmed_tokens[-1].lower() in _HASHTAG_TRAILING_NOISE:
        trimmed_tokens.pop()
    primary_phrase = " ".join(trimmed_tokens) if len(trimmed_tokens) >= 2 else spaced

    fallbacks: list[str] = []
    seen_cf: set[str] = {primary_phrase.casefold()}

    def _add_fb(candidate: str) -> None:
        clean = re.sub(r"\s+", " ", candidate).strip()
        if not clean:
            return
        cf = clean.casefold()
        if cf in seen_cf:
            return
        seen_cf.add(cf)
        fallbacks.append(clean)

    if spaced.casefold() != primary_phrase.casefold():
        _add_fb(spaced)

    meaningful = [
        tok for tok in trimmed_tokens
        if tok.lower() not in _QUERY_FILLER_TOKENS and len(tok) >= 2
    ]
    if len(meaningful) >= 3:
        _add_fb(f"{meaningful[0]} {' '.join(meaningful[-2:])}")
        _add_fb(" ".join(meaningful[-2:]))
        _add_fb(" ".join(meaningful[:2]))
    elif len(meaningful) == 2:
        cand = " ".join(meaningful)
        if cand.casefold() != primary_phrase.casefold():
            _add_fb(cand)

    return {
        "xQuery": raw,
        "spaced": spaced,
        "primaryPhrase": primary_phrase,
        "fallbacks": fallbacks[:4],
        "isCompoundHashtag": is_hashtag and len(tokens) >= 2,
    }


# ============================================================================
# RAW DEBUGGING DUMP
# ============================================================================

def dump_raw_data(
    prefix: str,
    data,
) -> None:
    """
    Write an optional local debugging snapshot.

    This file is NOT part of the canonical collection payload.

    Intended for local development/debugging only.
    """

    try:

        safe_prefix = re.sub(
            r"[^A-Za-z0-9_.-]+",
            "_",
            str(prefix),
        ).strip(
            "._"
        )

        if not safe_prefix:
            safe_prefix = "raw"

        directory = os.path.join(
            "data",
            "raw",
        )

        os.makedirs(
            directory,
            exist_ok=True,
        )

        timestamp = datetime.now(
            timezone.utc
        ).strftime(
            "%Y%m%dT%H%M%SZ"
        )

        filename = os.path.join(
            directory,
            f"{safe_prefix}_{timestamp}.json",
        )

        with open(
            filename,
            "w",
            encoding="utf-8",
        ) as file:

            json.dump(
                data,
                file,
                ensure_ascii=False,
                indent=2,
                default=str,
            )

    except Exception as exc:

        logger.warning(
            "dump_raw_data_failed",
            extra={
                "prefix": prefix,
                "error": str(exc),
            },
        )

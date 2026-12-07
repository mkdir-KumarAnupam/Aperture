"""
Telegram client / raw collection layer.

Production rules:
- Real Telegram data only.
- No mock/fake fallback data.
- Missing source fields remain None/null.
- Never invent media URLs, engagement metrics, author identities, or timestamps.
- Returns platform-level failure information instead of silently fabricating data.
"""

import asyncio
import datetime as dt_module
from html.parser import HTMLParser
import os
import re
import time
from urllib.parse import quote, urlparse

import httpx
from telethon import TelegramClient
from telethon.errors.rpcerrorlist import FloodWaitError
from telethon.tl.functions.channels import SearchPostsRequest
from telethon.tl.functions.contacts import SearchRequest as ContactsSearchRequest
from telethon.tl.types import (
    InputPeerChannel,
    InputPeerEmpty,
    Message,
    MessageMediaDocument,
    MessageMediaPhoto,
    Channel,
)

from app.config import (
    logger,
    TELEGRAM_API_ID,
    TELEGRAM_API_HASH,
)

from app.processing.text import (
    detect_language,
    extract_hashtags,
    extract_mentions,
    extract_urls,
    fingerprint_text,
    get_scrape_max_age_days,
    is_recent_timestamp,
)

from app.processing.schema import (
    make_canonical_event,
    parse_iso,
)


SESSION_FILE = "data/telegram_session"

SCHEMA_VERSION = "1.0.0"
COLLECTOR_VERSION = "2.1.0"

_DEFAULT_LIMIT = 40
_MAX_LIMIT = 100

_tg_client = None
_tg_client_lock = asyncio.Lock()
_tg_connect_cooldown_until: float = 0.0
_tg_entity_cache: dict[str, object] = {}
_tme_web_cooldown_until: float = 0.0

DEFAULT_INDIAN_TELEGRAM_CHANNELS: tuple[str, ...] = (
    # Active verified public Indian news, finance, policy & sports channels
    "hindustantimes",
    "livemint",
    "moneycontrolcom",
    "cricbuzz",
    "indianexpress",
    "theprintindia",
    "aninews",
    "firstpost",
)


def _select_indian_telegram_channels(keyword: str) -> list[str]:
    """Return a topic-prioritized list of high-volume public Indian Telegram channels."""
    extra_raw = os.getenv("TELEGRAM_INDIAN_CHANNELS", "")
    extra = [
        part.strip().lstrip("@")
        for part in extra_raw.split(",")
        if part.strip().lstrip("@")
    ]
    lower = re.sub(r"[#_]+", " ", keyword).lower()

    if any(k in lower for k in ("stock", "ipo", "market", "nifty", "sensex", "finance", "trading", "ltd", "bank", "rupee", "focus", "rbi", "repo")):
        priority = ["moneycontrolcom", "livemint", "hindustantimes", "indianexpress", "theprintindia"]
    elif any(k in lower for k in ("cricket", "ipl", "kohli", "rohit", "dhoni", "bcci", "wicket", "match", "hockey", "sport", "olympic", "football", "arsenal")):
        priority = ["cricbuzz", "hindustantimes", "indianexpress", "livemint", "theprintindia"]
    else:
        priority = list(DEFAULT_INDIAN_TELEGRAM_CHANNELS)

    ordered: list[str] = []
    seen: set[str] = set()
    for ch in [*extra, *priority, *DEFAULT_INDIAN_TELEGRAM_CHANNELS]:
        key = ch.lower()
        if key and key not in seen:
            seen.add(key)
            ordered.append(ch)
    return ordered[:8]


def _normalize_telegram_search_terms(keyword: str) -> list[str]:
    """Build clean search terms (original + unhashed/CamelCase-split fallback)."""
    raw = keyword.strip()
    stripped = raw.lstrip("#").replace("_", " ").strip()
    spaced = re.sub(
        r"(?<=[a-z0-9])(?=[A-Z])|(?<=[a-z])(?=[0-9])|(?<=[A-Z])(?=[A-Z][a-z])",
        " ",
        stripped,
    ).strip()
    spaced = re.sub(r"[.,:;!?\"'()\[\]{}<>/\\|@#$%^&*+=~`]+", " ", spaced).strip()
    spaced = re.sub(r"\s+", " ", spaced)
    terms: list[str] = []
    for candidate in (raw, stripped, spaced):
        if candidate and candidate not in terms:
            terms.append(candidate)
    return terms


def _parse_tme_views(raw: str | None) -> int | None:
    if not raw:
        return None
    cleaned = raw.strip().upper().replace(",", "")
    m = re.match(r"^(\d+(?:\.\d+)?)([KM]?)$", cleaned)
    if not m:
        return None
    val = float(m.group(1))
    suffix = m.group(2)
    if suffix == "K":
        val *= 1_000
    elif suffix == "M":
        val *= 1_000_000
    return int(val)


VOID_HTML_TAGS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img",
    "input", "link", "meta", "param", "source", "track", "wbr",
})


class _TmeChannelParser(HTMLParser):
    """Minimal HTML parser for public Telegram channel search pages (t.me/s/<ch>?q=...)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.messages: list[dict] = []
        self._current: dict | None = None
        self._msg_depth = 0
        self._capture_target: str | None = None
        self._capture_depth = 0
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        tag_low = tag.lower()
        attr_map = dict(attrs)
        cls = (attr_map.get("class") or "").split()

        if "tgme_widget_message" in cls and attr_map.get("data-post"):
            self._current = {
                "data_post": attr_map.get("data-post"),
                "text": "",
                "published_at": None,
                "views": None,
                "author_name": None,
            }
            self._msg_depth = 1
            return

        if self._current is not None:
            if tag_low not in VOID_HTML_TAGS:
                self._msg_depth += 1

            if tag_low == "time" and attr_map.get("datetime") and not self._current["published_at"]:
                self._current["published_at"] = attr_map.get("datetime")

            if self._capture_target is not None:
                if tag_low not in VOID_HTML_TAGS:
                    self._capture_depth += 1
                if tag_low == "br" and self._capture_target == "text":
                    self._buf.append("\n")
                return

            if "tgme_widget_message_text" in cls:
                self._capture_target = "text"
                self._capture_depth = 1
                self._buf = []
            elif "tgme_widget_message_views" in cls:
                self._capture_target = "views"
                self._capture_depth = 1
                self._buf = []
            elif "tgme_widget_message_from_author" in cls:
                self._capture_target = "author_name"
                self._capture_depth = 1
                self._buf = []

    def handle_data(self, data: str):
        if self._capture_target is not None:
            self._buf.append(data)

    def handle_endtag(self, tag: str):
        tag_low = tag.lower()
        if self._current is None or tag_low in VOID_HTML_TAGS:
            return
        if self._capture_target is not None:
            self._capture_depth -= 1
            if self._capture_depth <= 0:
                val = "".join(self._buf).strip()
                if self._capture_target == "text" and val:
                    self._current["text"] = val
                elif self._capture_target == "views" and val:
                    self._current["views"] = _parse_tme_views(val)
                elif self._capture_target == "author_name" and val:
                    self._current["author_name"] = val
                self._capture_target = None
                self._capture_depth = 0
                self._buf = []

        self._msg_depth -= 1
        if self._msg_depth <= 0:
            if self._current.get("text") and self._current.get("data_post"):
                self.messages.append(self._current)
            self._current = None
            self._msg_depth = 0


_tg_subscriber_cache: dict[str, tuple[float, int | None]] = {}
_TG_SUBSCRIBER_CACHE_TTL_S = 3600.0


def _parse_tg_compact_count(raw: str | None) -> int | None:
    if not raw:
        return None
    text = str(raw).strip().replace(",", "").replace(" ", "")
    m = re.search(r"(\d+(?:\.\d+)?)\s*([KMB])?", text, re.IGNORECASE)
    if not m:
        return None
    val = float(m.group(1))
    mult = {"K": 1_000, "M": 1_000_000, "B": 1_000_000_000}.get((m.group(2) or "").upper(), 1)
    parsed = int(round(val * mult))
    return parsed if parsed > 0 else None


def _parse_tme_channel_subscribers(page_html: str) -> int | None:
    if not page_html:
        return None
    m = re.search(
        r'<span[^>]*class=["\']?counter_value["\']?[^>]*>\s*([^<]+?)\s*</span>\s*'
        r'<span[^>]*class=["\']?counter_type["\']?[^>]*>\s*(?:subscribers|members)',
        page_html,
        re.IGNORECASE,
    )
    if m:
        return _parse_tg_compact_count(m.group(1))
    m_extra = re.search(
        r'class=["\']?tgme_page_extra["\']?[^>]*>\s*([^<]*(?:subscribers|members)[^<]*)',
        page_html,
        re.IGNORECASE,
    )
    if m_extra:
        return _parse_tg_compact_count(m_extra.group(1))
    return None


def _parse_tme_channel_messages(page_html: str) -> list[dict]:
    parser = _TmeChannelParser()
    parser.feed(page_html)
    parser.close()
    return parser.messages


def _is_recent_iso(published_at: str | None, max_age_days: int | None = None) -> bool:
    """Return True only if timestamp parses within recent max_age_days."""
    days = get_scrape_max_age_days() if max_age_days is None else max_age_days
    return is_recent_timestamp(published_at, days, allow_missing=False)


def _parse_telegram_proxy():
    """Parse optional TELEGRAM_PROXY env var (e.g. socks5://host:port or http://host:port)."""
    raw = os.getenv("TELEGRAM_PROXY", "").strip()
    if not raw:
        return None
    parsed = urlparse(raw)
    if not parsed.hostname or not parsed.port:
        return None
    scheme = (parsed.scheme or "socks5").lower()
    proxy_kwargs = {
        "proxy_type": "http" if scheme.startswith("http") else "socks5",
        "addr": parsed.hostname,
        "port": parsed.port,
    }
    if parsed.username:
        proxy_kwargs["username"] = parsed.username
    if parsed.password:
        proxy_kwargs["password"] = parsed.password
    return proxy_kwargs


# ============================================================================
# Time
# ============================================================================

def _utc_now() -> str:
    return (
        dt_module.datetime.now(
            dt_module.timezone.utc
        )
        .isoformat()
        .replace("+00:00", "Z")
    )


# ============================================================================
# Generic helpers
# ============================================================================

def _optional_int(value):
    if value is None:
        return None

    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _safe_limit(
    value,
    default=_DEFAULT_LIMIT,
    maximum=_MAX_LIMIT,
):
    if value is None:
        return default

    try:
        value = int(value)
    except (TypeError, ValueError):
        return default

    return max(1, min(value, maximum))


# ============================================================================
# Telegram identity
# ============================================================================

def _telegram_message_id(
    peer_kind,
    peer_id,
    message_id,
):
    """
    Telegram message IDs are peer-scoped.

    Example:
        telegram:channel:123456:789
    """

    if peer_kind is None:
        return None

    if peer_id is None:
        return None

    if message_id is None:
        return None

    return (
        f"telegram:{peer_kind}:{peer_id}:{message_id}"
    )


# ============================================================================
# Peer resolution
# ============================================================================

def _get_peer_info(msg, chats_dict):
    """
    Resolve the message peer.

    Returns:

        {
            "kind": "channel" | "chat" | "user",
            "id": int,
            "channelId": int | None,
            "username": str | None,
            "title": str | None
        }

    Returns None when the peer cannot be resolved.
    """

    peer = getattr(
        msg,
        "peer_id",
        None,
    )

    if peer is None:
        return None

    channel_id = getattr(
        peer,
        "channel_id",
        None,
    )

    chat_id = getattr(
        peer,
        "chat_id",
        None,
    )

    user_id = getattr(
        peer,
        "user_id",
        None,
    )

    # ------------------------------------------------------------------------
    # Channel
    # ------------------------------------------------------------------------

    if channel_id is not None:

        chat = chats_dict.get(
            channel_id
        )

        return {
            "kind": "channel",
            "id": channel_id,
            "channelId": channel_id,
            "username": (
                getattr(
                    chat,
                    "username",
                    None,
                )
                if chat is not None
                else None
            ),
            "title": (
                getattr(
                    chat,
                    "title",
                    None,
                )
                if chat is not None
                else None
            ),
            "participantsCount": (
                _optional_int(
                    getattr(
                        chat,
                        "participants_count",
                        None,
                    )
                )
                if chat is not None
                else None
            ),
        }

    # ------------------------------------------------------------------------
    # Basic group/chat
    # ------------------------------------------------------------------------

    if chat_id is not None:

        return {
            "kind": "chat",
            "id": chat_id,
            "channelId": None,
            "username": None,
            "title": None,
        }

    # ------------------------------------------------------------------------
    # User peer
    # ------------------------------------------------------------------------

    if user_id is not None:

        return {
            "kind": "user",
            "id": user_id,
            "channelId": None,
            "username": None,
            "title": None,
        }

    return None


# ============================================================================
# URL helpers
# ============================================================================

def _url_dedupe_key(url):
    """
    Build a normalized comparison key without modifying the stored URL.

    Scheme remains significant.

    www.example.com and example.com are considered equivalent.
    """

    if not url:
        return None

    try:
        value = str(url).strip()

        if not value:
            return None

        parse_value = value

        if "://" not in parse_value:
            parse_value = f"https://{parse_value}"

        parsed = urlparse(
            parse_value
        )

        scheme = (
            parsed.scheme.lower()
            if parsed.scheme
            else "https"
        )

        hostname = (
            parsed.hostname.lower()
            if parsed.hostname
            else None
        )

        if not hostname:
            return value.casefold()

        if hostname.startswith("www."):
            hostname = hostname[4:]

        port = None

        try:
            port = parsed.port
        except ValueError:
            port = None

        if (
            (scheme == "https" and port == 443)
            or
            (scheme == "http" and port == 80)
        ):
            port = None

        netloc = hostname

        if port is not None:
            netloc = f"{hostname}:{port}"

        return (
            scheme,
            netloc,
            parsed.path or "/",
            parsed.params,
            parsed.query,
            parsed.fragment,
        )

    except Exception:
        return str(url).strip().casefold()


def _url_object(
    raw,
    resolved=None,
    resolution_status=None,
):
    """
    Construct the canonical URL representation.

    Telegram URLs are not resolved by this collector.
    """

    if not raw:
        return None

    raw = str(raw).strip()

    if not raw:
        return None

    domain = None

    try:

        parse_value = raw

        if "://" not in parse_value:
            parse_value = f"https://{parse_value}"

        parsed = urlparse(
            parse_value
        )

        domain = (
            parsed.hostname
            or None
        )

    except Exception:
        domain = None

    if resolution_status is None:

        resolution_status = (
            "platform_expanded"
            if resolved
            else "unresolved"
        )

    return {
        "raw": raw,
        "resolved": (
            str(resolved)
            if resolved
            else None
        ),
        "domain": domain,
        "resolutionStatus": resolution_status,
    }


def _extract_message_urls(msg, text):
    """
    Extract URLs from:

    1. Telegram URL entities
    2. Telegram text-url entities
    3. Shared text extractor

    Duplicates are removed using normalized URL identity.
    """

    urls = []

    entities = (
        getattr(
            msg,
            "entities",
            None,
        )
        or []
    )

    # ------------------------------------------------------------------------
    # Telegram entity URLs
    # ------------------------------------------------------------------------

    for entity in entities:

        entity_url = getattr(
            entity,
            "url",
            None,
        )

        if not entity_url:
            continue

        item = _url_object(
            entity_url,
            resolved=None,
            resolution_status="unresolved",
        )

        if item is not None:
            urls.append(item)

    # ------------------------------------------------------------------------
    # Text extraction
    # ------------------------------------------------------------------------

    try:

        extracted = extract_urls(
            text or ""
        )

    except Exception as exc:

        logger.debug(
            "telegram_url_extraction_failed",
            extra={
                "errorType": type(exc).__name__,
            },
        )

        extracted = []

    if isinstance(
        extracted,
        list,
    ):

        for item in extracted:

            if not isinstance(
                item,
                dict,
            ):
                continue

            raw = item.get(
                "raw"
            )

            if not raw:
                continue

            resolved = (
                item.get(
                    "resolved"
                )
                or None
            )

            resolution_status = (
                item.get(
                    "resolutionStatus"
                )
                or (
                    "platform_expanded"
                    if resolved
                    else "unresolved"
                )
            )

            url_item = _url_object(
                raw,
                resolved=resolved,
                resolution_status=resolution_status,
            )

            if url_item is not None:
                urls.append(url_item)

    # ------------------------------------------------------------------------
    # Deduplicate
    # ------------------------------------------------------------------------

    result = []
    seen = set()

    for item in urls:

        raw = item.get(
            "raw"
        )

        if not raw:
            continue

        key = _url_dedupe_key(
            raw
        )

        if key in seen:
            continue

        seen.add(key)
        result.append(item)

    return result


# ============================================================================
# Media extraction
# ============================================================================

def _extract_telegram_attachments(msg):
    """
    Extract genuine Telegram media metadata.

    Telegram media objects do not inherently expose a public HTTP URL.

    Therefore:

        url = None

    is intentional.
    """

    media = getattr(
        msg,
        "media",
        None,
    )

    if media is None:
        return []

    attachments = []

    # ------------------------------------------------------------------------
    # Photo
    # ------------------------------------------------------------------------

    if isinstance(
        media,
        MessageMediaPhoto,
    ):

        photo = getattr(
            media,
            "photo",
            None,
        )

        if photo is None:
            return []

        media_id = getattr(
            photo,
            "id",
            None,
        )

        if media_id is None:
            return []

        attachments.append({
            "type": "photo",
            "url": None,
            "mediaId": str(media_id),
            "order": 1,
            "altText": None,
            "width": None,
            "height": None,
            "durationMillis": None,
        })

        return attachments

    # ------------------------------------------------------------------------
    # Document
    # ------------------------------------------------------------------------

    if isinstance(
        media,
        MessageMediaDocument,
    ):

        document = getattr(
            media,
            "document",
            None,
        )

        if document is None:
            return []

        media_id = getattr(
            document,
            "id",
            None,
        )

        if media_id is None:
            return []

        attributes = (
            getattr(
                document,
                "attributes",
                None,
            )
            or []
        )

        media_type = "document"

        width = None
        height = None
        duration_millis = None

        for attr in attributes:

            class_name = (
                attr.__class__.__name__
            )

            # ------------------------------------------------------------
            # Video
            # ------------------------------------------------------------

            if class_name == "DocumentAttributeVideo":

                media_type = "video"

                width = getattr(
                    attr,
                    "w",
                    None,
                )

                height = getattr(
                    attr,
                    "h",
                    None,
                )

                duration = getattr(
                    attr,
                    "duration",
                    None,
                )

                if duration is not None:

                    try:

                        duration_millis = int(
                            float(duration)
                            * 1000
                        )

                    except (
                        TypeError,
                        ValueError,
                    ):

                        duration_millis = None

                break

            # ------------------------------------------------------------
            # Animation
            # ------------------------------------------------------------

            if class_name == "DocumentAttributeAnimated":

                media_type = "animation"

            # ------------------------------------------------------------
            # Audio
            # ------------------------------------------------------------

            elif class_name == "DocumentAttributeAudio":

                media_type = "audio"

        attachments.append({
            "type": media_type,
            "url": None,
            "mediaId": str(media_id),
            "order": 1,
            "altText": None,
            "width": width,
            "height": height,
            "durationMillis": duration_millis,
        })

    return attachments


# ============================================================================
# Relationships
# ============================================================================

def _extract_reply_id(
    msg,
    peer_kind,
    peer_id,
):
    """
    Resolve Telegram reply relationship.

    Reply IDs are peer-scoped.
    """

    reply_to = getattr(
        msg,
        "reply_to",
        None,
    )

    if reply_to is None:
        return None

    reply_message_id = getattr(
        reply_to,
        "reply_to_msg_id",
        None,
    )

    if reply_message_id is None:
        return None

    return _telegram_message_id(
        peer_kind,
        peer_id,
        reply_message_id,
    )


def _extract_forward_id(msg):
    """
    Resolve a forwarded channel post when Telegram exposes:

        source channel ID
        source message ID
    """

    fwd = getattr(
        msg,
        "fwd_from",
        None,
    )

    if fwd is None:
        return None

    from_id = getattr(
        fwd,
        "from_id",
        None,
    )

    channel_id = getattr(
        from_id,
        "channel_id",
        None,
    )

    channel_post = getattr(
        fwd,
        "channel_post",
        None,
    )

    if (
        channel_id is not None
        and channel_post is not None
    ):

        return _telegram_message_id(
            "channel",
            channel_id,
            channel_post,
        )

    return None


def _extract_forward_peer(msg):
    """
    Preserve forwarding source information when a complete message
    relationship cannot be constructed.
    """

    fwd = getattr(
        msg,
        "fwd_from",
        None,
    )

    if fwd is None:
        return None

    from_id = getattr(
        fwd,
        "from_id",
        None,
    )

    if from_id is None:
        return None

    channel_id = getattr(
        from_id,
        "channel_id",
        None,
    )

    chat_id = getattr(
        from_id,
        "chat_id",
        None,
    )

    user_id = getattr(
        from_id,
        "user_id",
        None,
    )

    if channel_id is not None:

        return {
            "kind": "channel",
            "id": str(channel_id),
        }

    if chat_id is not None:

        return {
            "kind": "chat",
            "id": str(chat_id),
        }

    if user_id is not None:

        return {
            "kind": "user",
            "id": str(user_id),
        }

    return None


# ============================================================================
# Reactions
# ============================================================================

def _extract_reactions(msg):
    """
    Return:

        (total, breakdown)

    or:

        (None, None)

    when Telegram does not expose reaction information.
    """

    reactions = getattr(
        msg,
        "reactions",
        None,
    )

    if reactions is None:
        return None, None

    results = getattr(
        reactions,
        "results",
        None,
    )

    if not results:
        return None, None

    breakdown = []

    for reaction in results:

        count = _optional_int(
            getattr(
                reaction,
                "count",
                None,
            )
        )

        if count is None:
            continue

        reaction_type = getattr(
            reaction,
            "reaction",
            None,
        )

        reaction_name = None

        if reaction_type is not None:

            try:
                reaction_name = str(
                    reaction_type
                )
            except Exception:
                reaction_name = None

        breakdown.append({
            "type": reaction_name,
            "count": count,
        })

    if not breakdown:
        return None, None

    total = sum(
        item["count"]
        for item in breakdown
    )

    return total, breakdown


# ============================================================================
# Language
# ============================================================================

def _is_language_detection_reliable(text):
    """
    Short / hashtag-only content is not reliable input for langdetect.

    Avoid emitting misleading language labels such as:
        #modi #businessskills #dummy -> "et"
        #GanpatiBappaMorya -> "fr"

    This is intentionally conservative because this layer should preserve
    uncertainty rather than manufacture confidence.
    """

    if not isinstance(text, str):
        return False

    stripped = text.strip()

    if not stripped:
        return False

    # Remove hashtags, mentions and URLs from the text used for the
    # reliability decision.
    words = stripped.split()

    lexical_words = []

    for word in words:

        token = word.strip(
            ".,!?;:()[]{}<>\"'`*_-/\\"
        )

        if not token:
            continue

        if token.startswith("#"):
            continue

        if token.startswith("@"):
            continue

        if (
            token.startswith("http://")
            or token.startswith("https://")
            or token.startswith("www.")
        ):
            continue

        lexical_words.append(token)

    # Require enough lexical material to make langdetect meaningful.
    if len(lexical_words) < 3:
        return False

    lexical_text = " ".join(
        lexical_words
    )

    # Extremely short lexical text remains unreliable.
    if len(lexical_text) < 15:
        return False

    return True


def _detect_language_safe(text):
    """
    Language detection must never cause collection failure.

    Detection is skipped for short / hashtag-heavy content because the
    probability returned by langdetect can be misleadingly high.
    """

    if not text:
        return {
            "lang": None,
            "confidence": None,
        }

    if not _is_language_detection_reliable(text):
        return {
            "lang": None,
            "confidence": None,
        }

    try:

        detected = detect_language(
            text
        )

    except Exception as exc:

        logger.debug(
            "telegram_language_detection_failed",
            extra={
                "errorType": type(exc).__name__,
            },
        )

        return {
            "lang": None,
            "confidence": None,
        }

    if not isinstance(
        detected,
        dict,
    ):
        return {
            "lang": None,
            "confidence": None,
        }

    detected_lang = detected.get(
        "lang"
    )

    confidence = detected.get(
        "confidence"
    )

    if detected_lang in {
        None,
        "",
        "unknown",
    }:
        detected_lang = None

    if confidence is not None:

        try:
            confidence = float(
                confidence
            )
        except (
            TypeError,
            ValueError,
        ):
            confidence = None

    return {
        "lang": detected_lang,
        "confidence": confidence,
    }


# ============================================================================
# Telegram client
# ============================================================================

async def get_telegram_client() -> TelegramClient:
    """
    Return one process-local Telethon client.

    The lock prevents concurrent requests from creating multiple clients
    against the same SQLite session file.
    """

    global _tg_client, _tg_connect_cooldown_until

    if not TELEGRAM_API_ID or not TELEGRAM_API_HASH:
        raise ValueError(
            "TELEGRAM_API_ID or TELEGRAM_API_HASH not configured."
        )

    now = time.monotonic()
    if _tg_connect_cooldown_until > now:
        remaining = _tg_connect_cooldown_until - now
        raise ConnectionError(
            f"Telegram MTProto reconnect cooldown active ({remaining:.0f}s left)"
        )

    # ------------------------------------------------------------------------
    # Reuse existing connected client
    # ------------------------------------------------------------------------

    if _tg_client is not None:

        try:

            if _tg_client.is_connected():
                return _tg_client

        except Exception:
            pass

    # ------------------------------------------------------------------------
    # Serialize initialization
    # ------------------------------------------------------------------------

    async with _tg_client_lock:

        if _tg_client is not None:

            try:

                if _tg_client.is_connected():
                    return _tg_client

            except Exception:
                pass

        proxy = _parse_telegram_proxy()
        client = TelegramClient(
            SESSION_FILE,
            int(TELEGRAM_API_ID),
            TELEGRAM_API_HASH,
            connection_retries=1,
            request_retries=1,
            retry_delay=1,
            timeout=8,
            auto_reconnect=False,
            proxy=proxy,
        )

        try:

            await asyncio.wait_for(client.connect(), timeout=10.0)

            if not await asyncio.wait_for(client.is_user_authorized(), timeout=8.0):

                await client.disconnect()

                raise ValueError(
                    "Telegram client is not authorized. "
                    "Please run auth_telegram.py to login."
                )

            _tg_client = client
            _tg_connect_cooldown_until = 0.0

            logger.info(
                "telegram_client_initialized"
            )

            return _tg_client

        except Exception:
            _tg_connect_cooldown_until = time.monotonic() + 300.0
            _tg_client = None

            try:
                await client.disconnect()
            except Exception:
                pass

            raise


async def _fetch_tme_web_search(
    keyword: str,
    limit: int,
    seen_event_ids: set[str],
    deadline: float,
    out_profiles: list[dict] | None = None,
) -> tuple[list[dict], int]:
    """
    Public channel web search fallback via https://t.me/s/<channel>?q=<query>.
    Uses a fast-fail cooldown when t.me resets connections on restricted networks.
    """
    global _tme_web_cooldown_until

    now = time.monotonic()
    if _tme_web_cooldown_until > now or now >= deadline:
        return [], 0

    channels = _select_indian_telegram_channels(keyword)
    search_terms = _normalize_telegram_search_terms(keyword)
    primary_query = search_terms[-1] if search_terms else keyword.strip()
    if not primary_query:
        return [], 0

    proxy_url = os.getenv("TELEGRAM_PROXY", "").strip() or None
    timeout = httpx.Timeout(connect=4.0, read=6.0, write=4.0, pool=4.0)
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "en-US,en;q=0.9",
    }

    web_events: list[dict] = []
    pages = 0
    conn_errors = 0
    web_sem = asyncio.Semaphore(4)

    async with httpx.AsyncClient(
        timeout=timeout,
        headers=headers,
        follow_redirects=True,
        proxy=proxy_url,
    ) as http_client:
        async def _fetch_one_web_channel(ch: str) -> list[dict]:
            nonlocal pages, conn_errors
            if _tme_web_cooldown_until > time.monotonic() or time.monotonic() >= deadline:
                return []
            url = f"https://t.me/s/{quote(ch, safe='')}?q={quote(primary_query, safe='')}"
            async with web_sem:
                if _tme_web_cooldown_until > time.monotonic() or time.monotonic() >= deadline:
                    return []
                try:
                    resp = await http_client.get(url)
                    conn_errors = 0
                except (httpx.TimeoutException, httpx.NetworkError) as exc:
                    conn_errors += 1
                    logger.warning(
                        "telegram_web_channel_failed",
                        extra={"channel": ch, "error": str(exc)},
                    )
                    if conn_errors >= 5:
                        globals()["_tme_web_cooldown_until"] = time.monotonic() + 120.0
                        logger.warning("telegram_web_cooldown_tripped")
                    return []
            if resp.status_code != 200 or not resp.text:
                return []
            pages += 1
            subs = _parse_tme_channel_subscribers(resp.text)
            if subs is not None:
                _tg_subscriber_cache[ch.lower()] = (time.monotonic() + _TG_SUBSCRIBER_CACHE_TTL_S, subs)
            msgs = _parse_tme_channel_messages(resp.text)
            if subs is not None:
                for msg in msgs:
                    msg["channel_subscribers"] = subs
            return msgs

        channel_batches = await asyncio.gather(*[_fetch_one_web_channel(ch) for ch in channels])
        seen_profile_ids: set[str] = set()
        for parsed_msgs in channel_batches:
            for item in parsed_msgs:
                data_post = str(item.get("data_post") or "")
                if "/" not in data_post:
                    continue
                peer_scope, msg_id = data_post.rsplit("/", 1)
                event_id = _telegram_message_id("channel", peer_scope, msg_id)
                if event_id is None or event_id in seen_event_ids:
                    continue
                text = (item.get("text") or "").strip()
                if not text:
                    continue

                seen_event_ids.add(event_id)
                detected = _detect_language_safe(text)
                published_at = parse_iso(item.get("published_at"))
                if not _is_recent_iso(published_at):
                    continue

                try:
                    content_fingerprint = fingerprint_text(text) or None
                except Exception:
                    content_fingerprint = None

                kw_lower = primary_query.casefold()
                relevance_label = (
                    "lexical" if kw_lower in text.casefold() else "platform_search"
                )
                matched_terms = [primary_query] if relevance_label == "lexical" else [keyword]

                channel_author_id = f"telegram:channel:{peer_scope.lower()}"
                channel_subs = item.get("channel_subscribers")
                if channel_subs is None:
                    cached_sub = _tg_subscriber_cache.get(peer_scope.lower())
                    if cached_sub and cached_sub[0] > time.monotonic():
                        channel_subs = cached_sub[1]

                extracted_urls = extract_urls(text)

                event = make_canonical_event(
                    event_id=event_id,
                    platform="telegram",
                    platform_post_id=event_id,
                    source_layer="telegram_web_public_channels",
                    retrieval_query=keyword,
                    discovered_trend=keyword,
                    observed_at=_utc_now(),
                    text=text,
                    title=None,
                    language=None,
                    detected_lang=detected.get("lang"),
                    language_detection_confidence=detected.get("confidence"),
                    hashtags=extract_hashtags(text),
                    mentions=extract_mentions(text),
                    urls=extracted_urls,
                    attachments=[],
                    content_fingerprint=content_fingerprint,
                    author_id=channel_author_id,
                    author_handle=peer_scope,
                    author_name=item.get("author_name") or peer_scope,
                    author_bio=None,
                    author_location=None,
                    published_at=published_at,
                    edited_at=None,
                    likes=None,
                    replies=None,
                    reposts=None,
                    quotes=None,
                    bookmarks=None,
                    views=item.get("views"),
                    impressions=None,
                    reply_to_id=None,
                    reply_to_author_id=None,
                    quote_of_id=None,
                    forward_of_id=None,
                    conversation_id=None,
                    platform_data={
                        "peerKind": "channel",
                        "peerId": peer_scope,
                        "channelId": None,
                        "channelUsername": peer_scope,
                        "channelTitle": item.get("author_name") or peer_scope,
                        "channelSubscribers": channel_subs,
                        "forwards": None,
                        "reactionsTotal": None,
                        "reactions": None,
                        "forwardFromPeer": None,
                    },
                    match_type=relevance_label,
                    matched_terms=matched_terms,
                )
                web_events.append(event)
                if out_profiles is not None and channel_author_id not in seen_profile_ids:
                    seen_profile_ids.add(channel_author_id)
                    out_profiles.append({
                        "authorId": channel_author_id,
                        "platform": "telegram",
                        "authorHandle": peer_scope,
                        "authorName": item.get("author_name") or peer_scope,
                        "authorBio": None,
                        "authorLocation": None,
                        "createdAt": None,
                        "followerCount": channel_subs,
                        "verified": None,
                        "profileImageUrl": None,
                        "observedAt": _utc_now(),
                        "platformData": {
                            "peerKind": "channel",
                            "channelUsername": peer_scope,
                            "subscriberCount": channel_subs,
                        },
                    })
                if len(web_events) >= limit:
                    break

    return web_events, pages


# ============================================================================
# Telegram search
# ============================================================================

async def fetch_telegram_search(
    keyword: str,
    limit: int = _DEFAULT_LIMIT,
) -> dict:

    limit = _safe_limit(
        limit,
        default=_DEFAULT_LIMIT,
        maximum=_MAX_LIMIT,
    )

    keyword = (
        str(keyword).strip()
        if keyword is not None
        else ""
    )

    if not keyword:

        return {
            "status": "success_empty",
            "events": [],
            "pagination": {
                "requestedLimit": limit,
                "primaryResultsReturned": 0,
                "relationshipRecordsCollected": 0,
                "recordsCollected": 0,
                "pagesFetched": 0,
                "hasMore": False,
                "stoppedBecause": "empty_query",
            },
        }

    # ------------------------------------------------------------------------
    # Explicit search mode
    # ------------------------------------------------------------------------

    is_hashtag = keyword.startswith("#")

    hashtag_value = (
        keyword[1:].strip()
        if is_hashtag
        else None
    )

    query_value = (
        None
        if is_hashtag
        else keyword
    )

    # A bare "#" is not a valid hashtag search.
    if is_hashtag and not hashtag_value:

        return {
            "status": "success_empty",
            "events": [],
            "pagination": {
                "requestedLimit": limit,
                "primaryResultsReturned": 0,
                "relationshipRecordsCollected": 0,
                "recordsCollected": 0,
                "pagesFetched": 0,
                "hasMore": False,
                "stoppedBecause": "empty_hashtag",
            },
        }

    # ------------------------------------------------------------------------
    # Configuration / authorization (fall back to public t.me/s/ web search
    # if Telethon cannot connect)
    # ------------------------------------------------------------------------

    search_deadline = time.monotonic() + 18.0
    events: list[dict] = []
    seen_event_ids: set[str] = set()
    pages_fetched = 0
    stopped_because = "no_more_results"
    author_profiles: list[dict] = []
    seen_profile_ids: set[str] = set()

    try:

        client = await get_telegram_client()

    except (ValueError, ConnectionError, TimeoutError, OSError) as exc:

        web_profiles: list[dict] = []
        web_events, web_pages = await _fetch_tme_web_search(
            keyword=keyword,
            limit=limit,
            seen_event_ids=seen_event_ids,
            deadline=search_deadline,
            out_profiles=web_profiles,
        )
        pages_fetched += web_pages
        if web_events or web_pages > 0:
            return {
                "status": "success",
                "events": web_events,
                "authorProfiles": web_profiles,
                "pagination": {
                    "requestedLimit": limit,
                    "primaryResultsReturned": len(web_events),
                    "relationshipRecordsCollected": 0,
                    "recordsCollected": len(web_events),
                    "pagesFetched": pages_fetched,
                    "hasMore": None,
                    "stoppedBecause": (
                        "limit_reached"
                        if len(web_events) >= limit
                        else "no_more_results"
                    ),
                },
            }

        logger.error(
            "telegram_configuration_error",
            extra={
                "errorType": type(exc).__name__,
                "error": str(exc),
            },
        )

        return {
            "status": "unavailable" if isinstance(exc, ValueError) else "error",

            "error": {
                "type": "configuration" if isinstance(exc, ValueError) else type(exc).__name__,
                "message": str(exc),
                "retryAfter": None,
            },

            "events": [],

            "pagination": {
                "requestedLimit": limit,
                "primaryResultsReturned": 0,
                "relationshipRecordsCollected": 0,
                "recordsCollected": 0,
                "pagesFetched": pages_fetched,
                "hasMore": None,
                "stoppedBecause": (
                    "configuration_error"
                    if isinstance(exc, ValueError)
                    else "collection_error"
                ),
            },
        }

    # ------------------------------------------------------------------------
    # Search
    # ------------------------------------------------------------------------

    try:

        offset_rate = 0
        offset_peer = InputPeerEmpty()
        offset_id = 0

        while len(events) < limit and time.monotonic() < search_deadline:

            remaining = (
                limit - len(events)
            )

            batch_size = min(
                100,
                remaining,
            )

            # ------------------------------------------------------------
            # Explicit Telegram search mode (with seeded Indian public
            # channels + dialog fallback when global search is empty or
            # gated behind Telegram Premium)
            # ------------------------------------------------------------

            messages = []
            chats = []
            result = None
            used_fallback_search = False

            try:
                search_request = SearchPostsRequest(
                    hashtag=hashtag_value,
                    query=query_value,
                    offset_rate=offset_rate,
                    offset_peer=offset_peer,
                    offset_id=offset_id,
                    limit=batch_size,
                )

                result = await asyncio.wait_for(
                    client(search_request),
                    timeout=10.0,
                )
                pages_fetched += 1
                messages = list(getattr(result, "messages", None) or [])
                chats = list(getattr(result, "chats", None) or [])
            except FloodWaitError:
                raise
            except Exception as search_exc:
                err_name = type(search_exc).__name__
                is_premium_gated = (
                    "Premium" in err_name
                    or "PREMIUM" in str(search_exc).upper()
                )
                if not is_premium_gated:
                    raise

                plain_query = hashtag_value or query_value or keyword
                # 1. If non-hashtag single token, try hashtag SearchPostsRequest first
                if not is_hashtag and plain_query and not any(c.isspace() for c in plain_query):
                    try:
                        ht_result = await asyncio.wait_for(
                            client(
                                SearchPostsRequest(
                                    hashtag=plain_query,
                                    query=None,
                                    offset_rate=offset_rate,
                                    offset_peer=offset_peer,
                                    offset_id=offset_id,
                                    limit=batch_size,
                                )
                            ),
                            timeout=8.0,
                        )
                        result = ht_result
                        pages_fetched += 1
                        messages = list(getattr(ht_result, "messages", None) or [])
                        chats = list(getattr(ht_result, "chats", None) or [])
                    except FloodWaitError:
                        raise
                    except Exception:
                        messages = []
                        chats = []

            # 2. If global search returned fewer than needed (e.g. Premium-gated
            # or un-hashtagged Indian trend), search seeded Indian public channels,
            # matching contacts, and joined dialogs.
            if len(messages) < batch_size and time.monotonic() < search_deadline:
                used_fallback_search = True
                search_terms = _normalize_telegram_search_terms(keyword)
                fallback_query = search_terms[-1] if search_terms else (hashtag_value or query_value or keyword)

                candidate_channels = list(chats)
                seen_channel_ids = {
                    ch.id for ch in candidate_channels if isinstance(ch, Channel)
                }

                # Priority 1: Seeded high-volume Indian news/tech/finance channels
                for username in _select_indian_telegram_channels(keyword)[:8]:
                    if time.monotonic() >= search_deadline:
                        break
                    cached_ent = _tg_entity_cache.get(username.lower())
                    if cached_ent is None:
                        try:
                            cached_ent = await asyncio.wait_for(
                                client.get_entity(username),
                                timeout=4.0,
                            )
                            if cached_ent is not None:
                                _tg_entity_cache[username.lower()] = cached_ent
                        except FloodWaitError:
                            raise
                        except Exception:
                            continue
                    if isinstance(cached_ent, Channel) and cached_ent.id not in seen_channel_ids:
                        seen_channel_ids.add(cached_ent.id)
                        candidate_channels.append(cached_ent)

                # Priority 2: Matching public channels via ContactsSearchRequest
                try:
                    contacts_res = await asyncio.wait_for(
                        client(ContactsSearchRequest(q=fallback_query, limit=10)),
                        timeout=6.0,
                    )
                    for ch in (getattr(contacts_res, "chats", None) or []):
                        if isinstance(ch, Channel) and ch.id not in seen_channel_ids:
                            seen_channel_ids.add(ch.id)
                            candidate_channels.append(ch)
                except FloodWaitError:
                    raise
                except Exception:
                    pass

                # Priority 3: User's joined dialogs
                if len(candidate_channels) < 16 and time.monotonic() < search_deadline:
                    try:
                        dialogs = await asyncio.wait_for(
                            client.get_dialogs(limit=30),
                            timeout=6.0,
                        )
                        for dlg in dialogs:
                            ent = getattr(dlg, "entity", None)
                            if isinstance(ent, Channel) and ent.id not in seen_channel_ids:
                                seen_channel_ids.add(ent.id)
                                candidate_channels.append(ent)
                                if len(candidate_channels) >= 20:
                                    break
                    except FloodWaitError:
                        raise
                    except Exception:
                        pass

                chats = candidate_channels
                ch_sem = asyncio.Semaphore(4)

                async def _search_channel(ch):
                    nonlocal pages_fetched
                    if time.monotonic() >= search_deadline:
                        return []
                    async with ch_sem:
                        if time.monotonic() >= search_deadline:
                            return []
                        try:
                            ch_msgs = await asyncio.wait_for(
                                client.get_messages(
                                    ch,
                                    search=fallback_query,
                                    limit=10,
                                ),
                                timeout=3.5,
                            )
                            pages_fetched += 1
                            return [m for m in (ch_msgs or []) if isinstance(m, Message)]
                        except FloodWaitError:
                            raise
                        except Exception:
                            return []

                ch_batches = await asyncio.gather(*[_search_channel(ch) for ch in candidate_channels])
                for batch in ch_batches:
                    for m in batch:
                        messages.append(m)
                        if len(messages) >= batch_size:
                            break
                    if len(messages) >= batch_size:
                        break

            if not messages:

                stopped_because = (
                    "no_more_results"
                )

                break

            chats_dict = {
                chat.id: chat
                for chat in chats
                if isinstance(
                    chat,
                    Channel,
                )
            }

            for msg in messages:

                if not isinstance(
                    msg,
                    Message,
                ):
                    continue

                # ------------------------------------------------------------
                # Peer
                # ------------------------------------------------------------

                peer_info = _get_peer_info(
                    msg,
                    chats_dict,
                )

                if peer_info is None:

                    logger.debug(
                        "telegram_message_peer_unavailable",
                        extra={
                            "messageId": getattr(
                                msg,
                                "id",
                                None,
                            ),
                        },
                    )

                    continue

                peer_kind = peer_info[
                    "kind"
                ]

                peer_id = peer_info[
                    "id"
                ]

                event_id = _telegram_message_id(
                    peer_kind,
                    peer_id,
                    getattr(
                        msg,
                        "id",
                        None,
                    ),
                )

                if event_id is None:
                    continue

                # ------------------------------------------------------------
                # Deduplication
                # ------------------------------------------------------------

                if event_id in seen_event_ids:
                    continue

                seen_event_ids.add(
                    event_id
                )

                # ------------------------------------------------------------
                # Text
                # ------------------------------------------------------------

                raw_text = getattr(
                    msg,
                    "message",
                    None,
                )

                text = (
                    str(raw_text)
                    if raw_text is not None
                    else None
                )

                text_for_processing = (
                    text or ""
                )

                # ------------------------------------------------------------
                # Language
                # ------------------------------------------------------------

                detected = (
                    _detect_language_safe(
                        text_for_processing
                    )
                )

                # ------------------------------------------------------------
                # URLs
                # ------------------------------------------------------------

                urls = _extract_message_urls(
                    msg,
                    text_for_processing,
                )

                # ------------------------------------------------------------
                # Hashtags / mentions
                # ------------------------------------------------------------

                try:

                    hashtags = extract_hashtags(
                        text_for_processing
                    )

                except Exception as exc:

                    logger.debug(
                        "telegram_hashtag_extraction_failed",
                        extra={
                            "errorType": type(exc).__name__,
                        },
                    )

                    hashtags = []

                try:

                    mentions = extract_mentions(
                        text_for_processing
                    )

                except Exception as exc:

                    logger.debug(
                        "telegram_mention_extraction_failed",
                        extra={
                            "errorType": type(exc).__name__,
                        },
                    )

                    mentions = []

                # ------------------------------------------------------------
                # Engagement
                # ------------------------------------------------------------

                views = _optional_int(
                    getattr(
                        msg,
                        "views",
                        None,
                    )
                )

                forwards = _optional_int(
                    getattr(
                        msg,
                        "forwards",
                        None,
                    )
                )

                replies_count = None

                replies = getattr(
                    msg,
                    "replies",
                    None,
                )

                if replies is not None:

                    replies_count = _optional_int(
                        getattr(
                            replies,
                            "replies",
                            None,
                        )
                    )

                (
                    reactions_total,
                    reaction_breakdown,
                ) = _extract_reactions(
                    msg
                )

                # ------------------------------------------------------------
                # Media
                # ------------------------------------------------------------

                attachments = (
                    _extract_telegram_attachments(
                        msg
                    )
                )

                # ------------------------------------------------------------
                # Relationships
                # ------------------------------------------------------------

                reply_to_id = (
                    _extract_reply_id(
                        msg,
                        peer_kind,
                        peer_id,
                    )
                )

                forward_of_id = (
                    _extract_forward_id(
                        msg
                    )
                )

                forward_from_peer = (
                    _extract_forward_peer(
                        msg
                    )
                )

                # ------------------------------------------------------------
                # Retrieval relevance
                # ------------------------------------------------------------

                if is_hashtag:

                    requested_hashtag = (
                        hashtag_value.casefold()
                    )

                    matching_hashtags = [
                        tag
                        for tag in hashtags
                        if tag.casefold()
                        == requested_hashtag
                    ]

                    if matching_hashtags:

                        relevance_label = (
                            "lexical"
                        )

                        matched_terms = [
                            f"#{matching_hashtags[0]}"
                        ]

                    else:

                        # Telegram returned this message for the hashtag
                        # search, but the local extractor did not identify
                        # the hashtag. Preserve the event without claiming
                        # an exact lexical match.
                        relevance_label = (
                            "platform_search"
                        )

                        matched_terms = [
                            f"#{hashtag_value}"
                        ]

                else:

                    keyword_lower = (
                        keyword.casefold()
                    )

                    text_lower = (
                        text_for_processing.casefold()
                    )

                    if (
                        keyword_lower
                        and keyword_lower
                        in text_lower
                    ):

                        relevance_label = (
                            "lexical"
                        )

                        matched_terms = [
                            keyword
                        ]

                    else:

                        keyword_terms = [
                            term
                            for term
                            in keyword_lower.split()
                            if term
                        ]

                        partial_match = any(
                            term in text_lower
                            for term in keyword_terms
                        )

                        if partial_match:

                            relevance_label = (
                                "partial_lexical"
                            )

                            matched_terms = [
                                keyword
                            ]

                        else:

                            relevance_label = (
                                "unknown"
                            )

                            matched_terms = []

                # ------------------------------------------------------------
                # Published timestamp
                # ------------------------------------------------------------

                published_at = None

                message_date = getattr(
                    msg,
                    "date",
                    None,
                )

                if message_date is not None:

                    try:

                        published_at = parse_iso(
                            message_date.isoformat()
                        )

                    except Exception:

                        published_at = None

                if not _is_recent_iso(published_at):
                    continue

                # ------------------------------------------------------------
                # Edited timestamp
                # ------------------------------------------------------------

                edited_at = None

                edit_date = getattr(
                    msg,
                    "edit_date",
                    None,
                )

                if edit_date is not None:

                    try:

                        edited_at = parse_iso(
                            edit_date.isoformat()
                        )

                    except Exception:

                        edited_at = None

                # ------------------------------------------------------------
                # Author
                # ------------------------------------------------------------

                post_author = getattr(
                    msg,
                    "post_author",
                    None,
                )

                # Telegram channel posts can expose post_author as a
                # display name without exposing an actual user identity.
                #
                # Never infer an individual identity from that value.

                ch_uname = peer_info.get("username")
                ch_title = peer_info.get("title")
                ch_subs = peer_info.get("participantsCount")
                if ch_uname or ch_title or peer_id is not None:
                    author_id = (
                        f"telegram:channel:{ch_uname.lower()}"
                        if ch_uname
                        else f"telegram:{peer_kind}:{peer_id}"
                    )
                    author_handle = ch_uname
                    author_name = ch_title or (str(post_author) if post_author else ch_uname)
                    if author_id not in seen_profile_ids:
                        seen_profile_ids.add(author_id)
                        author_profiles.append({
                            "authorId": author_id,
                            "platform": "telegram",
                            "authorHandle": author_handle,
                            "authorName": author_name,
                            "authorBio": None,
                            "authorLocation": None,
                            "createdAt": None,
                            "followerCount": ch_subs,
                            "verified": None,
                            "profileImageUrl": None,
                            "observedAt": _utc_now(),
                            "platformData": {
                                "peerKind": peer_kind,
                                "channelUsername": ch_uname,
                                "subscriberCount": ch_subs,
                            },
                        })
                else:
                    author_id = None
                    author_handle = None
                    author_name = (
                        str(post_author)
                        if post_author
                        else None
                    )

                # ------------------------------------------------------------
                # Content fingerprint
                # ------------------------------------------------------------

                try:

                    content_fingerprint = (
                        fingerprint_text(
                            text_for_processing
                        )
                    )

                except Exception:

                    content_fingerprint = None

                if content_fingerprint == "":
                    content_fingerprint = None

                # ------------------------------------------------------------
                # Canonical event
                # ------------------------------------------------------------

                event = make_canonical_event(

                    event_id=event_id,

                    platform="telegram",

                    platform_post_id=event_id,

                    source_layer=(
                        "telegram_channels_search_posts"
                    ),

                    retrieval_query=keyword,

                    discovered_trend=keyword,

                    observed_at=_utc_now(),

                    text=text,

                    title=None,

                    language=None,

                    detected_lang=(
                        detected.get(
                            "lang"
                        )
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
                        content_fingerprint
                    ),

                    author_id=author_id,

                    author_handle=author_handle,

                    author_name=author_name,

                    author_bio=None,

                    author_location=None,

                    published_at=published_at,

                    edited_at=edited_at,

                    likes=None,

                    replies=replies_count,

                    reposts=None,

                    quotes=None,

                    bookmarks=None,

                    views=views,

                    impressions=None,

                    reply_to_id=reply_to_id,

                    reply_to_author_id=None,

                    quote_of_id=None,

                    forward_of_id=forward_of_id,

                    conversation_id=None,

                    platform_data={

                        "peerKind": peer_kind,

                        "peerId": str(
                            peer_id
                        ),

                        "channelId": (
                            str(
                                peer_info[
                                    "channelId"
                                ]
                            )
                            if peer_info[
                                "channelId"
                            ] is not None
                            else None
                        ),

                        "channelUsername": (
                            peer_info[
                                "username"
                            ]
                        ),

                        "channelTitle": (
                            peer_info[
                                "title"
                            ]
                        ),

                        "forwards": forwards,

                        "reactionsTotal": (
                            reactions_total
                        ),

                        "reactions": (
                            reaction_breakdown
                        ),

                        "forwardFromPeer": (
                            forward_from_peer
                        ),
                    },

                    match_type=relevance_label,

                    matched_terms=matched_terms,
                )

                events.append(
                    event
                )

                if len(events) >= limit:

                    stopped_because = (
                        "limit_reached"
                    )

                    break

            # ----------------------------------------------------------------
            # Requested limit reached
            # ----------------------------------------------------------------

            if len(events) >= limit:
                break

            # ----------------------------------------------------------------
            # Telegram returned fewer results than requested
            # ----------------------------------------------------------------

            if used_fallback_search or len(messages) < batch_size:

                stopped_because = (
                    "no_more_results"
                )

                break

            # ----------------------------------------------------------------
            # Advance cursor
            # ----------------------------------------------------------------

            last_msg = messages[-1]

            next_offset_id = getattr(
                last_msg,
                "id",
                None,
            )

            if next_offset_id is None:

                stopped_because = (
                    "pagination_cursor_unavailable"
                )

                break

            if next_offset_id == offset_id:

                stopped_because = (
                    "pagination_cursor_stalled"
                )

                break

            offset_id = next_offset_id

            # ----------------------------------------------------------------
            # Rate offset
            # ----------------------------------------------------------------

            next_rate = getattr(
                result,
                "next_rate",
                None,
            )

            if next_rate is not None:

                try:

                    offset_rate = int(
                        next_rate
                    )

                except (
                    TypeError,
                    ValueError,
                ):

                    pass

            # ----------------------------------------------------------------
            # Peer cursor
            # ----------------------------------------------------------------

            last_peer = getattr(
                last_msg,
                "peer_id",
                None,
            )

            last_channel_id = getattr(
                last_peer,
                "channel_id",
                None,
            )

            if (
                last_channel_id is not None
                and last_channel_id in chats_dict
            ):

                chat = chats_dict[
                    last_channel_id
                ]

                access_hash = getattr(
                    chat,
                    "access_hash",
                    None,
                )

                if access_hash is not None:

                    offset_peer = (
                        InputPeerChannel(
                            chat.id,
                            access_hash,
                        )
                    )

                else:

                    offset_peer = (
                        InputPeerEmpty()
                    )

            else:

                offset_peer = (
                    InputPeerEmpty()
                )

        # Supplement with public t.me/s/ web search if Telethon returned fewer than limit
        if len(events) < limit and time.monotonic() < search_deadline:
            web_profiles: list[dict] = []
            web_events, web_pages = await _fetch_tme_web_search(
                keyword=keyword,
                limit=limit - len(events),
                seen_event_ids=seen_event_ids,
                deadline=search_deadline,
                out_profiles=web_profiles,
            )
            pages_fetched += web_pages
            events.extend(web_events)
            for wp in web_profiles:
                pid = wp.get("authorId")
                if pid and pid not in seen_profile_ids:
                    seen_profile_ids.add(pid)
                    author_profiles.append(wp)
            if len(events) >= limit:
                stopped_because = "limit_reached"

        # --------------------------------------------------------------------
        # Final platform result
        # --------------------------------------------------------------------

        records_collected = len(
            events
        )

        status = (
            "success"
            if records_collected > 0
            else "success_empty"
        )

        return {
            "status": status,

            "events": events,

            "authorProfiles": author_profiles,

            "pagination": {

                "requestedLimit": limit,

                "primaryResultsReturned": (
                    records_collected
                ),

                "relationshipRecordsCollected": 0,

                "recordsCollected": (
                    records_collected
                ),

                "pagesFetched": pages_fetched,

                # SearchPostsRequest does not give this collector a
                # sufficiently reliable boolean continuation signal.
                "hasMore": None,

                "stoppedBecause": (
                    stopped_because
                ),
            },
        }

    # ------------------------------------------------------------------------
    # Rate limit
    # ------------------------------------------------------------------------

    except FloodWaitError as exc:

        logger.error(
            "telegram_search_rate_limited",
            extra={
                "retryAfter": exc.seconds,
            },
        )

        return {
            "status": "rate_limited",

            "error": {
                "type": "rate_limited",
                "message": (
                    "Telegram search request rate limited"
                ),
                "retryAfter": exc.seconds,
            },

            "events": [],

            "pagination": {

                "requestedLimit": limit,

                "primaryResultsReturned": 0,

                "relationshipRecordsCollected": 0,

                "recordsCollected": 0,

                "pagesFetched": pages_fetched
                if "pages_fetched" in locals()
                else 0,

                "hasMore": None,

                "stoppedBecause": (
                    "rate_limited"
                ),
            },
        }

    # ------------------------------------------------------------------------
    # Generic failure (reset stale client & fall back to public t.me/s/ web)
    # ------------------------------------------------------------------------

    except Exception as exc:

        global _tg_client, _tg_connect_cooldown_until
        if isinstance(exc, (ConnectionError, TimeoutError, asyncio.TimeoutError, OSError)):
            _tg_client = None
            _tg_connect_cooldown_until = time.monotonic() + 30.0

        web_profiles: list[dict] = []
        web_events, web_pages = await _fetch_tme_web_search(
            keyword=keyword,
            limit=limit - len(events),
            seen_event_ids=seen_event_ids,
            deadline=search_deadline,
            out_profiles=web_profiles,
        )
        pages_fetched += web_pages
        events.extend(web_events)
        for wp in web_profiles:
            pid = wp.get("authorId")
            if pid and pid not in seen_profile_ids:
                seen_profile_ids.add(pid)
                author_profiles.append(wp)
        if events:
            return {
                "status": "success",
                "events": events,
                "authorProfiles": author_profiles,
                "pagination": {
                    "requestedLimit": limit,
                    "primaryResultsReturned": len(events),
                    "relationshipRecordsCollected": 0,
                    "recordsCollected": len(events),
                    "pagesFetched": pages_fetched,
                    "hasMore": None,
                    "stoppedBecause": (
                        "limit_reached"
                        if len(events) >= limit
                        else "no_more_results"
                    ),
                },
            }

        logger.error(
            "telegram_search_failed",
            extra={
                "errorType": type(exc).__name__,
                "error": str(exc),
            },
        )

        return {
            "status": "error",

            "error": {
                "type": type(exc).__name__,
                "message": (
                    "Telegram search request failed"
                ),
                "retryAfter": None,
            },

            "events": [],

            "pagination": {

                "requestedLimit": limit,

                "primaryResultsReturned": 0,

                "relationshipRecordsCollected": 0,

                "recordsCollected": 0,

                "pagesFetched": (
                    pages_fetched
                    if "pages_fetched" in locals()
                    else 0
                ),

                "hasMore": None,

                "stoppedBecause": (
                    "collection_error"
                ),
            },
        }

"""
Cookie-free multi-source trend discovery for India.

Zero-cost, zero-login trend discovery layers used automatically when X/Twitter
cookies are locked, cooling, or unset (or always when TREND_DISCOVERY_MODE=cookie_free):
1. GetDayTrends India HTML mirror (https://getdaytrends.com/india/)
2. Trends24 India hourly timeline mirror (https://trends24.in/india/)
3. Google Trends India RSS feed (https://trends.google.com/trending/rss?geo=IN)
4. Reddit hot Indian subreddits (via fetch_subreddit + Arctic Shift fallback)
5. Telegram public Indian news/tech channels (via t.me/s/ web preview fallback)

Production rules:
- Real observed upstream topics only; never fabricate mock trends or synthetic volumes.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict
from datetime import datetime, timezone
import html
import re
from urllib.parse import unquote
import xml.etree.ElementTree as ET

import httpx

from app.config import logger
from app.clients.reddit import (
    REDDIT_SUBREDDITS,
    fetch_subreddit,
    get_reddit_client,
)
from app.clients.telegram import (
    _parse_tme_channel_messages,
    _select_indian_telegram_channels,
)
from app.clients.x import fetch_x_trends, get_x_pool_status

_HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-IN,en;q=0.9",
}

GETDAYTRENDS_INDIA_URL = "https://getdaytrends.com/india/"
TRENDS24_INDIA_URL = "https://trends24.in/india/"
GOOGLE_TRENDS_INDIA_RSS_URL = "https://trends.google.com/trending/rss?geo=IN"

_GOOGLE_NS = {"ht": "https://trends.google.com/trending/rss"}

_TREND_STOPWORDS = frozenset({
    "the", "and", "for", "with", "from", "this", "that", "what", "when", "where",
    "who", "why", "how", "are", "was", "were", "has", "have", "had", "will", "would",
    "can", "could", "should", "not", "but", "all", "new", "day", "top", "big", "high",
    "breaking", "breaking news", "watch", "live", "update", "updates", "latest",
    "today", "yesterday", "tomorrow", "here", "video", "photo", "photos", "read",
    "more", "full", "story", "india", "indian", "news", "post", "thread", "megathread",
    "weekly", "daily", "monthly", "dailyupdates", "breakingnews", "newsupdates", "question", "discussion", "opinion", "help", "need",
    "just", "now", "after", "over", "into", "about", "says", "said", "amid", "get",
    "see", "look", "check", "know", "make", "made", "why", "how", "someone", "anyone",
    "everyone", "everything", "something", "nothing", "people", "guys", "friends",
    "join", "follow", "subscribe", "channel", "click", "link", "details", "report",
})


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _parse_compact_volume(raw: str | None) -> int | None:
    """Parse real compact counts like '42.7K tweets', '1.2M', '1000+' cleanly. Never invent numbers."""
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text or "under" in text.lower() or "less" in text.lower():
        return None
    match = re.search(r"(\d+(?:\.\d+)?)\s*([KMB])?\+?", text, re.IGNORECASE)
    if not match:
        return None
    try:
        num = float(match.group(1))
    except ValueError:
        return None
    suffix = (match.group(2) or "").upper()
    mult = {"K": 1_000, "M": 1_000_000, "B": 1_000_000_000}.get(suffix, 1)
    parsed = int(round(num * mult))
    return parsed if parsed > 0 else None


def parse_getdaytrends_html(page_html: str, limit: int = 25, observed_at: str | None = None) -> list[dict]:
    """Parse ranked India X trends from GetDayTrends HTML without any X login cookies."""
    if not page_html:
        return []
    now = observed_at or _utc_now()
    rows = re.findall(
        r"<tr[^>]*>\s*<th[^>]*class=[\"'][^\"']*pos[^\"']*[\"'][^>]*>\s*(\d+)\s*</th>\s*"
        r"<td[^>]*class=[\"'][^\"']*main[^\"']*[\"'][^>]*>(.*?)</td>",
        page_html,
        re.IGNORECASE | re.DOTALL,
    )
    trends: list[dict] = []
    seen: set[str] = set()
    for pos_str, cell_html in rows:
        link_match = re.search(r"<a[^>]*>(.*?)</a>", cell_html, re.IGNORECASE | re.DOTALL)
        if not link_match:
            continue
        raw_label = re.sub(r"<[^>]+>", "", link_match.group(1))
        label = html.unescape(unquote(raw_label)).strip()
        if not label or len(label) < 2:
            continue
        key = label.casefold()
        if key in seen:
            continue
        seen.add(key)

        desc_match = re.search(
            r"<div[^>]*class=[\"'][^\"']*desc[^\"']*[\"'][^>]*>(.*?)</div>",
            cell_html,
            re.IGNORECASE | re.DOTALL,
        )
        vol = None
        if desc_match:
            desc_txt = re.sub(r"<[^>]+>", " ", html.unescape(desc_match.group(1)))
            vol = _parse_compact_volume(desc_txt)

        try:
            rank = int(pos_str)
        except ValueError:
            rank = len(trends) + 1

        trends.append({
            "platform": "x",
            "source": "getdaytrends",
            "label": label,
            "volume": vol,
            "volumeSource": "getdaytrends" if vol is not None else None,
            "rank": rank,
            "observedAt": now,
        })
        if len(trends) >= limit:
            break
    return trends


def parse_trends24_html(
    page_html: str,
    limit: int = 40,
    hours_window: int = 8,
    observed_at: str | None = None,
) -> list[dict]:
    """
    Parse ranked hourly India X trends from Trends24 HTML (https://trends24.in/india/).
    Aggregates recent hourly snapshots so both current rankers and persistent
    earlier-today trends are surfaced without hitting rate limits.
    """
    if not page_html:
        return []
    now = observed_at or _utc_now()
    cards: list[tuple[str | None, str]] = re.findall(
        r"<div[^>]*class=[\"']?[^\"'>]*list-container[^\"'>]*[\"']?[^>]*>.*?"
        r"(?:data-timestamp=[\"']?([0-9.]+)[\"']?[^>]*>)?.*?"
        r"<ol[^>]*class=[\"']?[^\"'>]*trend-card__list[^\"'>]*[\"']?[^>]*>(.*?)</ol>",
        page_html,
        re.IGNORECASE | re.DOTALL,
    )
    if not cards:
        raw_lists = re.findall(
            r"<ol[^>]*class=[\"']?[^\"'>]*trend-card__list[^\"'>]*[\"']?[^>]*>(.*?)</ol>",
            page_html,
            re.IGNORECASE | re.DOTALL,
        )
        cards = [(None, ol_html) for ol_html in raw_lists]

    if not cards:
        return []

    agg: dict[str, dict] = {}
    for card_idx, (ts_raw, ol_html) in enumerate(cards[: max(1, hours_window)]):
        card_observed = now
        if ts_raw:
            try:
                ts_num = float(ts_raw)
                if ts_num > 1_000_000_000:
                    card_observed = (
                        datetime.fromtimestamp(ts_num, tz=timezone.utc)
                        .isoformat()
                        .replace("+00:00", "Z")
                    )
            except (TypeError, ValueError, OSError):
                pass

        items = re.findall(r"<li[^>]*>(.*?)</li>", ol_html, re.IGNORECASE | re.DOTALL)
        for item_idx, li_html in enumerate(items, start=1):
            link_match = re.search(
                r"<a[^>]*class=[\"']?[^\"'>]*trend-link[^\"'>]*[\"']?[^>]*>(.*?)</a>",
                li_html,
                re.IGNORECASE | re.DOTALL,
            ) or re.search(r"<a[^>]*>(.*?)</a>", li_html, re.IGNORECASE | re.DOTALL)
            if not link_match:
                continue
            raw_label = re.sub(r"<[^>]+>", "", link_match.group(1))
            label = html.unescape(unquote(raw_label)).strip()
            if not label or len(label) < 2:
                continue

            vol: int | None = None
            count_match = re.search(
                r"<span[^>]*class=[\"']?[^\"'>]*tweet-count[^\"'>]*[\"']?[^>]*>(.*?)</span>",
                li_html,
                re.IGNORECASE | re.DOTALL,
            )
            data_count_match = re.search(
                r"data-count=[\"']?(\d+)[\"']?",
                li_html,
                re.IGNORECASE,
            )
            if data_count_match:
                try:
                    dc = int(data_count_match.group(1))
                    if dc > 0:
                        vol = dc
                except ValueError:
                    pass
            if vol is None and count_match:
                cnt_txt = re.sub(r"<[^>]+>", " ", html.unescape(count_match.group(1)))
                vol = _parse_compact_volume(cnt_txt)

            key = label.casefold()
            existing = agg.get(key)
            if existing is None:
                agg[key] = {
                    "label": label,
                    "in_latest": card_idx == 0,
                    "hours_seen": 1,
                    "latest_rank": item_idx if card_idx == 0 else 999,
                    "best_rank": item_idx,
                    "volume": vol,
                    "observed_at": card_observed,
                }
            else:
                existing["hours_seen"] += 1
                existing["best_rank"] = min(existing["best_rank"], item_idx)
                if card_idx == 0 and not existing["in_latest"]:
                    existing["in_latest"] = True
                    existing["latest_rank"] = item_idx
                    existing["observed_at"] = card_observed
                if vol is not None and (existing["volume"] is None or vol > existing["volume"]):
                    existing["volume"] = vol

    def _rank_key(entry: dict) -> tuple:
        in_latest = 1 if entry["in_latest"] else 0
        sustained = 1 if entry["hours_seen"] >= 2 else 0
        base_rank = entry["latest_rank"] if entry["in_latest"] else entry["best_rank"]
        score = max(0, 60 - base_rank) + min(entry["hours_seen"], 8) * 7
        return (in_latest, sustained, score, entry["volume"] or 0)

    ranked = sorted(agg.values(), key=_rank_key, reverse=True)[:limit]
    return [
        {
            "platform": "x",
            "source": "trends24",
            "label": entry["label"],
            "volume": entry["volume"],
            "volumeSource": "trends24" if entry["volume"] is not None else None,
            "rank": idx,
            "hoursSeen": entry["hours_seen"],
            "observedAt": entry["observed_at"],
        }
        for idx, entry in enumerate(ranked, start=1)
    ]


def parse_google_trends_rss(rss_xml: str, limit: int = 25, observed_at: str | None = None) -> list[dict]:
    """Parse real-time India search trends from Google Trends RSS."""
    if not rss_xml:
        return []
    now = observed_at or _utc_now()
    root = ET.fromstring(rss_xml)
    trends: list[dict] = []
    seen: set[str] = set()
    for item in root.findall("./channel/item"):
        title = (item.findtext("title") or "").strip()
        if not title or len(title) < 2:
            continue
        key = title.casefold()
        if key in seen:
            continue
        seen.add(key)

        traffic = item.findtext("ht:approx_traffic", default="", namespaces=_GOOGLE_NS)
        vol = _parse_compact_volume(traffic)
        trends.append({
            "platform": "google_trends",
            "source": "google_trends_rss",
            "label": title,
            "volume": vol,
            "volumeSource": "google_trends" if vol is not None else None,
            "rank": len(trends) + 1,
            "observedAt": now,
        })
        if len(trends) >= limit:
            break
    return trends


def parse_trends24_html(
    page_html: str,
    limit: int = 40,
    hours_window: int = 8,
    observed_at: str | None = None,
) -> list[dict]:
    """
    Parse ranked hourly India X trends from Trends24 HTML (https://trends24.in/india/).
    Aggregates recent hourly snapshots so both current rankers and persistent
    earlier-today trends are surfaced without hitting rate limits.
    """
    if not page_html:
        return []
    now = observed_at or _utc_now()
    cards: list[tuple[str | None, str]] = re.findall(
        r"<div[^>]*class=[\"']?[^\"'>]*list-container[^\"'>]*[\"']?[^>]*>.*?"
        r"(?:data-timestamp=[\"']?([0-9.]+)[\"']?[^>]*>)?.*?"
        r"<ol[^>]*class=[\"']?[^\"'>]*trend-card__list[^\"'>]*[\"']?[^>]*>(.*?)</ol>",
        page_html,
        re.IGNORECASE | re.DOTALL,
    )
    if not cards:
        raw_lists = re.findall(
            r"<ol[^>]*class=[\"']?[^\"'>]*trend-card__list[^\"'>]*[\"']?[^>]*>(.*?)</ol>",
            page_html,
            re.IGNORECASE | re.DOTALL,
        )
        cards = [(None, ol_html) for ol_html in raw_lists]

    if not cards:
        return []

    agg: dict[str, dict] = {}
    for card_idx, (ts_raw, ol_html) in enumerate(cards[: max(1, hours_window)]):
        card_observed = now
        if ts_raw:
            try:
                ts_num = float(ts_raw)
                if ts_num > 1_000_000_000:
                    card_observed = (
                        datetime.fromtimestamp(ts_num, tz=timezone.utc)
                        .isoformat()
                        .replace("+00:00", "Z")
                    )
            except (TypeError, ValueError, OSError):
                pass

        items = re.findall(r"<li[^>]*>(.*?)</li>", ol_html, re.IGNORECASE | re.DOTALL)
        for item_idx, li_html in enumerate(items, start=1):
            link_match = re.search(
                r"<a[^>]*class=[\"']?[^\"'>]*trend-link[^\"'>]*[\"']?[^>]*>(.*?)</a>",
                li_html,
                re.IGNORECASE | re.DOTALL,
            ) or re.search(r"<a[^>]*>(.*?)</a>", li_html, re.IGNORECASE | re.DOTALL)
            if not link_match:
                continue
            raw_label = re.sub(r"<[^>]+>", "", link_match.group(1))
            label = html.unescape(unquote(raw_label)).strip()
            if not label or len(label) < 2:
                continue

            vol: int | None = None
            count_match = re.search(
                r"<span[^>]*class=[\"']?[^\"'>]*tweet-count[^\"'>]*[\"']?[^>]*>(.*?)</span>",
                li_html,
                re.IGNORECASE | re.DOTALL,
            )
            data_count_match = re.search(
                r"data-count=[\"']?(\d+)[\"']?",
                li_html,
                re.IGNORECASE,
            )
            if data_count_match:
                try:
                    dc = int(data_count_match.group(1))
                    if dc > 0:
                        vol = dc
                except ValueError:
                    pass
            if vol is None and count_match:
                cnt_txt = re.sub(r"<[^>]+>", " ", html.unescape(count_match.group(1)))
                vol = _parse_compact_volume(cnt_txt)

            key = label.casefold()
            existing = agg.get(key)
            if existing is None:
                agg[key] = {
                    "label": label,
                    "in_latest": card_idx == 0,
                    "hours_seen": 1,
                    "latest_rank": item_idx if card_idx == 0 else 999,
                    "best_rank": item_idx,
                    "volume": vol,
                    "observed_at": card_observed,
                }
            else:
                existing["hours_seen"] += 1
                existing["best_rank"] = min(existing["best_rank"], item_idx)
                if card_idx == 0 and not existing["in_latest"]:
                    existing["in_latest"] = True
                    existing["latest_rank"] = item_idx
                    existing["observed_at"] = card_observed
                if vol is not None and (existing["volume"] is None or vol > existing["volume"]):
                    existing["volume"] = vol

    def _rank_key(entry: dict) -> tuple:
        in_latest = 1 if entry["in_latest"] else 0
        sustained = 1 if entry["hours_seen"] >= 2 else 0
        base_rank = entry["latest_rank"] if entry["in_latest"] else entry["best_rank"]
        score = max(0, 60 - base_rank) + min(entry["hours_seen"], 8) * 7
        return (in_latest, sustained, score, entry["volume"] or 0)

    ranked = sorted(agg.values(), key=_rank_key, reverse=True)[:limit]
    return [
        {
            "platform": "x",
            "source": "trends24",
            "label": entry["label"],
            "volume": entry["volume"],
            "volumeSource": "trends24" if entry["volume"] is not None else None,
            "rank": idx,
            "hoursSeen": entry["hours_seen"],
            "observedAt": entry["observed_at"],
        }
        for idx, entry in enumerate(ranked, start=1)
    ]


_EDGE_STOPWORDS = frozenset({
    "a", "an", "the", "of", "for", "and", "or", "in", "on", "at", "to", "by", "as", "is", "am", "are",
    "was", "were", "be", "been", "has", "have", "had", "do", "does", "did", "will", "would", "can",
    "could", "should", "if", "not", "no", "yes", "this", "that", "these", "those", "my", "your", "our",
    "their", "one", "two", "some", "many", "most", "more", "very", "just", "only", "even", "now", "here",
    "there", "when", "where", "why", "how", "what", "who", "after", "before", "over", "with", "from", "into",
})


def _extract_concise_topics_from_texts(
    items: list[tuple[str, int]],
    *,
    platform: str,
    source: str,
    limit: int = 15,
    observed_at: str | None = None,
) -> list[dict]:
    """
    Derive concise, searchable 1-4 word trending topics from observed titles/messages.
    Scores #Hashtags and multi-word capitalized entities by engagement weight.
    """
    now = observed_at or _utc_now()
    scores: dict[str, int] = defaultdict(int)
    display_form: dict[str, str] = {}

    def _add_candidate(raw: str, weight: int) -> None:
        cleaned = re.sub(r"\s+", " ", raw.strip(" .,;:!?\"'()[]{}-–—|/\\"))
        words = [w for w in cleaned.split(" ") if w]
        while words and not words[0].startswith("#") and words[0].casefold() in _EDGE_STOPWORDS:
            words.pop(0)
        while words and not words[-1].startswith("#") and words[-1].casefold() in _EDGE_STOPWORDS:
            words.pop()
        if not words or len(words) > 4:
            return
        cleaned = " ".join(words)
        if len(cleaned) < 3 or len(cleaned) > 42:
            return
        lower = cleaned.casefold()
        if lower in _TREND_STOPWORDS or lower.lstrip("#") in _TREND_STOPWORDS:
            return
        if lower.startswith("http") or lower.startswith("@"):
            return
        if all(w.lstrip("#").casefold() in _TREND_STOPWORDS or len(w.lstrip("#")) < 2 for w in words):
            return
        if lower not in display_form or (cleaned.startswith("#") and not display_form[lower].startswith("#")):
            display_form[lower] = cleaned
        scores[lower] += max(1, int(weight))

    for text, weight in items:
        if not text:
            continue
        no_urls = re.sub(r"https?://\S+", " ", text)

        # 1) Explicit hashtags carry highest topical clarity
        for tag in re.findall(r"#([A-Za-z0-9_\u0900-\u097F]{2,36})", no_urls):
            _add_candidate(f"#{tag}", weight * 3)

        # 2) Multi-word capitalized named entities / headlines (e.g. "Supreme Court", "Air India", "Reserve Bank")
        for phrase in re.findall(
            r"\b(?:[A-Z][A-Za-z0-9&'-]{1,20}(?:\s+(?:[A-Z][A-Za-z0-9&'-]{1,20}|of|for|and)){1,3})\b",
            no_urls,
        ):
            _add_candidate(phrase, weight * 2)

        # 3) Single distinctive TitleCase/ALLCAPS proper nouns (e.g. "IndiGo", "ISRO", "IPL", "UPI")
        for tok in re.findall(r"\b(?:[A-Z]{2,12}|[A-Z][a-z]{2,14}[A-Z][A-Za-z0-9]{0,12})\b", no_urls):
            _add_candidate(tok, weight)

    ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    out: list[dict] = []
    for idx, (key, total_score) in enumerate(ranked[:limit], start=1):
        out.append({
            "platform": platform,
            "source": source,
            "label": display_form[key],
            "volume": int(total_score),
            "volumeSource": platform,
            "rank": idx,
            "observedAt": now,
        })
    return out


async def fetch_getdaytrends_india(limit: int = 25) -> list[dict]:
    async with httpx.AsyncClient(headers=_HTTP_HEADERS, timeout=12.0, follow_redirects=True) as client:
        resp = await client.get(GETDAYTRENDS_INDIA_URL)
        resp.raise_for_status()
        return parse_getdaytrends_html(resp.text, limit=limit)


async def fetch_trends24_india(limit: int = 40, hours_window: int = 8) -> list[dict]:
    async with httpx.AsyncClient(headers=_HTTP_HEADERS, timeout=12.0, follow_redirects=True) as client:
        resp = await client.get(TRENDS24_INDIA_URL)
        resp.raise_for_status()
        return parse_trends24_html(resp.text, limit=limit, hours_window=hours_window)


async def fetch_google_trends_india(limit: int = 25) -> list[dict]:
    async with httpx.AsyncClient(headers=_HTTP_HEADERS, timeout=12.0, follow_redirects=True) as client:
        resp = await client.get(GOOGLE_TRENDS_INDIA_RSS_URL)
        resp.raise_for_status()
        return parse_google_trends_rss(resp.text, limit=limit)


async def fetch_reddit_trending_topics(limit: int = 15) -> list[dict]:
    """Derive trending India topics from hot Reddit posts (with automatic Arctic Shift fallback)."""
    subs = list(dict.fromkeys([
        "india",
        "IndiaSpeaks",
        "unitedstatesofindia",
        "indiasocial",
        "IndiaTech",
        *[s for s in REDDIT_SUBREDDITS[:4] if s],
    ]))[:5]

    text_items: list[tuple[str, int]] = []
    async with get_reddit_client() as client:
        results = await asyncio.gather(
            *[fetch_subreddit(client, sub, limit=12) for sub in subs],
            return_exceptions=True,
        )
        for res in results:
            if isinstance(res, Exception) or not isinstance(res, dict):
                continue
            children = (res.get("data") or {}).get("children") or []
            for child in children:
                data = child.get("data") if isinstance(child, dict) else None
                if not isinstance(data, dict):
                    continue
                if data.get("stickied"):
                    continue
                title = str(data.get("title") or "").strip()
                if not title:
                    continue
                score = int(data.get("score") or 0)
                comments = int(data.get("num_comments") or 0)
                weight = max(1, score + 2 * comments)
                text_items.append((title, weight))

    return _extract_concise_topics_from_texts(
        text_items,
        platform="reddit",
        source="reddit_hot",
        limit=limit,
    )


async def fetch_telegram_trending_topics(limit: int = 15) -> list[dict]:
    """Derive breaking India topics from public Telegram t.me/s/ channel streams (cookie-free)."""
    channels = _select_indian_telegram_channels("")[:6]
    text_items: list[tuple[str, int]] = []

    async with httpx.AsyncClient(headers=_HTTP_HEADERS, timeout=10.0, follow_redirects=True) as client:
        async def _fetch_one(ch: str) -> list[dict]:
            try:
                resp = await client.get(f"https://t.me/s/{ch}")
                if resp.status_code != 200:
                    return []
                return _parse_tme_channel_messages(resp.text)
            except Exception:
                return []

        batches = await asyncio.gather(*[_fetch_one(ch) for ch in channels], return_exceptions=True)
        for batch in batches:
            if isinstance(batch, Exception) or not isinstance(batch, list):
                continue
            for msg in batch[-12:]:
                txt = str(msg.get("text") or "").strip()
                if not txt:
                    continue
                first_line = txt.split("\n", 1)[0][:220]
                views = int(msg.get("views") or 50)
                text_items.append((first_line, max(1, views // 25)))

    return _extract_concise_topics_from_texts(
        text_items,
        platform="telegram",
        source="telegram_channels",
        limit=limit,
    )


async def discover_trends(mode: str = "auto", limit: int = 20) -> dict:
    """
    Discover real India trending topics across X and free cookie-less sources.

    Modes:
      - 'auto': Try X (only if healthy slot available), then cascade/blend
                GetDayTrends India -> Google Trends IN RSS -> Reddit/Telegram Topics.
      - 'cookie_free': Never touch X cookies; blend GetDayTrends + Google Trends RSS + Reddit/TG.
      - 'x_only': Strict legacy X-only trend discovery.
    """
    clean_mode = (mode or "auto").strip().lower()
    if clean_mode not in {"auto", "cookie_free", "x_only"}:
        clean_mode = "auto"

    limit = max(1, min(int(limit or 20), 50))
    now = _utc_now()
    collected: list[dict] = []
    seen: set[str] = set()
    sources_used: list[str] = []
    warnings: list[str] = []

    def _append_batch(batch: list[dict], source_name: str, max_take: int | None = None) -> int:
        added = 0
        for item in batch:
            if max_take is not None and added >= max_take:
                break
            label = str(item.get("label") or "").strip()
            if not label:
                continue
            key = label.casefold()
            if key in seen:
                continue
            seen.add(key)
            entry = dict(item)
            entry["label"] = label
            entry["observedAt"] = entry.get("observedAt") or now
            entry["rank"] = len(collected) + 1
            collected.append(entry)
            added += 1
            if len(collected) >= limit:
                break
        if added > 0 and source_name not in sources_used:
            sources_used.append(source_name)
        return added

    # 1. Optional primary X attempt when allowed and healthy
    x_status = get_x_pool_status()
    if clean_mode in {"auto", "x_only"}:
        if x_status.get("total", 0) > 0 and x_status.get("healthy", 0) > 0:
            try:
                x_res = await fetch_x_trends()
                _append_batch(x_res.get("trends") or [], "x")
            except Exception as exc:
                msg = f"x_trends_skipped: {exc}"
                warnings.append(msg)
                logger.warning("discover_trends_x_failed", extra={"error": str(exc)})
                if clean_mode == "x_only":
                    raise
        elif clean_mode == "x_only":
            x_res = await fetch_x_trends()
            _append_batch(x_res.get("trends") or [], "x")
        else:
            warnings.append("x_pool_unavailable_or_cooling")

    # 2. Free cookie-less sources (GetDayTrends India + Trends24 India Timeline + Google Trends RSS + Reddit/Telegram)
    if clean_mode != "x_only" and len(collected) < limit:
        web_task_gdt = fetch_getdaytrends_india(limit=max(limit, 25))
        web_task_t24 = fetch_trends24_india(limit=max(limit * 2, 40))
        web_task_gtr = fetch_google_trends_india(limit=limit)
        rd_task = fetch_reddit_trending_topics(limit=limit)
        tg_task = fetch_telegram_trending_topics(limit=limit)

        gdt_res, t24_res, gtr_res, rd_res, tg_res = await asyncio.gather(
            web_task_gdt,
            web_task_t24,
            web_task_gtr,
            rd_task,
            tg_task,
            return_exceptions=True,
        )

        gdt_list = gdt_res if isinstance(gdt_res, list) else []
        t24_list = t24_res if isinstance(t24_res, list) else []
        gtr_list = gtr_res if isinstance(gtr_res, list) else []
        rd_list = rd_res if isinstance(rd_res, list) else []
        tg_list = tg_res if isinstance(tg_res, list) else []

        if isinstance(gdt_res, Exception):
            warnings.append(f"getdaytrends_failed: {gdt_res}")
        if isinstance(t24_res, Exception):
            warnings.append(f"trends24_failed: {t24_res}")
        if isinstance(gtr_res, Exception):
            warnings.append(f"google_trends_failed: {gtr_res}")
        if isinstance(rd_res, Exception):
            warnings.append(f"reddit_topics_failed: {rd_res}")
        if isinstance(tg_res, Exception):
            warnings.append(f"telegram_topics_failed: {tg_res}")

        # Prioritize India X trend mirrors (GetDayTrends + Trends24 ~70%) while preserving cross-platform floor
        remaining = limit - len(collected)
        gtr_quota = 1 if remaining <= 7 else max(1, round(remaining * 0.15))
        rd_quota = 1 if remaining <= 7 else max(1, round(remaining * 0.10))
        tg_quota = 1 if remaining <= 7 else max(1, round(remaining * 0.05))
        x_india_budget = max(1, remaining - gtr_quota - rd_quota - tg_quota)

        gdt_cap = x_india_budget if not t24_list else max(1, round(x_india_budget * 0.65))
        gdt_taken = _append_batch(gdt_list, "getdaytrends", max_take=gdt_cap)
        t24_remaining = max(0, x_india_budget - gdt_taken)
        if t24_remaining > 0 and len(collected) < limit:
            _append_batch(t24_list, "trends24", max_take=t24_remaining)

        if len(collected) < limit:
            _append_batch(gtr_list, "google_trends_rss", max_take=gtr_quota)
        if len(collected) < limit:
            _append_batch(rd_list, "reddit_hot", max_take=rd_quota)
        if len(collected) < limit:
            _append_batch(tg_list, "telegram_channels", max_take=tg_quota)

        # Backfill any remaining capacity prioritizing GetDayTrends & Trends24 India timeline
        for batch, name in (
            (gdt_list, "getdaytrends"),
            (t24_list, "trends24"),
            (gtr_list, "google_trends_rss"),
            (rd_list, "reddit_hot"),
            (tg_list, "telegram_channels"),
        ):
            if len(collected) >= limit:
                break
            _append_batch(batch, name)

    logger.info(
        "trends_discovered",
        extra={
            "mode": clean_mode,
            "count": len(collected),
            "sources": sources_used,
            "warnings": len(warnings),
        },
    )

    return {
        "status": "success" if collected else "success_empty",
        "mode": clean_mode,
        "trends": collected[:limit],
        "sources": sources_used,
        "warnings": warnings,
        "xPoolHealthy": x_status.get("healthy", 0),
    }

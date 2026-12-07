"""
YouTube search and comment scraper for Aperture.

Supports:
  1. Optional official YouTube Data API v3 keys (YOUTUBE_API_KEY, comma-separated rotation).
  2. Cookie-free public web + Innertube fallback (zero login / zero API keys required).

Collects recent relevant videos for a trend in India (gl=IN), extracts top-level
comments and available reply threads, and normalizes them into Aperture's
canonical event and authorProfile contracts.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
import os
import re
import time
from urllib.parse import quote_plus

import httpx

from app.config import YOUTUBE_API_KEYS, logger
from app.processing.bilingual import expand_bilingual_queries
from app.processing.schema import make_canonical_event
from app.processing.text import (
    detect_language,
    extract_hashtags,
    extract_mentions,
    extract_urls,
    filter_recent_events,
    fingerprint_text,
    is_recent_timestamp,
    recent_cutoff_iso,
)

_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8",
}

_REL_TIME_RE = re.compile(
    r"(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago",
    re.IGNORECASE,
)

_YT_API_CURSOR = 0
_YT_API_COOLDOWNS: dict[str, float] = {}


def _utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _youtube_comment_id(video_id: str, comment_id: str) -> str:
    return f"youtube:comment:{video_id}:{comment_id}"


def _youtube_author_id(channel_id: str | None, handle: str | None) -> str | None:
    if channel_id and str(channel_id).strip():
        return f"youtube:{str(channel_id).strip()}"
    if handle and str(handle).strip():
        slug = re.sub(r"[^a-zA-Z0-9._-]+", "", str(handle).lstrip("@").strip())
        if slug:
            return f"youtube:handle:{slug.lower()}"
    return None


def _clean_handle(raw: str | None) -> str | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip().lstrip("@").strip()
    return cleaned or None


def _parse_compact_count(raw: object) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return max(0, int(raw))
    text = str(raw).strip().replace(",", "")
    if not text:
        return None
    m = re.search(
        r"(\d+(?:\.\d+)?)\s*(billion|million|thousand|[KMB])?\b",
        text,
        re.IGNORECASE,
    )
    if not m:
        digits = re.sub(r"[^\d]", "", text)
        return int(digits) if digits else None
    val = float(m.group(1))
    suffix = (m.group(2) or "").lower()
    mult = {
        "k": 1_000,
        "thousand": 1_000,
        "m": 1_000_000,
        "million": 1_000_000,
        "b": 1_000_000_000,
        "billion": 1_000_000_000,
    }.get(suffix, 1)
    return max(0, int(round(val * mult)))


def _parse_youtube_timestamp(raw: str | None) -> str | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.replace("(edited)", "").strip()
    if not cleaned:
        return None
    # Try strict ISO first (Data API v3 returns RFC3339)
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except ValueError:
        pass

    lower = cleaned.lower()
    if "just now" in lower:
        return _utc_now()
    m = _REL_TIME_RE.search(cleaned)
    if not m:
        return None
    qty = int(m.group(1))
    unit = m.group(2).lower()
    deltas = {
        "second": timedelta(seconds=qty),
        "minute": timedelta(minutes=qty),
        "hour": timedelta(hours=qty),
        "day": timedelta(days=qty),
        "week": timedelta(weeks=qty),
        "month": timedelta(days=qty * 30),
        "year": timedelta(days=qty * 365),
    }
    dt = datetime.now(timezone.utc) - deltas.get(unit, timedelta())
    return dt.isoformat().replace("+00:00", "Z")


def _extract_runs_text(obj: object) -> str:
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        if isinstance(obj.get("simpleText"), str):
            return obj["simpleText"]
        runs = obj.get("runs")
        if isinstance(runs, list):
            return "".join(str(r.get("text", "")) for r in runs if isinstance(r, dict))
    return ""


def _build_youtube_event(
    *,
    video_id: str,
    video_title: str,
    video_views: int | None,
    channel_title: str | None,
    channel_id: str | None,
    comment_id: str,
    text: str,
    author_display: str | None,
    author_handle: str | None,
    author_channel_id: str | None,
    author_avatar: str | None,
    published_at: str | None,
    likes: int | None,
    replies: int | None,
    reply_to_comment_id: str | None,
    reply_to_author_id: str | None,
    keyword: str,
    source_layer: str,
    event_id_override: str | None = None,
    extra_urls: list[str] | None = None,
    follower_count: int | None = None,
) -> tuple[dict, dict | None]:
    clean_text = text.strip()
    event_id = event_id_override or _youtube_comment_id(video_id, comment_id)
    author_id = _youtube_author_id(author_channel_id, author_handle or author_display)
    handle = _clean_handle(author_handle) or _clean_handle(author_display)
    detected = detect_language(clean_text)

    combined_for_match = f"{video_title} {clean_text}".casefold()
    kw_lower = keyword.strip().casefold()
    if kw_lower in combined_for_match:
        match_type = "lexical"
        matched_terms = [keyword]
    elif any(tok in combined_for_match for tok in kw_lower.split() if len(tok) >= 2):
        match_type = "partial_lexical"
        matched_terms = [keyword]
    else:
        match_type = "platform_search"
        matched_terms = [keyword]

    urls = list(dict.fromkeys([*(extract_urls(clean_text) or []), *(extra_urls or [])]))
    hashtags = extract_hashtags(clean_text)
    mentions = extract_mentions(clean_text)

    event = make_canonical_event(
        event_id=event_id,
        platform="youtube",
        platform_post_id=event_id,
        source_layer=source_layer,
        retrieval_query=keyword,
        discovered_trend=keyword,
        observed_at=_utc_now(),
        text=clean_text,
        title=video_title[:220] if video_title else None,
        language=None,
        detected_lang=detected.get("lang"),
        language_detection_confidence=detected.get("confidence"),
        hashtags=hashtags,
        mentions=mentions,
        urls=urls,
        attachments=[],
        content_fingerprint=fingerprint_text(clean_text),
        author_id=author_id,
        author_handle=handle,
        author_name=author_display or handle,
        author_bio=None,
        author_location=None,
        published_at=published_at,
        edited_at=None,
        likes=likes,
        replies=replies,
        reposts=None,
        quotes=None,
        bookmarks=None,
        views=video_views,
        impressions=None,
        reply_to_id=(
            _youtube_comment_id(video_id, reply_to_comment_id)
            if reply_to_comment_id
            else None
        ),
        reply_to_author_id=reply_to_author_id,
        quote_of_id=None,
        forward_of_id=None,
        conversation_id=f"youtube:video:{video_id}",
        platform_data={
            "videoId": video_id,
            "videoTitle": video_title,
            "videoUrl": f"https://www.youtube.com/watch?v={video_id}",
            "channelTitle": channel_title,
            "channelId": channel_id,
            "commentId": comment_id,
            "videoViews": video_views,
            "profileImageUrl": author_avatar,
        },
        match_type=match_type,
        matched_terms=matched_terms,
    )

    profile = None
    if author_id:
        profile = {
            "authorId": author_id,
            "platform": "youtube",
            "authorHandle": handle,
            "authorName": author_display or handle,
            "authorBio": None,
            "authorLocation": None,
            "createdAt": None,
            "followerCount": follower_count,
            "verified": None,
            "profileImageUrl": author_avatar,
            "observedAt": _utc_now(),
            "platformData": {
                "channelId": author_channel_id,
                "subscriberCount": follower_count,
            },
        }
    return event, profile


# ─────────────────────────────────────────────────────────────────────────────
# Cookie-free Web + Innertube Scraper
# ─────────────────────────────────────────────────────────────────────────────


def _extract_yt_initial_data(html: str) -> dict:
    for pattern in (
        r"var ytInitialData = (\{.*?\});</script>",
        r'window\["ytInitialData"\] = (\{.*?\});',
    ):
        m = re.search(pattern, html)
        if m:
            try:
                return json.loads(m.group(1))
            except Exception:
                continue
    return {}


def _walk_video_renderers(data: dict, max_videos: int) -> list[dict]:
    videos: list[dict] = []
    seen_ids: set[str] = set()

    def _walk(node: object) -> None:
        if len(videos) >= max_videos:
            return
        if isinstance(node, dict):
            vr = node.get("videoRenderer")
            if isinstance(vr, dict):
                vid = vr.get("videoId")
                if vid and vid not in seen_ids:
                    seen_ids.add(vid)
                    title = _extract_runs_text(vr.get("title"))
                    owner = _extract_runs_text(vr.get("ownerText") or vr.get("longBylineText"))
                    owner_id = None
                    try:
                        runs = (vr.get("ownerText") or vr.get("longBylineText") or {}).get("runs") or []
                        if runs:
                            owner_id = (
                                runs[0]
                                .get("navigationEndpoint", {})
                                .get("browseEndpoint", {})
                                .get("browseId")
                            )
                    except Exception:
                        pass
                    views_txt = _extract_runs_text(vr.get("viewCountText"))
                    pub_txt = _extract_runs_text(vr.get("publishedTimeText"))
                    pub_iso = _parse_youtube_timestamp(pub_txt)
                    if pub_iso and not is_recent_timestamp(pub_iso):
                        return
                    videos.append({
                        "videoId": str(vid),
                        "title": title.strip() or vid,
                        "channelTitle": owner.strip() or None,
                        "channelId": owner_id,
                        "viewCount": _parse_compact_count(views_txt),
                        "publishedAt": pub_iso,
                    })
                    if len(videos) >= max_videos:
                        return
            for val in node.values():
                _walk(val)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(data)
    return videos


def _find_comment_tokens(init_data: dict) -> list[str]:
    tokens: list[str] = []

    def _walk(node: object) -> None:
        if isinstance(node, dict):
            cc = node.get("continuationCommand")
            if isinstance(cc, dict) and cc.get("token"):
                req_type = cc.get("request")
                if not req_type or "WATCH_NEXT" in str(req_type):
                    tokens.append(str(cc["token"]))
            ce = node.get("continuationEndpoint")
            if isinstance(ce, dict):
                ce_cc = ce.get("continuationCommand")
                if isinstance(ce_cc, dict) and ce_cc.get("token"):
                    tokens.append(str(ce_cc["token"]))
            for val in node.values():
                _walk(val)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(init_data)
    return tokens


def _extract_comments_from_next_payload(payload: dict) -> tuple[list[dict], list[str]]:
    """Return (parsed_comments, reply_tokens) from /youtubei/v1/next JSON."""
    parsed: list[dict] = []
    seen_ids: set[str] = set()
    reply_tokens: list[str] = []

    mutations = (
        payload.get("frameworkUpdates", {})
        .get("entityBatchUpdate", {})
        .get("mutations", [])
    )
    if isinstance(mutations, list):
        for mut in mutations:
            if not isinstance(mut, dict):
                continue
            cep = (mut.get("payload") or {}).get("commentEntityPayload")
            if not isinstance(cep, dict):
                continue
            props = cep.get("properties") or {}
            cid = str(props.get("commentId") or "").strip()
            content = ((props.get("content") or {}).get("content") or "").strip()
            if not cid or not content or cid in seen_ids:
                continue
            seen_ids.add(cid)
            author = cep.get("author") or {}
            toolbar = cep.get("toolbar") or {}
            parsed.append({
                "commentId": cid,
                "text": content,
                "authorHandle": author.get("displayName"),
                "authorName": author.get("displayName"),
                "authorChannelId": author.get("channelId"),
                "authorAvatar": author.get("avatarThumbnailUrl"),
                "publishedTime": props.get("publishedTime"),
                "likes": _parse_compact_count(toolbar.get("likeCountNotliked")),
                "replies": _parse_compact_count(toolbar.get("replyCount")),
                "replyToCommentId": props.get("replyToCommentId"),
            })

    # Collect optional reply thread continuation tokens for network edges
    def _find_reply_tokens(node: object) -> None:
        if len(reply_tokens) >= 2:
            return
        if isinstance(node, dict):
            ctr = node.get("commentRepliesRenderer")
            if isinstance(ctr, dict):
                for cont in ctr.get("contents") or []:
                    if not isinstance(cont, dict):
                        continue
                    tok = (
                        cont.get("continuationItemRenderer", {})
                        .get("continuationEndpoint", {})
                        .get("continuationCommand", {})
                        .get("token")
                    )
                    if tok and len(reply_tokens) < 2:
                        reply_tokens.append(str(tok))
            for val in node.values():
                _find_reply_tokens(val)
        elif isinstance(node, list):
            for item in node:
                _find_reply_tokens(item)

    _find_reply_tokens(payload)
    return parsed, reply_tokens


_yt_transcript_cache: dict[str, tuple[float, str]] = {}
_YT_TRANSCRIPT_CACHE_TTL_S = 3600.0
_TRANSCRIPT_NOISE_RE = re.compile(r"\[(?:music|applause|laughter|संगीत|तालियां|हंसी|[^\]]{1,18})\]", re.IGNORECASE)


def _extract_watch_subscriber_count(watch_html: str) -> int | None:
    for pattern in (
        r'"subscriberCountText":\{"accessibility":\{"accessibilityData":\{"label":"([^"]+)"\}\}',
        r'"subscriberCountText":\{"simpleText":"([^"]+)"',
        r'"subscriberCountText":\{[^}]*"simpleText":"([^"]+)"',
    ):
        m = re.search(pattern, watch_html)
        if m:
            cnt = _parse_compact_count(m.group(1))
            if cnt and cnt > 0:
                return cnt
    return None


def _extract_watch_description(watch_html: str) -> str:
    for pattern in (
        r'"attributedDescriptionBodyText":\{"content":"((?:\\.|[^"\\]){1,3000})"',
        r'"shortDescription":"((?:\\.|[^"\\]){1,3000})"',
    ):
        m = re.search(pattern, watch_html)
        if m:
            try:
                return json.loads(f'"{m.group(1)}"')
            except Exception:
                return m.group(1).replace("\\n", "\n")
    return ""


def _extract_watch_publish_date(watch_html: str) -> str | None:
    for pattern in (
        r'"publishDate":"(\d{4}-\d{2}-\d{2}(?:T[^"]+)?)"',
        r'<meta itemprop="datePublished" content="([^"]+)"',
    ):
        m = re.search(pattern, watch_html)
        if m:
            parsed = _parse_youtube_timestamp(m.group(1))
            if parsed:
                return parsed
    return None


def _fetch_transcript_text_sync(video_id: str, max_chars: int = 1400) -> str:
    now = time.monotonic()
    cached = _yt_transcript_cache.get(video_id)
    if cached and cached[0] > now:
        return cached[1]
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
    except ImportError:
        return ""

    langs = ["en", "en-IN", "hi", "ta", "te", "mr", "bn", "ml"]
    text = ""
    try:
        ytt = YouTubeTranscriptApi()
        try:
            fetched = ytt.fetch(video_id, languages=langs)
            raw_parts = [getattr(seg, "text", "") or "" for seg in fetched]
        except Exception:
            tlist = ytt.list(video_id)
            chosen = None
            for tr in tlist:
                chosen = tr
                break
            if chosen is not None:
                fetched = chosen.fetch()
                raw_parts = [getattr(seg, "text", "") or "" for seg in fetched]
            else:
                raw_parts = []

        joined = " ".join(p.strip() for p in raw_parts if p and p.strip())
        cleaned = _TRANSCRIPT_NOISE_RE.sub(" ", joined)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if len(cleaned) >= 40:
            text = cleaned[:max_chars].strip()
    except Exception:
        text = ""

    if len(_yt_transcript_cache) >= 200:
        _yt_transcript_cache.clear()
    _yt_transcript_cache[video_id] = (now + _YT_TRANSCRIPT_CACHE_TTL_S, text)
    return text


async def _fetch_innertube_video_comments(
    client: httpx.AsyncClient,
    video: dict,
    per_video_limit: int,
    include_transcript: bool = True,
) -> tuple[list[dict], list[dict]]:
    vid = video["videoId"]
    rw = await client.get(f"https://www.youtube.com/watch?v={vid}&gl=IN&hl=en")
    if rw.status_code != 200:
        return [], []

    channel_subs = _extract_watch_subscriber_count(rw.text)
    watch_desc = _extract_watch_description(rw.text)
    desc_urls = extract_urls(watch_desc) if watch_desc else []
    video_pub_at = video.get("publishedAt") or _extract_watch_publish_date(rw.text) or _utc_now()

    transcript_task = (
        asyncio.wait_for(asyncio.to_thread(_fetch_transcript_text_sync, vid), timeout=5.0)
        if include_transcript
        else None
    )

    api_key_m = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', rw.text)
    init_data = _extract_yt_initial_data(rw.text)
    tokens = _find_comment_tokens(init_data) if api_key_m else []

    collected_raw: list[dict] = []
    reply_tokens: list[str] = []
    if api_key_m and tokens:
        api_key = api_key_m.group(1)
        next_url = f"https://www.youtube.com/youtubei/v1/next?key={api_key}"
        yt_context = {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250101.00.00",
                "gl": "IN",
                "hl": "en",
            }
        }
        for tok in reversed(tokens[-4:]):
            try:
                rn = await client.post(next_url, json={"context": yt_context, "continuation": tok})
                if rn.status_code != 200:
                    continue
                comments, r_toks = _extract_comments_from_next_payload(rn.json())
                if comments:
                    collected_raw.extend(comments)
                    reply_tokens = r_toks
                    break
            except Exception:
                continue

        if collected_raw and reply_tokens and len(collected_raw) < per_video_limit:
            parent_comment = collected_raw[0]
            parent_author_id = _youtube_author_id(
                parent_comment.get("authorChannelId"),
                parent_comment.get("authorHandle"),
            )
            for rtok in reply_tokens[:1]:
                try:
                    rr = await client.post(next_url, json={"context": yt_context, "continuation": rtok})
                    if rr.status_code != 200:
                        continue
                    rep_comments, _ = _extract_comments_from_next_payload(rr.json())
                    for rc in rep_comments[:4]:
                        if "." in rc["commentId"]:
                            rc["replyToCommentId"] = rc["commentId"].split(".", 1)[0]
                        else:
                            rc["replyToCommentId"] = parent_comment["commentId"]
                        rc["replyToAuthorId"] = parent_author_id
                        collected_raw.append(rc)
                except Exception:
                    continue

    transcript_text = ""
    if transcript_task is not None:
        try:
            transcript_text = await transcript_task
        except Exception:
            transcript_text = ""

    events: list[dict] = []
    profiles: list[dict] = []

    if transcript_text or desc_urls:
        body_text = transcript_text or (watch_desc[:900].strip() if watch_desc else video["title"])
        t_ev, t_prof = _build_youtube_event(
            video_id=vid,
            video_title=video["title"],
            video_views=video.get("viewCount"),
            channel_title=video.get("channelTitle"),
            channel_id=video.get("channelId"),
            comment_id="transcript",
            text=body_text,
            author_display=video.get("channelTitle"),
            author_handle=video.get("channelTitle"),
            author_channel_id=video.get("channelId"),
            author_avatar=None,
            published_at=video_pub_at,
            likes=None,
            replies=len(collected_raw) or None,
            reply_to_comment_id=None,
            reply_to_author_id=None,
            keyword=video["keyword"],
            source_layer="youtube_transcript" if transcript_text else "youtube_video_description",
            event_id_override=f"youtube:transcript:{vid}",
            extra_urls=desc_urls,
            follower_count=channel_subs,
        )
        events.append(t_ev)
        if t_prof:
            profiles.append(t_prof)

    for item in collected_raw[:per_video_limit]:
        ev, prof = _build_youtube_event(
            video_id=vid,
            video_title=video["title"],
            video_views=video.get("viewCount"),
            channel_title=video.get("channelTitle"),
            channel_id=video.get("channelId"),
            comment_id=item["commentId"],
            text=item["text"],
            author_display=item.get("authorName"),
            author_handle=item.get("authorHandle"),
            author_channel_id=item.get("authorChannelId"),
            author_avatar=item.get("authorAvatar"),
            published_at=_parse_youtube_timestamp(item.get("publishedTime")),
            likes=item.get("likes"),
            replies=item.get("replies"),
            reply_to_comment_id=item.get("replyToCommentId"),
            reply_to_author_id=item.get("replyToAuthorId"),
            keyword=video["keyword"],
            source_layer="youtube_innertube_comments",
        )
        events.append(ev)
        if prof:
            profiles.append(prof)
    return events, profiles


async def _fetch_youtube_innertube(keyword: str, limit: int) -> dict:
    clean_q = keyword.strip()
    max_videos = min(5, max(3, (limit + 7) // 8))
    per_video = max(6, min(18, (limit + max_videos - 1) // max_videos + 1))

    videos: list[dict] = []
    async with httpx.AsyncClient(
        timeout=20.0,
        follow_redirects=True,
        headers=_BROWSER_HEADERS,
    ) as client:
        for sp in ("CAI%3D", None):
            params = {"search_query": clean_q, "gl": "IN"}
            if sp:
                params["sp"] = sp
            resp = await client.get("https://www.youtube.com/results", params=params)
            if resp.status_code != 200:
                continue
            init_data = _extract_yt_initial_data(resp.text)
            found = _walk_video_renderers(init_data, max_videos=max_videos)
            for item in found:
                if all(v["videoId"] != item["videoId"] for v in videos):
                    item["keyword"] = clean_q
                    videos.append(item)
            if len(videos) >= max_videos or (videos and sp is None):
                break

        if not videos:
            return {
                "status": "success",
                "events": [],
                "authorProfiles": [],
                "pagination": {
                    "requestedLimit": limit,
                    "primaryResultsReturned": 0,
                    "relationshipRecordsCollected": 0,
                    "recordsCollected": 0,
                    "pagesFetched": 1,
                    "hasMore": False,
                    "stoppedBecause": "no_more_results",
                },
            }

        sem = asyncio.Semaphore(3)

        async def _guarded(v: dict):
            async with sem:
                return await _fetch_innertube_video_comments(client, v, per_video)

        results = await asyncio.gather(*[_guarded(v) for v in videos], return_exceptions=True)

    events: list[dict] = []
    profiles_by_id: dict[str, dict] = {}
    seen_eids: set[str] = set()

    for res in results:
        if isinstance(res, Exception) or not isinstance(res, tuple):
            continue
        vid_events, vid_profiles = res
        for ev in vid_events:
            eid = ev.get("eventId")
            if eid and eid in seen_eids:
                continue
            if eid:
                seen_eids.add(eid)
            events.append(ev)
            if len(events) >= limit:
                break
        for prof in vid_profiles:
            aid = prof.get("authorId")
            if aid and aid not in profiles_by_id:
                profiles_by_id[aid] = prof
        if len(events) >= limit:
            break

    events = filter_recent_events(events)
    active_author_ids = {
        ev.get("author", {}).get("authorId")
        for ev in events
        if ev.get("author", {}).get("authorId")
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
            "pagesFetched": len(videos),
            "hasMore": len(events) >= limit,
            "stoppedBecause": "limit_reached" if len(events) >= limit else "no_more_results",
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
# Optional Official YouTube Data API v3 (Key Rotation + Auto Innertube Fallback)
# ─────────────────────────────────────────────────────────────────────────────


async def _fetch_youtube_data_api(keyword: str, limit: int) -> dict | None:
    global _YT_API_CURSOR
    keys = YOUTUBE_API_KEYS
    if not keys:
        return None

    now = time.monotonic()
    ready = [
        keys[(_YT_API_CURSOR + i) % len(keys)]
        for i in range(len(keys))
        if _YT_API_COOLDOWNS.get(keys[(_YT_API_CURSOR + i) % len(keys)], 0.0) <= now
    ]
    if not ready:
        return None

    max_videos = min(4, max(2, (limit + 9) // 10))
    per_video = max(10, min(25, (limit + max_videos - 1) // max_videos + 2))

    async with httpx.AsyncClient(timeout=15.0) as client:
        for api_key in ready:
            _YT_API_CURSOR = (keys.index(api_key) + 1) % len(keys)
            try:
                sr = await client.get(
                    "https://www.googleapis.com/youtube/v3/search",
                    params={
                        "part": "snippet",
                        "q": keyword,
                        "type": "video",
                        "regionCode": "IN",
                        "order": "relevance",
                        "publishedAfter": recent_cutoff_iso(),
                        "maxResults": max_videos,
                        "key": api_key,
                    },
                )
                if sr.status_code in (403, 429):
                    _YT_API_COOLDOWNS[api_key] = time.monotonic() + 1800.0
                    logger.warning("youtube_api_key_cooldown", extra={"status": sr.status_code})
                    continue
                sr.raise_for_status()
                items = sr.json().get("items") or []
                if not items:
                    return {
                        "status": "success",
                        "events": [],
                        "authorProfiles": [],
                        "pagination": {
                            "requestedLimit": limit,
                            "primaryResultsReturned": 0,
                            "relationshipRecordsCollected": 0,
                            "recordsCollected": 0,
                            "pagesFetched": 1,
                            "hasMore": False,
                            "stoppedBecause": "no_more_results",
                        },
                    }

                events: list[dict] = []
                profiles_by_id: dict[str, dict] = {}
                seen_eids: set[str] = set()

                for item in items:
                    vid = (item.get("id") or {}).get("videoId")
                    snip = item.get("snippet") or {}
                    if not vid:
                        continue
                    tr = await client.get(
                        "https://www.googleapis.com/youtube/v3/commentThreads",
                        params={
                            "part": "snippet,replies",
                            "videoId": vid,
                            "maxResults": per_video,
                            "order": "relevance",
                            "textFormat": "plainText",
                            "key": api_key,
                        },
                    )
                    if tr.status_code in (403, 404):
                        # Comments disabled on this video or quota hit
                        if "commentsDisabled" in tr.text:
                            continue
                        if tr.status_code == 403:
                            _YT_API_COOLDOWNS[api_key] = time.monotonic() + 1800.0
                            break
                        continue
                    if tr.status_code != 200:
                        continue

                    for thread in tr.json().get("items") or []:
                        top_obj = (thread.get("snippet") or {}).get("topLevelComment") or {}
                        top_id = str(top_obj.get("id") or "").strip()
                        tsnip = top_obj.get("snippet") or {}
                        ttext = str(tsnip.get("textDisplay") or "").strip()
                        if not top_id or not ttext:
                            continue
                        top_cid = (tsnip.get("authorChannelId") or {}).get("value")
                        top_author_id = _youtube_author_id(top_cid, tsnip.get("authorDisplayName"))
                        ev, prof = _build_youtube_event(
                            video_id=vid,
                            video_title=str(snip.get("title") or vid),
                            video_views=None,
                            channel_title=snip.get("channelTitle"),
                            channel_id=snip.get("channelId"),
                            comment_id=top_id,
                            text=ttext,
                            author_display=tsnip.get("authorDisplayName"),
                            author_handle=tsnip.get("authorDisplayName"),
                            author_channel_id=top_cid,
                            author_avatar=tsnip.get("authorProfileImageUrl"),
                            published_at=_parse_youtube_timestamp(tsnip.get("publishedAt")),
                            likes=_parse_compact_count(tsnip.get("likeCount")),
                            replies=_parse_compact_count((thread.get("snippet") or {}).get("totalReplyCount")),
                            reply_to_comment_id=None,
                            reply_to_author_id=None,
                            keyword=keyword,
                            source_layer="youtube_data_api_v3",
                        )
                        if ev["eventId"] not in seen_eids:
                            seen_eids.add(ev["eventId"])
                            events.append(ev)
                            if prof and prof["authorId"] not in profiles_by_id:
                                profiles_by_id[prof["authorId"]] = prof

                        # Nested replies provide real replyToAuthorId edges
                        for rep in ((thread.get("replies") or {}).get("comments") or [])[:3]:
                            if len(events) >= limit:
                                break
                            rep_id = str(rep.get("id") or "").strip()
                            rsnip = rep.get("snippet") or {}
                            rtext = str(rsnip.get("textDisplay") or "").strip()
                            if not rep_id or not rtext:
                                continue
                            rcid = (rsnip.get("authorChannelId") or {}).get("value")
                            rev, rprof = _build_youtube_event(
                                video_id=vid,
                                video_title=str(snip.get("title") or vid),
                                video_views=None,
                                channel_title=snip.get("channelTitle"),
                                channel_id=snip.get("channelId"),
                                comment_id=rep_id,
                                text=rtext,
                                author_display=rsnip.get("authorDisplayName"),
                                author_handle=rsnip.get("authorDisplayName"),
                                author_channel_id=rcid,
                                author_avatar=rsnip.get("authorProfileImageUrl"),
                                published_at=_parse_youtube_timestamp(rsnip.get("publishedAt")),
                                likes=_parse_compact_count(rsnip.get("likeCount")),
                                replies=0,
                                reply_to_comment_id=top_id,
                                reply_to_author_id=top_author_id,
                                keyword=keyword,
                                source_layer="youtube_data_api_v3",
                            )
                            if rev["eventId"] not in seen_eids:
                                seen_eids.add(rev["eventId"])
                                events.append(rev)
                                if rprof and rprof["authorId"] not in profiles_by_id:
                                    profiles_by_id[rprof["authorId"]] = rprof

                        if len(events) >= limit:
                            break
                    if len(events) >= limit:
                        break

                events = filter_recent_events(events)
                active_author_ids = {
                    ev.get("author", {}).get("authorId")
                    for ev in events
                    if ev.get("author", {}).get("authorId")
                }
                author_profiles = [p for aid, p in profiles_by_id.items() if aid in active_author_ids]
                return {
                    "status": "success" if events else "success_empty",
                    "events": events[:limit],
                    "authorProfiles": author_profiles,
                    "pagination": {
                        "requestedLimit": limit,
                        "primaryResultsReturned": len(events[:limit]),
                        "relationshipRecordsCollected": 0,
                        "recordsCollected": len(events[:limit]),
                        "pagesFetched": len(items),
                        "hasMore": len(events) >= limit,
                        "stoppedBecause": "limit_reached" if len(events) >= limit else "no_more_results",
                    },
                }
            except httpx.HTTPError as exc:
                logger.warning("youtube_data_api_failed", extra={"error": str(exc)})
                continue
    return None


async def fetch_youtube_search(keyword: str, limit: int = 30) -> dict:
    """
    Search YouTube videos for an Indian trend keyword and extract comment discussions.
    Uses YouTube Data API v3 when YOUTUBE_API_KEY is configured, otherwise cookie-free Innertube.
    Automatically complements sparse non-ASCII/regional queries with bilingual English aliases.
    """
    clean_kw = str(keyword or "").strip()
    if not clean_kw:
        raise ValueError("YouTube search keyword cannot be empty")
    limit = max(1, min(int(limit), 100))

    async def _run_single(q: str) -> dict:
        if YOUTUBE_API_KEYS:
            api_res = await _fetch_youtube_data_api(q, limit)
            if api_res is not None and api_res.get("events"):
                return api_res
        return await _fetch_youtube_innertube(q, limit)

    res = await _run_single(clean_kw)
    events = filter_recent_events(list(res.get("events") or []))
    profiles = list(res.get("authorProfiles") or [])
    bilingual = expand_bilingual_queries(clean_kw)
    latin_alias = bilingual.get("latin")

    if (
        bilingual.get("isNonAscii")
        and latin_alias
        and latin_alias.casefold() != clean_kw.casefold()
        and len(events) < max(4, limit // 2)
    ):
        alt_res = await _run_single(latin_alias)
        seen_eids = {ev.get("eventId") for ev in events if ev.get("eventId")}
        seen_pids = {p.get("authorId") for p in profiles if p.get("authorId")}
        for ev in alt_res.get("events") or []:
            eid = ev.get("eventId")
            if not eid or eid in seen_eids:
                continue
            seen_eids.add(eid)
            if isinstance(ev.get("retrieval"), dict):
                terms = ev["retrieval"].get("matchedTerms") or []
                ev["retrieval"]["matchedTerms"] = list(dict.fromkeys([clean_kw, latin_alias, *terms]))
            events.append(ev)
            if len(events) >= limit:
                break
        for prof in alt_res.get("authorProfiles") or []:
            pid = prof.get("authorId")
            if pid and pid not in seen_pids:
                seen_pids.add(pid)
                profiles.append(prof)
        res = {
            "status": "success" if events else res.get("status", "success_empty"),
            "events": events[:limit],
            "authorProfiles": profiles,
            "pagination": {
                **(res.get("pagination") or {}),
                "primaryResultsReturned": min(limit, len(events)),
                "recordsCollected": min(limit, len(events)),
                "stoppedBecause": "limit_reached" if len(events) >= limit else (res.get("pagination") or {}).get("stoppedBecause", "no_more_results"),
            },
        }

    return res

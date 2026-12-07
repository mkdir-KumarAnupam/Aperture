import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.clients.reddit import (
    _arctic_shift_normalize_query,
    _fetch_arctic_shift_search,
    _fetch_pullpush_submissions,
    _post_matches_query,
)
from app.clients.telegram import (
    _normalize_telegram_search_terms,
    _parse_tme_channel_messages,
    _select_indian_telegram_channels,
)
from app.clients.trends_discovery import (
    _extract_concise_topics_from_texts,
    _parse_compact_volume,
    discover_trends,
    parse_getdaytrends_html,
    parse_google_trends_rss,
    parse_trends24_html,
)
from app.processing.text import expand_trend_search_queries


def test_normalize_query_expands_camelcase_and_strips_punctuation():
    assert _arctic_shift_normalize_query("#vivoX500Series") == "vivo X500 Series"
    assert _arctic_shift_normalize_query("Mrugesh Trading Ltd.") == "Mrugesh Trading Ltd"
    assert _arctic_shift_normalize_query("राजेंद्र प्रसाद") == "राजेंद्र प्रसाद"
    assert _normalize_telegram_search_terms("राजेंद्र प्रसाद") == ["राजेंद्र प्रसाद"]


def test_post_matches_query_partial_and_unicode():
    post_en = {"title": "Bike taxis needed across Ahmedabad commute routes", "selftext": ""}
    assert _post_matches_query(post_en, "Ahmedabad Needs Bike Taxis", allow_partial=False) is False
    assert _post_matches_query(post_en, "Ahmedabad Needs Bike Taxis", allow_partial=True) is True

    post_hi = {"title": "डॉ राजेंद्र प्रसाद की जयंती पर श्रद्धांजलि", "selftext": ""}
    assert _post_matches_query(post_hi, "राजेंद्र प्रसाद", allow_partial=False) is True
    assert _post_matches_query(post_hi, "प्रथम राष्ट्रपति राजेंद्र", allow_partial=True) is True


def test_fetch_pullpush_submissions_parses_and_dedupes(monkeypatch):
    import time
    recent_ts = time.time() - 3600
    old_ts = time.time() - (3 * 365 * 86400)

    async def fake_pullpush_get(client, url):
        return {
            "data": [
                {
                    "id": "abc123",
                    "title": "vivo X500 Series launch camera review",
                    "selftext": "Testing telephoto zoom in India",
                    "subreddit": "IndiaTech",
                    "author": "tech_tester",
                    "created_utc": recent_ts,
                    "score": 42,
                    "num_comments": 5,
                    "permalink": "/r/IndiaTech/comments/abc123/test/",
                    "url": "https://www.reddit.com/r/IndiaTech/comments/abc123/test/",
                },
                {
                    "id": "stale2023",
                    "title": "vivo X500 Series old rumor from 2023",
                    "selftext": "Ancient post on Dec 5 2023",
                    "subreddit": "IndiaTech",
                    "author": "old_user",
                    "created_utc": old_ts,
                },
                {
                    "id": "noise999",
                    "title": "Unrelated post",
                    "selftext": "Nothing here",
                    "subreddit": "funny",
                    "author": "someone",
                    "created_utc": recent_ts - 44,
                },
            ]
        }

    monkeypatch.setattr("app.clients.reddit._pullpush_get", fake_pullpush_get)

    seen = set()
    rows, pages = asyncio.run(
        _fetch_pullpush_submissions(
            client=None,
            clean_kw="vivo X500 Series",
            limit=10,
            deadline=time.monotonic() + 10.0,
            seen_ids=seen,
        )
    )
    assert pages == 2
    assert [r["id"] for r in rows] == ["abc123"]
    assert rows[0]["_aperture_fallback_layer"] == "pullpush_fallback"


def test_arctic_shift_expands_thread_comments_and_skips_automod(monkeypatch):
    import time
    recent_ts = time.time() - 3600

    async def fake_arctic_shift_get(client, url, retry_422=True):
        if "/api/posts/search" in url and "subreddit=india&limit=100" in url:
            return {
                "data": [
                    {
                        "id": "p100",
                        "title": "Punjab flood relief update",
                        "selftext": "Latest ground status",
                        "subreddit": "india",
                        "author": "local_user",
                        "author_fullname": "t2_user1",
                        "created_utc": recent_ts,
                        "score": 120,
                        "num_comments": 10,
                        "permalink": "/r/india/comments/p100/punjab_flood_relief_update/",
                    }
                ]
            }
        if "/api/comments/search" in url and "link_id=t3_p100" in url:
            return {
                "data": [
                    {
                        "id": "c_bot",
                        "author": "AutoModerator",
                        "author_fullname": "t2_bot",
                        "body": "Join Punjab chat",
                        "link_id": "t3_p100",
                        "parent_id": "t3_p100",
                        "score": 999,
                        "subreddit": "india",
                        "created_utc": recent_ts + 6,
                    },
                    {
                        "id": "c_human",
                        "author": "citizen_two",
                        "author_fullname": "t2_cit2",
                        "body": "Relief teams arrived on time.",
                        "link_id": "t3_p100",
                        "parent_id": "t3_p100",
                        "score": 45,
                        "subreddit": "india",
                        "created_utc": recent_ts + 16,
                    },
                ]
            }
        return {"data": []}

    async def fake_pullpush_none(client, clean_kw, limit, deadline, seen_ids):
        return [], 0

    monkeypatch.setattr("app.clients.reddit._arctic_shift_get", fake_arctic_shift_get)
    monkeypatch.setattr("app.clients.reddit._fetch_pullpush_submissions", fake_pullpush_none)

    res = asyncio.run(_fetch_arctic_shift_search(client=None, keyword="Punjab", limit=10))
    ids = [ev["eventId"] for ev in res["events"]]
    assert ids == ["t3_p100", "t1_c_human"]
    assert res["events"][1]["content"]["title"] == "Punjab flood relief update"
    assert res["events"][1]["platformData"]["permalink"] == "/comments/p100/_/c_human/"


def test_bilingual_query_expansion_and_surname_precision():
    from app.processing.bilingual import expand_bilingual_queries

    navy = expand_bilingual_queries("भारतीय नौसेना")
    assert navy["isNonAscii"] is True
    assert navy["latin"] == "Indian Navy"
    assert "Indian Navy" in navy["aliases"]

    rinku = expand_bilingual_queries("रिंकू सिंह")
    assert rinku["latin"] == "Rinku Singh"

    kiyo = expand_bilingual_queries("రాబర్ట్ కియోసాకి")
    assert kiyo["latin"] == "Robert Kiyosaki"

    mal = expand_bilingual_queries("വി.ഡി. സതീശന്")
    assert ".." not in mal["aliases"]

    # Two-token person names must NOT false-match on common surname alone
    assert _post_matches_query({"title": "Manmohan Singh economic reform", "selftext": ""}, "Rinku Singh", allow_partial=True) is False
    assert _post_matches_query({"title": "Rinku Singh finishes match with sixes", "selftext": ""}, "Rinku Singh", allow_partial=True) is True


def test_telegram_channel_selection_and_tme_html_parser():
    finance = _select_indian_telegram_channels("#GrowthStockInFocus")
    assert finance[0] == "moneycontrolcom"
    assert "livemint" in finance

    tech = _select_indian_telegram_channels("#vivoX500Series")
    assert "hindustantimes" in tech or "livemint" in tech
    assert _normalize_telegram_search_terms("#vivoX500Series") == [
        "#vivoX500Series",
        "vivoX500Series",
        "vivo X500 Series",
    ]

    sample_html = """
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="aninews/45123">
        <div class="tgme_widget_message_from_author">ANI News</div>
        <div class="tgme_widget_message_text">Breaking: #AhmedabadNeedsBikeTaxis update<br>Commuters rally today.</div>
        <div class="tgme_widget_message_info">
          <span class="tgme_widget_message_views">12.4K</span>
          <time datetime="2026-12-03T08:15:00+00:00">08:15</time>
        </div>
      </div>
    </div>
    """
    parsed = _parse_tme_channel_messages(sample_html)
    assert len(parsed) == 1
    assert parsed[0]["data_post"] == "aninews/45123"
    assert parsed[0]["views"] == 12400
    assert parsed[0]["author_name"] == "ANI News"
    assert parsed[0]["published_at"] == "2026-12-03T08:15:00+00:00"
    assert parsed[0]["text"] == "Breaking: #AhmedabadNeedsBikeTaxis update\nCommuters rally today."


def test_parse_getdaytrends_and_google_rss():
    assert _parse_compact_volume("42.7K tweets") == 42700
    assert _parse_compact_volume("1000+") == 1000
    assert _parse_compact_volume("Under 10K") is None

    sample_gdt = """
    <table class="table trends"><tbody>
      <tr><th scope="row" class="pos">1</th><td class="main"><a href="/india/trend/%23JSWMotors/">#JSWMotors</a></td></tr>
      <tr><th scope="row" class="pos">2</th><td class="main"><a class="string" href="/india/trend/Tara/">Tara</a><div class="desc"><span class="small text-muted">42.7K tweets</span></div></td></tr>
      <tr><th scope="row" class="pos">3</th><td class="main"><a href="/india/trend/%23कबीर/">#कबीर</a></td></tr>
    </tbody></table>
    """
    gdt = parse_getdaytrends_html(sample_gdt, limit=10)
    assert [(x["rank"], x["label"], x["volume"], x["volumeSource"]) for x in gdt] == [
        (1, "#JSWMotors", None, None),
        (2, "Tara", 42700, "getdaytrends"),
        (3, "#कबीर", None, None),
    ]

    sample_rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0">
      <channel>
        <item><title>ISRO Gaganyaan</title><ht:approx_traffic>50K+</ht:approx_traffic></item>
        <item><title>RBI Repo Rate</title><ht:approx_traffic>1000+</ht:approx_traffic></item>
      </channel>
    </rss>
    """
    gtr = parse_google_trends_rss(sample_rss, limit=10)
    assert [(x["label"], x["volume"], x["volumeSource"]) for x in gtr] == [
        ("ISRO Gaganyaan", 50000, "google_trends"),
        ("RBI Repo Rate", 1000, "google_trends"),
    ]


def test_extract_concise_topics_and_discover_trends_blending(monkeypatch):
    topics = _extract_concise_topics_from_texts(
        [
            ("Breaking News: Supreme Court hears #DigitalPrivacy bill", 120),
            ("Supreme Court issues notice on #DigitalPrivacy petition", 80),
            ("ISRO prepares Gaganyaan orbital test", 90),
        ],
        platform="reddit",
        source="reddit_hot",
        limit=5,
    )
    labels = [t["label"] for t in topics]
    assert "#DigitalPrivacy" in labels
    assert "Supreme Court" in labels
    assert "Breaking News" not in labels

    async def fake_x_trends():
        raise AssertionError("X should not run when cooling/cookie_free")

    async def fake_gdt(limit=25):
        return [
            {"platform": "x", "source": "getdaytrends", "label": "#JSWMotors", "volume": 12000, "volumeSource": "getdaytrends", "rank": 1, "observedAt": "2026-12-05T00:00:00Z"},
            {"platform": "x", "source": "getdaytrends", "label": "Tara", "volume": 42700, "volumeSource": "getdaytrends", "rank": 2, "observedAt": "2026-12-05T00:00:00Z"},
            {"platform": "x", "source": "getdaytrends", "label": "Budget Session", "volume": None, "volumeSource": None, "rank": 3, "observedAt": "2026-12-05T00:00:00Z"},
        ]

    async def fake_gtr(limit=25):
        return [
            {"platform": "google_trends", "source": "google_trends_rss", "label": "Tara", "volume": 5000, "volumeSource": "google_trends", "rank": 1, "observedAt": "2026-12-05T00:00:00Z"},
            {"platform": "google_trends", "source": "google_trends_rss", "label": "ISRO Launch", "volume": 10000, "volumeSource": "google_trends", "rank": 2, "observedAt": "2026-12-05T00:00:00Z"},
        ]

    async def fake_rd(limit=15):
        return [
            {"platform": "reddit", "source": "reddit_hot", "label": "Supreme Court", "volume": 500, "volumeSource": "reddit", "rank": 1, "observedAt": "2026-12-05T00:00:00Z"},
        ]

    async def fake_tg(limit=15):
        return [
            {"platform": "telegram", "source": "telegram_channels", "label": "RBI Policy", "volume": 400, "volumeSource": "telegram", "rank": 1, "observedAt": "2026-12-05T00:00:00Z"},
        ]

    monkeypatch.setattr("app.clients.trends_discovery.get_x_pool_status", lambda: {"total": 1, "healthy": 0, "cooling": 0, "suspended": 1})
    monkeypatch.setattr("app.clients.trends_discovery.fetch_x_trends", fake_x_trends)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_getdaytrends_india", fake_gdt)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_trends24_india", lambda limit=40: asyncio.sleep(0, result=[]))
    monkeypatch.setattr("app.clients.trends_discovery.fetch_google_trends_india", fake_gtr)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_reddit_trending_topics", fake_rd)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_telegram_trending_topics", fake_tg)

    auto_res = asyncio.run(discover_trends(mode="auto", limit=6))
    assert auto_res["status"] == "success"
    assert [t["label"] for t in auto_res["trends"]] == [
        "#JSWMotors",
        "Tara",
        "Budget Session",
        "ISRO Launch",
        "Supreme Court",
        "RBI Policy",
    ]
    assert auto_res["sources"] == ["getdaytrends", "google_trends_rss", "reddit_hot", "telegram_channels"]

    cf_res = asyncio.run(discover_trends(mode="cookie_free", limit=5))
    assert cf_res["mode"] == "cookie_free"
    assert len(cf_res["trends"]) == 5


def test_parse_trends24_timeline_and_failover(monkeypatch):
    sample_t24 = """
    <div id="timeline-container">
      <div class=list-container>
        <h3 class=title data-timestamp=1796638457.0>Latest</h3>
        <ol class=trend-card__list>
          <li><span class=trend-name><a href="https://twitter.com/search?q=%23TelanganaGlobalSummitLive" class=trend-link>#TelanganaGlobalSummitLive</a><span class=tweet-count data-count=""></span></span></li>
          <li><span class=trend-name><a href="https://twitter.com/search?q=%23WilliamEstConcertD3" class=trend-link>#WilliamEstConcertD3</a><span class=tweet-count data-count=194125>194K</span></span></li>
        </ol>
      </div>
      <div class=list-container>
        <h3 class=title data-timestamp=1796634857.0>1h ago</h3>
        <ol class=trend-card__list>
          <li><span class=trend-name><a href="https://twitter.com/search?q=%23BudgetSession" class=trend-link>#BudgetSession</a><span class=tweet-count data-count=55000>55K</span></span></li>
          <li><span class=trend-name><a href="https://twitter.com/search?q=%23TelanganaGlobalSummitLive" class=trend-link>#TelanganaGlobalSummitLive</a><span class=tweet-count data-count=22000>22K</span></span></li>
        </ol>
      </div>
      <div class=list-container>
        <h3 class=title data-timestamp=1796631257.0>2h ago</h3>
        <ol class=trend-card__list>
          <li><span class=trend-name><a href="https://twitter.com/search?q=%23BudgetSession" class=trend-link>#BudgetSession</a><span class=tweet-count data-count=""></span></span></li>
        </ol>
      </div>
    </div>
    """
    parsed = parse_trends24_html(sample_t24, limit=10, hours_window=6)
    by_label = {item["label"]: item for item in parsed}
    assert by_label["#TelanganaGlobalSummitLive"]["hoursSeen"] == 2
    assert by_label["#TelanganaGlobalSummitLive"]["volume"] == 22000
    assert by_label["#WilliamEstConcertD3"]["volume"] == 194125
    # Persistent earlier-today trend is preserved even when absent from latest card
    assert by_label["#BudgetSession"]["hoursSeen"] == 2
    assert by_label["#BudgetSession"]["volumeSource"] == "trends24"

    async def fail_gdt(limit=25):
        raise RuntimeError("429 Too Many Requests")

    async def ok_t24(limit=40):
        return parsed

    async def empty_async(*args, **kwargs):
        return []

    monkeypatch.setattr("app.clients.trends_discovery.get_x_pool_status", lambda: {"total": 1, "healthy": 0, "cooling": 0, "suspended": 1})
    monkeypatch.setattr("app.clients.trends_discovery.fetch_getdaytrends_india", fail_gdt)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_trends24_india", ok_t24)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_google_trends_india", empty_async)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_reddit_trending_topics", empty_async)
    monkeypatch.setattr("app.clients.trends_discovery.fetch_telegram_trending_topics", empty_async)

    res = asyncio.run(discover_trends(mode="cookie_free", limit=5))
    assert res["status"] == "success"
    assert res["sources"] == ["trends24"]
    assert "#TelanganaGlobalSummitLive" in [t["label"] for t in res["trends"]]
    assert any("getdaytrends_failed" in w for w in res["warnings"])


def test_expand_trend_search_queries_and_fallback_merge():
    import daemon

    q1 = expand_trend_search_queries("#TelanganaGlobalSummitLive")
    assert q1["primaryPhrase"] == "Telangana Global Summit"
    assert q1["isCompoundHashtag"] is True
    assert "Telangana Global Summit Live" in q1["fallbacks"]

    q2 = expand_trend_search_queries("#AP1stStateToRatifyWomensBill")
    assert q2["primaryPhrase"] == "AP 1st State To Ratify Womens Bill"
    assert "Womens Bill" in q2["fallbacks"]

    q3 = expand_trend_search_queries("#NariSamman_BiharKiPahchan")
    assert q3["primaryPhrase"] == "Nari Samman Bihar Ki Pahchan"
    assert q3["fallbacks"]

    q4 = expand_trend_search_queries("#vivoX500Series")
    assert q4["primaryPhrase"] == "vivo X500 Series"

    assert daemon.reddit_query("#TelanganaGlobalSummitLive") == "Telangana Global Summit"

    merged_ev, merged_prof, blk = daemon._merge_platform_fallback_runs(
        [{"eventId": "e1", "author": {"authorId": "a1"}}],
        [{"authorId": "a1"}],
        {"status": "success_empty", "pagination": {"recordsCollected": 0}},
        [
            (
                [
                    {"eventId": "e1", "author": {"authorId": "a1"}},
                    {"eventId": "e2", "author": {"authorId": "a2"}},
                ],
                [{"authorId": "a1"}, {"authorId": "a2"}],
                {"status": "success"},
            )
        ],
        cap_limit=5,
    )
    assert [e["eventId"] for e in merged_ev] == ["e1", "e2"]
    assert [p["authorId"] for p in merged_prof] == ["a1", "a2"]
    assert blk["status"] == "success"
    assert blk["pagination"]["recordsCollected"] == 2


def test_scrape_recency_filters_drop_historical_posts():
    from datetime import datetime, timedelta, timezone
    from app.clients.telegram import _is_recent_iso
    from app.clients.x import _with_recent_since
    from app.clients.youtube import _parse_youtube_timestamp
    from app.processing.text import filter_recent_events, is_recent_timestamp

    now = datetime.now(timezone.utc)
    fresh_iso = (now - timedelta(hours=3)).isoformat().replace("+00:00", "Z")
    old_2023_iso = "2023-12-05T12:00:00Z"
    yt_old_3yr = _parse_youtube_timestamp("3 years ago")

    assert is_recent_timestamp(fresh_iso) is True
    assert is_recent_timestamp(old_2023_iso) is False
    assert is_recent_timestamp(yt_old_3yr) is False
    assert is_recent_timestamp(None) is False
    assert _is_recent_iso(old_2023_iso) is False
    assert _is_recent_iso(None) is False
    assert "since:" in _with_recent_since("Rahul Gandhi")

    filtered = filter_recent_events([
        {"eventId": "fresh", "time": {"publishedAt": fresh_iso}},
        {"eventId": "stale_2023", "time": {"publishedAt": old_2023_iso}},
        {"eventId": "stale_yt", "time": {"publishedAt": yt_old_3yr}},
        {"eventId": "missing_ts", "time": {"publishedAt": None}},
    ])
    assert [ev["eventId"] for ev in filtered] == ["fresh"]


def test_syndication_harvest_youtube_transcript_and_non_x_enrichment(monkeypatch):
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from app.clients.telegram import _parse_tme_channel_subscribers
    from app.clients.x import extract_tweet_ids_from_events, hydrate_syndication_tweets
    from app.clients.youtube import (
        _build_youtube_event,
        _extract_watch_subscriber_count,
        _parse_compact_count,
    )

    # 1. Extract embedded X status URLs across Reddit/Telegram/YouTube payloads
    ids = extract_tweet_ids_from_events([
        {"urls": ["https://x.com/ANI/status/1865000000000000001?s=20"]},
        {"content": {"text": "Watch reaction: https://twitter.com/PIB_India/status/1865000000000000002"}},
        {"urls": ["https://x.com/ANI/status/1865000000000000001"]},
    ])
    assert ids == ["1865000000000000001", "1865000000000000002"]

    fresh_x_date = datetime.now(timezone.utc).strftime("%a %b %d %H:%M:%S +0000 %Y")

    async def fake_syn(tid):
        return SimpleNamespace(
            id=tid,
            text="Telangana Global Summit keynote announced",
            full_text="Telangana Global Summit keynote announced",
            created_at=fresh_x_date,
            created_at_datetime=None,
            favorite_count=120,
            retweet_count=35,
            reply_count=12,
            quote_count=None,
            bookmark_count=None,
            view_count=None,
            lang="en",
            hashtags=["TelanganaGlobalSummitLive"],
            media=None,
            urls=[],
            user=SimpleNamespace(
                id="99887766",
                screen_name="ANI",
                name="ANI",
                description="News agency",
                location="New Delhi, India",
                followers_count=8500000,
                following_count=100,
                statuses_count=1000,
                verified=True,
                created_at=None,
                profile_image_url=None,
                pinned_tweet_ids=None,
            ),
            in_reply_to=None,
            in_reply_to_user_id=None,
            quote=None,
            quoted_tweet=None,
            retweeted_tweet=None,
            possibly_sensitive=False,
            _data={},
        )

    monkeypatch.setattr("app.clients.x._fetch_syndication_tweet_async", fake_syn)
    syn_res = asyncio.run(hydrate_syndication_tweets(["1865000000000000001"], keyword="Telangana Global Summit", limit=5))
    assert syn_res["status"] == "success"
    assert syn_res["events"][0]["platform"] == "x"
    assert syn_res["events"][0]["source"]["sourceLayer"] == "syndication_harvest"
    assert syn_res["authorProfiles"][0]["followerCount"] == 8500000

    # 2. Telegram channel subscriber parser
    tg_html = '<div class="tgme_channel_info_counter"><span class="counter_value">121K</span> <span class="counter_type">subscribers</span></div>'
    assert _parse_tme_channel_subscribers(tg_html) == 121000

    # 3. YouTube subscriber + transcript event builder
    assert _parse_compact_count("27.5 million subscribers") == 27500000
    yt_html = '{"subscriberCountText":{"accessibility":{"accessibilityData":{"label":"27.5 million subscribers"}},"simpleText":"27.5M subscribers"}}'
    assert _extract_watch_subscriber_count(yt_html) == 27500000
    t_ev, t_prof = _build_youtube_event(
        video_id="vid12345678",
        video_title="Budget debate",
        video_views=50000,
        channel_title="NDTV India",
        channel_id="UC123",
        comment_id="transcript",
        text="Full spoken briefing covering infrastructure growth and fiscal deficit.",
        author_display="NDTV India",
        author_handle="NDTV India",
        author_channel_id="UC123",
        author_avatar=None,
        published_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        likes=None,
        replies=5,
        reply_to_comment_id=None,
        reply_to_author_id=None,
        keyword="Budget",
        source_layer="youtube_transcript",
        event_id_override="youtube:transcript:vid12345678",
        follower_count=27500000,
    )
    assert t_ev["eventId"] == "youtube:transcript:vid12345678"
    assert t_prof["followerCount"] == 27500000

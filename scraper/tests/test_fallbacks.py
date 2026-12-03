import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.clients.reddit import (
    _arctic_shift_normalize_query,
    _fetch_pullpush_submissions,
    _post_matches_query,
)
from app.clients.telegram import (
    _normalize_telegram_search_terms,
    _parse_tme_channel_messages,
    _select_indian_telegram_channels,
)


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
    async def fake_pullpush_get(client, url):
        return {
            "data": [
                {
                    "id": "abc123",
                    "title": "vivo X500 Series launch camera review",
                    "selftext": "Testing telephoto zoom in India",
                    "subreddit": "IndiaTech",
                    "author": "tech_tester",
                    "created_utc": 1791832644.0,
                    "score": 42,
                    "num_comments": 5,
                    "permalink": "/r/IndiaTech/comments/abc123/test/",
                    "url": "https://www.reddit.com/r/IndiaTech/comments/abc123/test/",
                },
                {
                    "id": "noise999",
                    "title": "Unrelated post",
                    "selftext": "Nothing here",
                    "subreddit": "funny",
                    "author": "someone",
                    "created_utc": 1791832600.0,
                },
            ]
        }

    monkeypatch.setattr("app.clients.reddit._pullpush_get", fake_pullpush_get)
    import time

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


def test_telegram_channel_selection_and_tme_html_parser():
    finance = _select_indian_telegram_channels("#GrowthStockInFocus")
    assert finance[0] == "moneycontrol"
    assert "livemint" in finance

    tech = _select_indian_telegram_channels("#vivoX500Series")
    assert tech[0] == "beebom"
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

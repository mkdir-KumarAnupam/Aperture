import asyncio
import sys
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.clients import x as xc


def test_auto_backend_fails_over_when_twitterapi_slots_exhausted(monkeypatch):
    fake_api_slots = [
        xc.TwitterApiIoSlot(label="key-1", api_key="k1", exhausted=True, cooldown_until=time.monotonic() + 600.0),
    ]
    fake_x_slots = [
        xc.XAccountSlot(label="primary", auth_token="at", ct0="ct"),
    ]
    monkeypatch.setattr(xc, "X_PROVIDER", "auto")
    monkeypatch.setattr(xc, "_ensure_twitterapi_slots", lambda: fake_api_slots)
    monkeypatch.setattr(xc, "_ensure_x_slots", lambda: fake_x_slots)

    assert xc._has_available_twitterapi_slot() is False
    assert xc._resolve_x_backend() == "twikit"

    # Once API slot cools down and resets, auto picks twitterapi_io again
    fake_api_slots[0].cooldown_until = time.monotonic() - 1.0
    assert xc._has_available_twitterapi_slot() is True
    assert xc._resolve_x_backend() == "twitterapi_io"


def test_fetch_x_tweets_cascades_and_caches(monkeypatch):
    xc._x_search_cache.clear()
    fake_api_slots = [
        xc.TwitterApiIoSlot(label="key-1", api_key="k1", exhausted=False, cooldown_until=0.0),
    ]
    fake_x_slots = [
        xc.XAccountSlot(label="primary", auth_token="at", ct0="ct"),
    ]
    monkeypatch.setattr(xc, "X_PROVIDER", "auto")
    monkeypatch.setattr(xc, "X_SEARCH_CACHE_TTL_S", 900)
    monkeypatch.setattr(xc, "_ensure_twitterapi_slots", lambda: fake_api_slots)
    monkeypatch.setattr(xc, "_ensure_x_slots", lambda: fake_x_slots)

    async def fail_twitterapi(kw, lim):
        raise RuntimeError("credits exhausted")

    twikit_calls = 0

    async def fake_twikit_rot(op, call_fn, enforce_spacing=False):
        nonlocal twikit_calls
        twikit_calls += 1
        return [
            SimpleNamespace(
                id="2129704781736264148",
                text="Fresh test post on India economy",
                full_text="Fresh test post on India economy",
                created_at="Sun Dec 06 18:00:00 +0000 2026",
                created_at_datetime=None,
                favorite_count=5,
                retweet_count=1,
                reply_count=0,
                quote_count=0,
                bookmark_count=0,
                view_count=50,
                lang="en",
                hashtags=[],
                media=None,
                urls=[],
                user=SimpleNamespace(
                    id="99",
                    screen_name="tester",
                    name="Tester",
                    verified=False,
                    followers_count=100,
                    following_count=10,
                    statuses_count=50,
                    profile_image_url="",
                    description="",
                    location="India",
                    created_at=None,
                ),
                in_reply_to=None,
                in_reply_to_user_id=None,
                quote=None,
                quoted_tweet=None,
                retweeted_tweet=None,
                possibly_sensitive=False,
                _data={},
            )
        ]

    monkeypatch.setattr(xc, "_fetch_twitterapi_io_tweets", fail_twitterapi)
    monkeypatch.setattr(xc, "_run_with_x_rotation", fake_twikit_rot)
    monkeypatch.setattr(xc, "filter_recent_events", lambda evs: evs)

    res1 = asyncio.run(xc.fetch_x_tweets("India economy", limit=5))
    res2 = asyncio.run(xc.fetch_x_tweets("India economy", limit=5))
    assert res1["status"] == "success"
    assert len(res1["events"]) == 1
    assert twikit_calls == 1, "Second identical call within TTL must hit _x_search_cache"
    assert res2["events"][0]["eventId"] == res1["events"][0]["eventId"]

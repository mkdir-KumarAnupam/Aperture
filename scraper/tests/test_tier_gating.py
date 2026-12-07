import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import daemon


def test_progressive_tier_gating_5_10_15():
    """Verify progressive 5 -> 10 -> 15 unlocking and multi-timestamp gate."""
    orig_redis = daemon.redis_client
    orig_tiered = daemon.TIERED_SCRAPING_ENABLED
    orig_breakpoints = list(daemon.TIER_BREAKPOINTS)
    orig_min_events = daemon.TIER_MIN_EVENTS
    orig_min_collections = daemon.TIER_MIN_COLLECTIONS
    orig_max_attempts = daemon.TIER_MAX_ATTEMPTS
    daemon.redis_client = None
    daemon.TIERED_SCRAPING_ENABLED = True
    daemon.TIER_BREAKPOINTS = [5, 10, 15]
    daemon.TIER_MIN_EVENTS = 30
    daemon.TIER_MIN_COLLECTIONS = 2
    daemon.TIER_MAX_ATTEMPTS = 4
    daemon._local_tier_stats.clear()
    try:
        trends = [{"label": f"Trend_{i}"} for i in range(1, 16)]
        slices = daemon._build_tier_slices(trends)
        assert [(s[0], s[1], len(s[2])) for s in slices] == [
            (1, 5, 5),
            (6, 10, 5),
            (11, 15, 5),
        ]

        ok, ready, missing = daemon._evaluate_tier_gate(slices[0][2])
        assert not ok and ready == 0 and len(missing) == 5

        # High single-collection volume must still lock until TIER_MIN_COLLECTIONS >= 2
        for i in range(1, 6):
            daemon._record_tier_stat(f"Trend_{i}", 50)
        ok, ready, _ = daemon._evaluate_tier_gate(slices[0][2])
        assert not ok and ready == 0

        # Second collection unlocks Top 5 -> 10 while keeping 6-10 locked
        for i in range(1, 6):
            daemon._record_tier_stat(f"Trend_{i}", 10)
        ok5, ready5, _ = daemon._evaluate_tier_gate(slices[0][2])
        ok10, ready10, missing10 = daemon._evaluate_tier_gate(slices[1][2])
        assert ok5 and ready5 == 5
        assert not ok10 and ready10 == 0 and len(missing10) == 5

        # Max-attempts safety cap prevents one quiet trend from starving 11-15
        for i in range(6, 10):
            daemon._record_tier_stat(f"Trend_{i}", 20)
            daemon._record_tier_stat(f"Trend_{i}", 15)
        for _ in range(daemon.TIER_MAX_ATTEMPTS):
            daemon._record_tier_stat("Trend_10", 2)
        ok10, ready10, _ = daemon._evaluate_tier_gate(slices[1][2])
        assert ok10 and ready10 == 5
    finally:
        daemon.redis_client = orig_redis
        daemon.TIERED_SCRAPING_ENABLED = orig_tiered
        daemon.TIER_BREAKPOINTS = orig_breakpoints
        daemon.TIER_MIN_EVENTS = orig_min_events
        daemon.TIER_MIN_COLLECTIONS = orig_min_collections
        daemon.TIER_MAX_ATTEMPTS = orig_max_attempts
        daemon._local_tier_stats.clear()

-- ============================================================================
-- 010_narrative_stance_indexes.sql
-- Composite index on narrative_event_links(narrative_id, stance, sentiment_label)
-- so Browse & Detail narrative stance/sentiment aggregations aggregate per-post
-- classifications quickly without sequential scans.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_narrative_event_links_narrative_stance
    ON narrative_event_links (narrative_id, stance, sentiment_label);

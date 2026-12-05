-- ============================================================================
-- 009_coordination_detection.sql
-- Deterministic Bot & Coordinated Campaign Detection schema:
--   1. events.script_fingerprint for normalized copy-paste / toolkit clustering
--   2. authors.bot_likelihood & coordination_flags for account footprint metrics
--   3. trend_coordination_snapshots for per-trend Coordination Index & evidence
--   4. narrative_pool_coordination for per-narrative cluster rollups
-- All statements use IF NOT EXISTS so they remain idempotent against live DBs.
-- ============================================================================

ALTER TABLE events
    ADD COLUMN IF NOT EXISTS script_fingerprint TEXT;

CREATE INDEX IF NOT EXISTS idx_events_script_fingerprint
    ON events (script_fingerprint)
    WHERE script_fingerprint IS NOT NULL;

ALTER TABLE authors
    ADD COLUMN IF NOT EXISTS bot_likelihood NUMERIC(5, 2),
    ADD COLUMN IF NOT EXISTS coordination_flags JSONB;

CREATE INDEX IF NOT EXISTS idx_authors_bot_likelihood
    ON authors (bot_likelihood DESC)
    WHERE bot_likelihood IS NOT NULL;

CREATE TABLE IF NOT EXISTS trend_coordination_snapshots (
    trend_id               UUID PRIMARY KEY REFERENCES trends(id) ON DELETE CASCADE,
    coordination_score     NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (coordination_score >= 0 AND coordination_score <= 100),
    authenticity_label     TEXT NOT NULL DEFAULT 'Organic'
                           CHECK (authenticity_label IN ('Organic', 'Mixed', 'Coordinated Push')),
    campaign_type          TEXT NOT NULL DEFAULT 'organic',
    confidence             NUMERIC(4, 3) NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
    signals                JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence               JSONB NOT NULL DEFAULT '{}'::jsonb,
    analyzed_event_count   INTEGER NOT NULL DEFAULT 0 CHECK (analyzed_event_count >= 0),
    analyzed_author_count  INTEGER NOT NULL DEFAULT 0 CHECK (analyzed_author_count >= 0),
    analyzed_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trend_coordination_score
    ON trend_coordination_snapshots (coordination_score DESC, analyzed_at DESC);

CREATE INDEX IF NOT EXISTS idx_trend_coordination_label
    ON trend_coordination_snapshots (authenticity_label, coordination_score DESC);

CREATE TABLE IF NOT EXISTS narrative_pool_coordination (
    pool_id                UUID PRIMARY KEY REFERENCES narrative_pools(id) ON DELETE CASCADE,
    coordination_score     NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (coordination_score >= 0 AND coordination_score <= 100),
    authenticity_label     TEXT NOT NULL DEFAULT 'Organic'
                           CHECK (authenticity_label IN ('Organic', 'Mixed', 'Coordinated Push')),
    campaign_type          TEXT NOT NULL DEFAULT 'organic',
    confidence             NUMERIC(4, 3) NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
    signals                JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence               JSONB NOT NULL DEFAULT '{}'::jsonb,
    trend_count            INTEGER NOT NULL DEFAULT 0 CHECK (trend_count >= 0),
    flagged_trend_count    INTEGER NOT NULL DEFAULT 0 CHECK (flagged_trend_count >= 0),
    analyzed_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_pool_coordination_score
    ON narrative_pool_coordination (coordination_score DESC, analyzed_at DESC);

CREATE INDEX IF NOT EXISTS idx_narrative_pool_coordination_label
    ON narrative_pool_coordination (authenticity_label, coordination_score DESC);

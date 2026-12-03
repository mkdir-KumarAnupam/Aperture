-- ============================================================================
-- 005_narrative_intelligence.sql
-- Global narrative identities, trend associations, batch classification logs,
-- evidence-based event associations, and narrative-level snapshots.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narratives (
    id              UUID PRIMARY KEY,
    title           TEXT NOT NULL,
    description     TEXT NOT NULL,
    normalized_key  TEXT NOT NULL,
    keywords        JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_narratives_normalized_key
    ON narratives (normalized_key);

CREATE TABLE IF NOT EXISTS narrative_trend_links (
    narrative_id          UUID NOT NULL REFERENCES narratives(id) ON DELETE CASCADE,
    trend_id              UUID NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
    first_seen_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    batch_count           INTEGER NOT NULL DEFAULT 0,
    relevant_event_count  INTEGER NOT NULL DEFAULT 0,
    latest_sentiment      TEXT,
    latest_stance         TEXT,
    PRIMARY KEY (narrative_id, trend_id)
);

CREATE INDEX IF NOT EXISTS idx_narrative_trend_links_trend
    ON narrative_trend_links (trend_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS narrative_batches (
    id                    UUID PRIMARY KEY,
    collection_id         UUID REFERENCES collections(id) ON DELETE CASCADE,
    trend_id              UUID NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
    batch_index           INTEGER NOT NULL DEFAULT 0,
    batch_key             TEXT NOT NULL UNIQUE,
    status                TEXT NOT NULL CHECK (
                            status IN ('matched', 'proposed', 'mixed', 'unmatched', 'insufficient_evidence', 'failed')
                          ),
    primary_narrative_id  UUID REFERENCES narratives(id) ON DELETE SET NULL,
    confidence            NUMERIC,
    relevance             NUMERIC,
    stance                TEXT,
    sentiment_result      TEXT,
    affect                JSONB,
    distribution          JSONB,
    event_count           INTEGER NOT NULL DEFAULT 0,
    meta                  JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_batches_trend_created
    ON narrative_batches (trend_id, created_at DESC);

CREATE TABLE IF NOT EXISTS narrative_event_links (
    narrative_id     UUID NOT NULL REFERENCES narratives(id) ON DELETE CASCADE,
    event_id         UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    trend_id         UUID NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
    batch_id         UUID REFERENCES narrative_batches(id) ON DELETE SET NULL,
    relevance        NUMERIC NOT NULL DEFAULT 0.5,
    sentiment_label  TEXT,
    stance           TEXT,
    is_estimate      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (narrative_id, event_id, trend_id)
);

CREATE INDEX IF NOT EXISTS idx_narrative_event_links_trend_narrative
    ON narrative_event_links (trend_id, narrative_id, relevance DESC);

CREATE TABLE IF NOT EXISTS narrative_snapshots (
    id                    UUID PRIMARY KEY,
    narrative_id          UUID NOT NULL REFERENCES narratives(id) ON DELETE CASCADE,
    trend_id              UUID NOT NULL REFERENCES trends(id) ON DELETE CASCADE,
    snapshot_id           UUID NOT NULL REFERENCES trend_snapshots(id) ON DELETE CASCADE,
    captured_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    batch_volume          INTEGER NOT NULL DEFAULT 0,
    relevant_event_count  INTEGER NOT NULL DEFAULT 0,
    affect                JSONB,
    distribution          JSONB,
    sentiment_result      TEXT,
    stance                TEXT,
    growth_pct            NUMERIC,
    UNIQUE (narrative_id, snapshot_id)
);

CREATE INDEX IF NOT EXISTS idx_narrative_snapshots_trend_captured
    ON narrative_snapshots (trend_id, captured_at DESC);

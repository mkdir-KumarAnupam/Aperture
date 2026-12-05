-- ============================================================================
-- 008_narrative_clustering_search.sql
-- Search, trigram, and tie-breaker audit metadata support for Narrative Explorer
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE narrative_pool_memberships
    ADD COLUMN IF NOT EXISTS assignment_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_narrative_pools_label_trgm
    ON narrative_pools USING gin (label gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_narrative_pools_desc_trgm
    ON narrative_pools USING gin (description gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_narrative_pools_fts
    ON narrative_pools USING gin (to_tsvector('english', coalesce(label, '') || ' ' || coalesce(description, '')));

CREATE INDEX IF NOT EXISTS idx_narrative_pools_active_count
    ON narrative_pools (status, narrative_count DESC, updated_at DESC)
    WHERE status IN ('provisional', 'established');

CREATE INDEX IF NOT EXISTS idx_narratives_title_trgm
    ON narratives USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_narratives_fts
    ON narratives USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(description, '')));

CREATE INDEX IF NOT EXISTS idx_narrative_pool_memberships_pool_narrative
    ON narrative_pool_memberships (pool_id, narrative_id)
    WHERE is_active = TRUE;

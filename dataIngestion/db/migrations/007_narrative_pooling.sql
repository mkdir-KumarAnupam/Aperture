-- ============================================================================
-- Migration 007: Incremental Semantic Narrative Pooling System
--
-- Additive tables only. Existing narrative generation, sentiment snapshot,
-- and blockchain integrity tables remain completely unmodified.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- 1. NARRATIVE EMBEDDINGS
-- ============================================================================
-- Stores L2-normalized embedding vectors for narratives decoupled from the
-- `narratives` table, tagged with model, version, dimension, and content hash.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narrative_embeddings (
    narrative_id       UUID PRIMARY KEY
                       REFERENCES narratives(id)
                       ON DELETE CASCADE,
    embedding          VECTOR(768) NOT NULL,
    embedding_model    TEXT NOT NULL,
    embedding_version  TEXT NOT NULL,
    dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
    is_normalized      BOOLEAN NOT NULL DEFAULT TRUE,
    content_hash       TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_embeddings_model_ver
    ON narrative_embeddings (embedding_model, embedding_version);

CREATE INDEX IF NOT EXISTS idx_narrative_embeddings_hnsw
    ON narrative_embeddings
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- ============================================================================
-- 2. NARRATIVE POOLS
-- ============================================================================
-- Cross-trend, cross-lingual semantic topic pools.
-- `canonical_pool_id` remains stable across promotions and points to the
-- target pool if merged. `sum_embedding` stores exact unnormalized double[]
-- sum so incremental centroid updates preserve true directional averages.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narrative_pools (
    id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    canonical_pool_id            UUID NOT NULL,
    status                       TEXT NOT NULL DEFAULT 'provisional'
                                 CHECK (status IN ('provisional', 'established', 'merged', 'archived')),
    label                        TEXT NOT NULL,
    description                  TEXT NOT NULL DEFAULT '',
    keywords                     JSONB NOT NULL DEFAULT '[]'::jsonb,
    centroid_embedding           VECTOR(768) NOT NULL,
    sum_embedding                DOUBLE PRECISION[] NOT NULL,
    embedding_model              TEXT NOT NULL,
    embedding_version            TEXT NOT NULL,
    dimensions                   INTEGER NOT NULL CHECK (dimensions > 0),
    representative_narrative_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    narrative_count              INTEGER NOT NULL DEFAULT 0 CHECK (narrative_count >= 0),
    mean_cohesion                NUMERIC(6, 5),
    label_version                INTEGER NOT NULL DEFAULT 0,
    needs_relabel                BOOLEAN NOT NULL DEFAULT TRUE,
    last_labeled_at              TIMESTAMPTZ,
    last_labeled_count           INTEGER NOT NULL DEFAULT 0,
    promoted_at                  TIMESTAMPTZ,
    merged_into_pool_id          UUID REFERENCES narrative_pools(id) ON DELETE SET NULL,
    created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_pools_active_model
    ON narrative_pools (status, embedding_model, embedding_version)
    WHERE status IN ('provisional', 'established');

CREATE INDEX IF NOT EXISTS idx_narrative_pools_needs_relabel
    ON narrative_pools (updated_at DESC)
    WHERE status IN ('provisional', 'established') AND needs_relabel = TRUE;

CREATE INDEX IF NOT EXISTS idx_narrative_pools_centroid_hnsw
    ON narrative_pools
    USING hnsw (centroid_embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- ============================================================================
-- 3. NARRATIVE-TO-POOL MEMBERSHIPS
-- ============================================================================
-- Enforces strictly ONE active pool membership per narrative via partial unique
-- index, while preserving historical rows when pools are merged.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narrative_pool_memberships (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    narrative_id         UUID NOT NULL
                         REFERENCES narratives(id)
                         ON DELETE CASCADE,
    pool_id              UUID NOT NULL
                         REFERENCES narrative_pools(id)
                         ON DELETE RESTRICT,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    assigned_similarity  NUMERIC(6, 5) NOT NULL,
    assignment_method    TEXT NOT NULL CHECK (
                             assignment_method IN (
                                 'established_match',
                                 'provisional_match',
                                 'new_provisional',
                                 'cap_consolidated_match',
                                 'merge_reassigned'
                             )
                         ),
    embedding_model      TEXT NOT NULL,
    embedding_version    TEXT NOT NULL,
    assigned_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_narrative_pool_active_membership
    ON narrative_pool_memberships (narrative_id)
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_narrative_pool_memberships_pool_active
    ON narrative_pool_memberships (pool_id, assigned_similarity DESC)
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_narrative_pool_memberships_narrative_all
    ON narrative_pool_memberships (narrative_id, assigned_at DESC);

-- ============================================================================
-- 4. POOL MERGE HISTORY
-- ============================================================================
-- Immutable audit log of automatic pool consolidations.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narrative_pool_merge_history (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_pool_id      UUID NOT NULL REFERENCES narrative_pools(id),
    target_pool_id      UUID NOT NULL REFERENCES narrative_pools(id),
    centroid_similarity NUMERIC(6, 5),
    rep_linkage_score   NUMERIC(6, 5),
    keyword_overlap     NUMERIC(6, 5),
    evidence_score      NUMERIC(6, 5),
    moved_narratives    INTEGER NOT NULL DEFAULT 0,
    merge_reason        TEXT NOT NULL,
    merge_metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
    merged_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_pool_merge_history_target
    ON narrative_pool_merge_history (target_pool_id, merged_at DESC);

CREATE INDEX IF NOT EXISTS idx_narrative_pool_merge_history_source
    ON narrative_pool_merge_history (source_pool_id);

-- ============================================================================
-- 5. FAILURE & RETRY TRACKING
-- ============================================================================
-- Prevents transient poison records from stalling periodic batch sweeps.
-- ============================================================================

CREATE TABLE IF NOT EXISTS narrative_pooling_failures (
    narrative_id   UUID PRIMARY KEY
                   REFERENCES narratives(id)
                   ON DELETE CASCADE,
    stage          TEXT NOT NULL,
    attempts       INTEGER NOT NULL DEFAULT 1,
    last_error     TEXT NOT NULL,
    dead_lettered  BOOLEAN NOT NULL DEFAULT FALSE,
    next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_narrative_pooling_failures_retry
    ON narrative_pooling_failures (dead_lettered, next_retry_at);

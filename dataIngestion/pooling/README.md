# Aperture — Incremental Semantic Narrative Pooling System

> **The Problem:** Existing narrative extraction in `dataIngestion/sentiment/src/sentimentWorker.js` discovers sub-narratives scoped per individual trend (`trend_narratives`), meaning topically identical or closely related narratives emerging across different social media trends, languages, or viewpoints remain isolated.
>
> **The Solution:** An asynchronous, modular, additive **Narrative Pooling System** that continuously groups cross-trend and cross-lingual narratives into topic-centric **Narrative Pools** backed by **Gemini multilingual embeddings (`gemini-embedding-001`, 768-dim)** and **PostgreSQL `pgvector` (HNSW)**—with zero modifications to existing narrative extraction, sentiment, ingestion, blockchain, or frontend logic.

---

## Key Capabilities & Guarantees

- **Topic-Centric (Stance-Invariant) & Cross-Lingual**: Groups narratives discussing the same underlying topic—even with opposing viewpoints or written across English, Hindi, Korean, and regional scripts—into unified canonical pools with English labels.
- **Strictly One Active Pool Per Narrative**: Enforced at the PostgreSQL schema level via the partial unique index `uq_narrative_pool_active_membership` on `narrative_pool_memberships (narrative_id) WHERE is_active = TRUE`.
- **Zero Disruption to Existing Pipelines**: Runs as an independent, standalone worker process (`runPoolingWorker.js`) using its own BullMQ queues on Local Redis and its own bounded PostgreSQL connection pool (`max: 4`).
- **Dynamic Lifecycle & Cap Protection**: New topics start as `provisional` micro-clusters and promote automatically to `established` at `narrative_count >= 5` (with cohesion $\ge 0.75$). Semantic purity always takes priority—approaching `maxActivePools = 500` triggers multi-signal consolidation rather than forcing unrelated assignments.
- **Multi-Signal Consolidation**: Never merges on cosine similarity alone; combines centroid similarity, cross-pool representative linkage, Unicode token overlap, and LLM semantic-equivalence adjudication (preserving `canonical_pool_id`, `narrative_pool_merge_history`, and inactive membership audit rows).
- **Hybrid c-TF-IDF + LLM Labeling**: Regenerates pool labels (`2–5` words), neutral descriptions (`30–50` words), and `5–10` keywords only on creation, promotion, merge absorption, substantial growth (`+25%` & `>= +3` members), or staleness—never per incoming narrative.

---

## Architecture & Data Flow

```mermaid
flowchart TD
    subgraph Existing["Existing Aperture Pipeline (Untouched)"]
        S["scraper/ -> Upstash Stream"] --> P["dataIngestion/producer.js"]
        P --> SW["SentimentQueue -> sentimentWorker.js"]
        SW --> DW["DatabaseQueue -> worker.js"]
        SW -->|"Inserts new narratives"| NT[("PostgreSQL: narratives")]
        DW --> NT
    end

    subgraph Pooling["New Standalone Narrative Pooling System (dataIngestion/pooling/)"]
        SCH["BullMQ Schedulers<br/>(Sync 5m / Consolidate 15m)"] -->|"sync-unpooled"| SYNC["PoolRepository.fetchUnpooledNarratives(50)"]
        NT -->|"LEFT JOIN active memberships"| SYNC
        SYNC -->|"assign-batch"| EMB["EmbeddingService<br/>gemini-embedding-001 (768d, L2-norm)"]
        EMB <-->|"Reuse by model+version+hash"| NE[("narrative_embeddings<br/>VECTOR(768) + HNSW")]
        EMB --> ASN["AssignmentService<br/>ANN + MMR Medoids + Lexical Tie-Break"]
        ASN -->|">= 0.84 est / >= 0.86 prov"| UPD["Atomic Assign + Centroid Update<br/>(Promote at >= 5)"]
        ASN -->|"Below Threshold"| PROV["Create Provisional Pool"]
        UPD --> NP[("narrative_pools &<br/>narrative_pool_memberships")]
        PROV --> NP

        SCH -->|"consolidate-pools"| CONS["ConsolidationService<br/>Centroid + Medoid + Token + LLM Check"]
        CONS -->|"Atomic Merge (id ASC lock)"| NP
        CONS --> MH[("narrative_pool_merge_history")]

        UPD -->|"needs_relabel"| LBL["LabelingService<br/>c-TF-IDF + MMR + Gemini/Groq + Grounding"]
        PROV --> LBL
        CONS --> LBL
        LBL --> NP
    end
```

---

## Module Layout

| File | Responsibility |
| :--- | :--- |
| [config.js](./config.js) | Environment-backed configuration for thresholds, batch sizes, intervals, retries, and caps. |
| [vectorMath.js](./vectorMath.js) | L2 vector normalization, cosine similarity, vector sums, `pgvector` serialization, SHA-256 content hashing, and Unicode-safe (`[\p{L}\p{M}\p{N}]+`) tokenization across Latin, Devanagari, Hangul, and Tamil scripts. |
| [embeddingService.js](./embeddingService.js) | Batch Gemini `gemini-embedding-001` generation (`taskType: CLUSTERING`, `outputDimensionality: 768`) with key rotation, Redis 429 cooldowns, retries, dimension validation, and mandatory L2 normalization. |
| [llmHelper.js](./llmHelper.js) | JSON-mode LLM caller reusing `geminiClient.js` keys/models (`gemini-4-hydrogen` $\to$ `gemini-3.5-flash-lite`) with Groq (`qwen/qwen3.8-27b`) fallback without blocking when Local Redis is offline. |
| [poolRepository.js](./poolRepository.js) | Dedicated `pg.Pool` (`max: 4`), deadlock-retried transactions, `pgvector` HNSW candidate lookup, MMR representative selection, ordered multi-pool locking (`id ASC`), atomic membership/centroid/merge writes, and failure tracking. |
| [assignmentService.js](./assignmentService.js) | Reuses valid cached embeddings, scores candidate pools via blended centroid + representative medoid similarity + bounded lexical tie-breaker, assigns above threshold or creates provisional pools, and triggers consolidation under cap pressure. |
| [consolidationService.js](./consolidationService.js) | Discovers redundant active pools (`centroidSimilarity >= 0.78`), evaluates multi-signal evidence + borderline LLM verification (`confidence >= 0.80`), and executes atomic canonical merges. |
| [labelingService.js](./labelingService.js) | Computes corpus-wide c-TF-IDF keywords across active pools, selects MMR/top representatives, generates & `zod`-validates labels/descriptions/keywords, checks grounding, and falls back deterministically if LLMs are unavailable. |
| [poolingWorker.js](./poolingWorker.js) | Standalone BullMQ queues (`NarrativeEmbedAssignQueue`, `NarrativeMaintenanceQueue`), workers, `upsertJobScheduler` periodic jobs, cursor batch sync, and telemetry publishing. |
| [runPoolingWorker.js](./runPoolingWorker.js) | Standalone CLI/daemon entrypoint supporting continuous daemon, `--once`, `--backfill`, and `--consolidate-only` modes. |
| [migrate.js](./migrate.js) | Dedicated idempotent migration runner for [007_narrative_pooling.sql](../db/migrations/007_narrative_pooling.sql). |
| [tests/test-pooling-unit.js](./tests/test-pooling-unit.js) | Offline deterministic unit test suite (8 test groups). |
| [tests/test-pooling-integration.js](./tests/test-pooling-integration.js) | Self-cleaning end-to-end integration test against live Neon PostgreSQL (`pgvector`) and live Gemini APIs. |

---

## Database Schema (Migration `007_narrative_pooling`)

Defined in [007_narrative_pooling.sql](../db/migrations/007_narrative_pooling.sql) (additive only; enables `pgvector`):

1. **`narrative_embeddings`**:
   - Stores L2-normalized `VECTOR(768)` embeddings keyed by `narrative_id` (`REFERENCES narratives(id) ON DELETE CASCADE`), indexed via HNSW (`vector_cosine_ops`) and tagged with `embedding_model`, `embedding_version`, `dimensions`, `is_normalized`, and `content_hash`.
2. **`narrative_pools`**:
   - Holds `id`, `canonical_pool_id`, `status` (`'provisional' | 'established' | 'merged' | 'archived'`), `label`, `description`, `keywords` (`JSONB`), `centroid_embedding` (`VECTOR(768)` + HNSW index), `sum_embedding` (`DOUBLE PRECISION[]` for exact incremental directional updates), `representative_narrative_ids` (`JSONB`), `narrative_count`, `mean_cohesion`, `label_version`, `needs_relabel`, `last_labeled_at`, `last_labeled_count`, `promoted_at`, and `merged_into_pool_id`.
3. **`narrative_pool_memberships`**:
   - Tracks narrative-to-pool memberships with `is_active`, `assigned_similarity`, `assignment_method` (`established_match | provisional_match | new_provisional | cap_consolidated_match | merge_reassigned`), `embedding_model`, and `embedding_version`.
   - Enforces strictly one active pool per narrative via `uq_narrative_pool_active_membership` (`UNIQUE (narrative_id) WHERE is_active = TRUE`).
4. **`narrative_pool_merge_history`**:
   - Records every automatic consolidation (`source_pool_id`, `target_pool_id`, `centroid_similarity`, `rep_linkage_score`, `keyword_overlap`, `evidence_score`, `moved_narratives`, `merge_reason`, `merge_metadata`, `merged_at`).
5. **`narrative_pooling_failures`**:
   - Tracks per-narrative failures (`stage`, `attempts`, `last_error`, exponential `next_retry_at`, and `dead_lettered`) so transient issues retry cleanly without poison-pill infinite loops.

---

## Clustering, Calibration & Lifecycle Details

### Empirical Threshold Calibration
Calibrated against live Aperture narrative summaries (`48–184` chars across English, Hindi, and Korean) using `gemini-embedding-001` (`taskType: CLUSTERING`, `outputDimensionality: 768`):
- Truncated 768-dim Matryoshka vectors from `gemini-embedding-001` are **not** unit-normalized by the API (observed norm $\approx 0.591$), so `embeddingService.js` always L2-normalizes vectors before persistence or similarity math.
- Unrelated Indian-topic narratives share an elevated baseline (`~0.62–0.80`), while same-topic narratives across viewpoints and languages score `~0.87–0.97`.
- Default thresholds (`0.84` for `established`, `0.86` for `provisional`) prevent homonym traps (e.g., *"Cricket Captaincy"* vs *"Rapido Captain App"* vs *"Captain Amarinder Singh"*) during online assignment while capturing same-topic variants.

### Pool Representation & Centroid Accuracy
- Every pool stores **both** its exact unnormalized double-precision sum `sum_embedding` and L2-normalized `centroid_embedding`, plus up to `5` MMR-selected representative member IDs.
- Incremental assignment computes $S_{\text{new}} = S_{\text{old}} + v$ and $c_{\text{new}} = S_{\text{new}} / \|S_{\text{new}}\|_2$ in $O(D)$ without loading historical vectors; merges sum `sum_embedding` directly and recompute representatives.

### Consolidation & Non-Revisable Assignment Policy
- Existing active memberships are **never** arbitrarily re-evaluated on centroid drift.
- Memberships only move when their pool is consolidated into a canonical `target_pool_id` (`established` > `provisional`, larger `narrative_count`, older `created_at`). Prior memberships are retained with `is_active = FALSE`, and new `is_active = TRUE` rows are inserted (`assignment_method = 'merge_reassigned'`).
- Auto-merge fast-path triggers only when `centroidSimilarity >= 0.91`, `repLinkageScore >= 0.88`, and `keywordOverlap >= 0.12` (or cross-script `>= 0.93`). Pairs in `[0.78, 0.91)` or missing lexical signal require explicit LLM topic-equivalence confirmation (`confidence >= 0.80`).

---

## Configuration Reference (`dataIngestion/.env`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | *(required)* | PostgreSQL connection string (`pgvector` required). |
| `LOCAL_REDIS_URL` | `redis://127.0.0.1:6379` | Redis endpoint for BullMQ daemon mode (`pooling:worker`). |
| `LLM_API_KEYS` | *(required for live API)* | Comma-separated Gemini API keys (reused with `geminiClient.js` & `GROQ_API_KEY` fallback). |
| `POOLING_EMBEDDING_MODEL` | `gemini-embedding-001` | Embedding model identifier. |
| `POOLING_EMBEDDING_VERSION` | `2025-05-clustering-768` | Compatibility version guard stored with every vector. |
| `POOLING_EMBEDDING_DIM` | `768` | Vector dimension (must match `VECTOR(768)` schema). |
| `POOLING_EMBEDDING_BATCH_SIZE` | `25` | Texts per Gemini `embedContent` batch request. |
| `POOLING_ASSIGN_EST_THRESHOLD` | `0.84` | Minimum blended score to assign to an `established` pool. |
| `POOLING_ASSIGN_PROV_THRESHOLD` | `0.86` | Minimum blended score to assign to a `provisional` pool. |
| `POOLING_PROMOTION_MIN_NARRATIVES` | `5` | Minimum active members to promote `provisional` $\to$ `established`. |
| `POOLING_PROMOTION_MIN_COHESION` | `0.75` | Minimum mean member-to-centroid cosine cohesion for promotion. |
| `POOLING_MAX_ACTIVE_POOLS` | `500` | Soft cap triggering consolidation before new provisional creation. |
| `POOLING_CONSOLIDATE_SCAN_MIN_SIM` | `0.78` | Minimum centroid similarity to evaluate candidate merge pairs. |
| `POOLING_CONSOLIDATE_LLM_MIN_CONF` | `0.80` | Minimum LLM confidence to approve borderline/cross-entity merges. |
| `POOLING_SYNC_INTERVAL_MS` | `300000` (5m) | Periodic unpooled narrative sync interval. |
| `POOLING_CONSOLIDATE_INTERVAL_MS` | `900000` (15m) | Periodic pool consolidation interval. |
| `POOLING_SYNC_BATCH_LIMIT` | `50` | Narratives fetched per cursor batch. |
| `POOLING_WORKER_CONCURRENCY` | `2` | BullMQ `NarrativeEmbedAssignQueue` concurrency. |
| `POOLING_DB_POOL_MAX` | `4` | Max PostgreSQL connections held by pooling worker. |
| `POOLING_MAX_RETRY_ATTEMPTS` | `5` | Max retries before `dead_lettered = TRUE`. |

---

## Quickstart & Operations

From the repository root (or inside `dataIngestion/`):

```bash
# 1. Install dependencies (if not already installed)
pnpm --dir dataIngestion install --frozen-lockfile

# 2. Apply additive pgvector schema migration (007_narrative_pooling)
pnpm --dir dataIngestion pooling:migrate

# 3. Run unit tests (offline, deterministic mocks)
pnpm --dir dataIngestion test:pooling

# 4. Run live integration test (Neon pgvector + Gemini Embeddings + Gemini/Groq LLM + cleanup)
node dataIngestion/pooling/tests/test-pooling-integration.js

# 5. Backfill all existing unpooled narratives once (no Redis required)
pnpm --dir dataIngestion pooling:backfill

# 6. Run one periodic sync + consolidate + label pass (no Redis required)
pnpm --dir dataIngestion pooling:once

# 7. Run continuous separate BullMQ pooling worker daemon (requires Local Redis on :6379)
docker compose -f dataIngestion/docker-compose.yml up -d
pnpm --dir dataIngestion pooling:worker
```

Additional CLI flags supported by [runPoolingWorker.js](./runPoolingWorker.js):
- `--once`: Run up to 10 batches + consolidation + labeling and exit.
- `--backfill`: Drain up to 100 batches (`5,000` narratives) + consolidation + labeling and exit.
- `--consolidate-only`: Run only pool consolidation and pending labeling and exit.
- `--skip-migrate`: Skip startup `applyPoolingMigration` check.

---

## Rollback

1. Stop `pooling/runPoolingWorker.js` (no changes are required in `producer.js`, `worker.js`, `sentimentWorker.js`, `scraper/`, or `aperture-frontend/`).
2. Drop the additive tables and remove the migration row:
   ```sql
   BEGIN;
   DROP TABLE IF EXISTS narrative_pooling_failures;
   DROP TABLE IF EXISTS narrative_pool_merge_history;
   DROP TABLE IF EXISTS narrative_pool_memberships;
   DROP TABLE IF EXISTS narrative_pools;
   DROP TABLE IF EXISTS narrative_embeddings;
   DELETE FROM schema_migrations WHERE version = '007_narrative_pooling';
   COMMIT;
   ```

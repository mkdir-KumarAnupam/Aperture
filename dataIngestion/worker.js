/**
 * ============================================================================
 * BULLMQ WORKERS
 * ============================================================================
 *
 * Analytics workers for the Aperture ingestion pipeline.
 *
 * Queues:
 *
 *   SentimentQueue
 *   DemographicQueue
 *   TrendQueue
 *   NetworkQueue
 *   DatabaseQueue
 *
 * All analytics operate on canonical v1.0.0 data.
 *
 * Database persistence:
 *
 *   Trend
 *      ↓
 *   Collection
 *      ↓
 *   Authors
 *      ↓
 *   Events
 *      ↓
 *   Trend Events
 *      ↓
 *   Trend Snapshot
 *      ↓
 *   Dedicated Analytics Snapshots
 *
 * ============================================================================
 */

const { AsyncLocalStorage } = require("async_hooks");
const { Worker } = require("bullmq");

const {
  createBullMQConnection,
  localSharedRedis,
  pgClient,
  pgPool,
  connectPostgres,
  checkPostgres,
} = require("./config");

const { analyzeTrend } = require("./trendAnalysis");
const {
  analyzeAndStoreTrendCoordination,
  refreshNarrativePoolCoordination,
} = require("./coordination/coordinationDetector");
const path = require("path");
const { randomUUID } = require("crypto");
require("dotenv").config({ path: path.resolve(__dirname, "sentiment/.env") });
const HashtagSegmenter = require("./HashtagSegmenter");
const segmenter = new HashtagSegmenter({
  groqApiKey: process.env.GROQ_API_KEY_HASHTAG || process.env.GROQ_API_KEY,
  groqModel: process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
});

const {
  googleTrendRegions,
  googleTrendTimeLine,
} = require("./demographicAnaylysis.js");
const {
  setCacheClient: setGoogleTrendsCacheClient,
} = require("./googleTrendsScraper.js");

setGoogleTrendsCacheClient(localSharedRedis);

const {
  recordTrendStats,
  enrichWithGlobalRanking,
} = require("./trendGlobalStats");

const { analyzeNetwork } = require("./networkAnalysis");

const { generateForecast } = require("./forecasting/index");

const { generateTrendDescription } = require("./groqClient");

const {
  analyzeDomainIntelligence,
  fetchGoogleNewsIndia,
} = require("./newsEnrichment");

function getAnchorer() {
  if (process.env.BLOCKCHAIN_ENABLED !== "true") {
    return null;
  }
  try {
    return require("./blockchain/anchorer").getAnchorer();
  } catch (err) {
    console.warn(`[Blockchain] Disabled (anchorer load failed: ${err.message})`);
    return null;
  }
}

// ============================================================================
// Configuration
// ============================================================================

const SUPPORTED_SCHEMA_VERSION = "1.0.0";

const SUPPORTED_PLATFORMS = ["x", "reddit", "telegram", "youtube"];

const SENTIMENT_CONCURRENCY = Number(process.env.SENTIMENT_CONCURRENCY || 8);

const ANALYTICS_CONCURRENCY = Number(process.env.ANALYTICS_CONCURRENCY || 10);

const DATABASE_CONCURRENCY = Number(process.env.DATABASE_CONCURRENCY || 4);

const txStorage = new AsyncLocalStorage();

// ============================================================================
// Shutdown State
// ============================================================================

let shuttingDown = false;

// Blockchain: config hash registered at startup, embedded in every snapshot.
// null when BLOCKCHAIN_ENABLED !== "true".
let CURRENT_CONFIG_HASH = null;

// Prevent multiple simultaneous PostgreSQL reconnect attempts.
let postgresConnectionPromise = null;

// ============================================================================
// Sentiment Pipeline
// ============================================================================

let processSentimentJob = null;
let narrativeClusterModule = null;

async function getNarrativeClusterer() {
  if (narrativeClusterModule) return narrativeClusterModule;
  try {
    narrativeClusterModule = await import("./sentiment/src/narrativeClusterer.js");
  } catch (err) {
    console.warn(`[Clusterer] Unavailable (${err?.message || err}); skipping live assignment.`);
    narrativeClusterModule = null;
  }
  return narrativeClusterModule;
}

const liveClusterQueue = [];
let activeClusterTasks = 0;
const MAX_ACTIVE_CLUSTER_TASKS = 2;
let narrativeConsolidationTimer = null;
let narrativeConsolidationTimeout = null;
const NARRATIVE_CONSOLIDATION_INTERVAL_MS = 15 * 60 * 1000;

async function runPeriodicNarrativeConsolidation() {
  if (shuttingDown || !pgPool) return;
  if (String(process.env.DISABLE_LIVE_NARRATIVE_CLUSTERING || "").toLowerCase() === "true") return;

  if (localSharedRedis) {
    try {
      const locked = await localSharedRedis.set("aperture:nar_consolidate_lock", String(process.pid), "EX", 720, "NX");
      if (!locked) return;
    } catch {
      // Proceed cleanly if Redis lock check transiently fails
    }
  }

  try {
    const mod = await getNarrativeClusterer();
    if (!mod) return;
    let totalMerged = 0;
    if (typeof mod.consolidateSimilarPools === "function") {
      const mergeRes = await mod.consolidateSimilarPools({
        pool: pgPool,
        cacheRedis: localSharedRedis,
        maxMerges: 40,
      });
      totalMerged = Number(mergeRes?.mergedCount || 0);
      if (totalMerged > 0) {
        log("Clusterer", `Periodic consolidation merged ${totalMerged} near-duplicate pool(s).`);
      }
    }
    if (typeof mod.relabelPendingPools === "function") {
      const relabelRes = await mod.relabelPendingPools({ pool: pgPool, limit: 15 });
      if (Number(relabelRes?.updated || 0) > 0) {
        log("Clusterer", `Periodic relabel updated ${relabelRes.updated} narrative pool(s).`);
      }
    }
  } catch (err) {
    console.warn(`[Clusterer] Periodic consolidation skipped: ${err?.message || err}`);
  }
}

function scheduleClusterDrain() {
  while (activeClusterTasks < MAX_ACTIVE_CLUSTER_TASKS && liveClusterQueue.length > 0) {
    const item = liveClusterQueue.shift();
    activeClusterTasks++;
    (async () => {
      try {
        const mod = await getNarrativeClusterer();
        if (!mod || typeof mod.assignNarrativeToCluster !== "function") return;
        const res = await mod.assignNarrativeToCluster({
          narrative: item,
          pool: pgPool,
          cacheRedis: localSharedRedis,
        });
        if (res?.ok && !res.cached && res.action !== "already_assigned") {
          log(
            "Clusterer",
            `Assigned narrative=${item.id.slice(0, 8)} -> pool=${String(res.poolId).slice(0, 8)} (${res.action}, sim=${Number(res.similarity || 0).toFixed(3)})`,
          );
          if (res.action === "assigned_and_promoted" && typeof mod.relabelPendingPools === "function") {
            void mod.relabelPendingPools({ pool: pgPool, limit: 3 }).catch(() => {});
          }
        }
      } catch (err) {
        console.warn(`[Clusterer] Non-fatal async skip for ${item?.id?.slice(0, 8)}: ${err?.message || err}`);
      } finally {
        activeClusterTasks--;
        scheduleClusterDrain();
      }
    })();
  }
}

async function enqueueLiveNarrativeClustering(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (String(process.env.DISABLE_LIVE_NARRATIVE_CLUSTERING || "").toLowerCase() === "true") return;
  for (const item of items) {
    if (!item?.id || !item?.description) continue;
    if (localSharedRedis) {
      try {
        const cached = await localSharedRedis.get(`aperture:nar_cluster:${item.id}`);
        if (cached) continue;
      } catch {
        // Ignore Redis check error
      }
    }
    if (liveClusterQueue.length >= 40) break;
    if (!liveClusterQueue.some((q) => q.id === item.id)) {
      liveClusterQueue.push(item);
    }
  }
  scheduleClusterDrain();
}

const liveCoordinationInFlight = new Set();
async function enqueueLiveCoordinationCheck(trendId) {
  if (!trendId || !pgPool) return;
  const key = String(trendId);
  if (liveCoordinationInFlight.has(key)) return;

  if (localSharedRedis) {
    try {
      const recent = await localSharedRedis.get(`aperture:coord_chk:${key}`);
      if (recent) return;
      await localSharedRedis.set(`aperture:coord_chk:${key}`, "1", "EX", 600);
    } catch {
      // Non-fatal Redis throttle check
    }
  }

  liveCoordinationInFlight.add(key);
  setImmediate(async () => {
    try {
      const result = await analyzeAndStoreTrendCoordination(pgPool, key);
      if (result) {
        const { rows: poolRows } = await pgPool.query(
          `
          SELECT DISTINCT npm.pool_id
          FROM narrative_trend_links ntl
          JOIN narrative_pool_memberships npm
            ON npm.narrative_id = ntl.narrative_id AND npm.is_active = TRUE
          JOIN narrative_pools np ON np.id = npm.pool_id
          WHERE ntl.trend_id = $1::uuid
            AND np.status IN ('provisional', 'established')
          `,
          [key],
        );
        for (const p of poolRows) {
          await refreshNarrativePoolCoordination(pgPool, p.pool_id).catch(() => {});
        }
      }
    } catch (err) {
      console.warn(`[Coordination] Non-fatal async check skip for ${key.slice(0, 8)}: ${err?.message || err}`);
    } finally {
      liveCoordinationInFlight.delete(key);
    }
  });
}

async function loadSentimentPipeline() {
  console.log("[Startup] Loading JEV sentiment pipeline...");

  const sentimentPipeline = await import(
    "./sentiment/src/sentimentWorker.js"
  );

  if (
    !sentimentPipeline ||
    typeof sentimentPipeline.processSentimentJob !== "function"
  ) {
    throw new Error(
      "Sentiment pipeline does not export processSentimentJob().",
    );
  }

  processSentimentJob =
    sentimentPipeline.processSentimentJob;

  void getNarrativeClusterer();

  console.log(
    "[Startup] JEV sentiment pipeline loaded successfully.",
  );
}

// ============================================================================
// Logging
// ============================================================================

function log(worker, message) {
  console.log(`[${worker}] ${message}`);
}

function success(worker, message) {
  console.log(`[${worker}] ${message}`);
}

function error(worker, message) {
  console.error(`[${worker}] ${message}`);
}

// ============================================================================
// Canonical Data Helpers
// ============================================================================

function getCanonicalData(job) {
  if (!job?.data || typeof job.data !== "object") {
    throw new Error("Job data is missing or invalid.");
  }

  /*
   * Analytics child job:
   *
   *   job.data = canonical
   */
  if (
    job.data.schemaVersion &&
    job.data.collection &&
    Array.isArray(job.data.events)
  ) {
    return job.data;
  }

  /*
   * Database parent job:
   *
   *   job.data.canonical = canonical
   */
  if (job.data.canonical && typeof job.data.canonical === "object") {
    return job.data.canonical;
  }

  throw new Error("Canonical collection not found in job data.");
}

// ============================================================================
// Canonical Validation
// ============================================================================

function validateCanonicalData(data) {
  if (!data || typeof data !== "object") {
    throw new Error("Canonical data is missing or invalid.");
  }

  if (data.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported schemaVersion '${data.schemaVersion}'. ` +
        `Expected '${SUPPORTED_SCHEMA_VERSION}'.`,
    );
  }

  if (
    !data.collection ||
    typeof data.collection !== "object" ||
    !data.collection.collectionId
  ) {
    throw new Error("Missing collection.collectionId.");
  }

  if (!data.trend || typeof data.trend !== "object") {
    throw new Error("Missing canonical trend object.");
  }

  if (!Array.isArray(data.events)) {
    throw new Error("Canonical events must be an array.");
  }

  if (
    data.authorProfiles !== undefined &&
    !Array.isArray(data.authorProfiles)
  ) {
    throw new Error("Canonical authorProfiles must be an array.");
  }

  if (data.communities !== undefined && !Array.isArray(data.communities)) {
    throw new Error("Canonical communities must be an array.");
  }

  if (
    data.platforms !== undefined &&
    (typeof data.platforms !== "object" || Array.isArray(data.platforms))
  ) {
    throw new Error("Canonical platforms must be an object.");
  }

  return true;
}

function validateEvents(events) {
  const eventIds = new Set();

  for (const event of events) {
    if (!event || typeof event !== "object") {
      throw new Error("Canonical events contain an invalid event.");
    }

    if (!event.eventId) {
      throw new Error("Canonical event is missing eventId.");
    }

    if (!event.platform) {
      throw new Error(`Event '${event.eventId}' is missing platform.`);
    }

    if (!event.platformPostId) {
      throw new Error(`Event '${event.eventId}' is missing platformPostId.`);
    }

    if (!SUPPORTED_PLATFORMS.includes(event.platform)) {
      throw new Error(
        `Unsupported platform '${event.platform}' ` +
          `for event '${event.eventId}'.`,
      );
    }

    if (eventIds.has(event.eventId)) {
      throw new Error(`Duplicate eventId '${event.eventId}'.`);
    }

    eventIds.add(event.eventId);
  }

  return true;
}

function validateCollection(data) {
  validateCanonicalData(data);

  validateEvents(data.events);

  if (data.quality && typeof data.quality.recordsCollected === "number") {
    if (data.quality.recordsCollected !== data.events.length) {
      throw new Error(
        `Collection accounting mismatch: ` +
          `quality.recordsCollected=${data.quality.recordsCollected}, ` +
          `events.length=${data.events.length}.`,
      );
    }
  }

  return true;
}

// ============================================================================
// Canonical Convenience Helpers
// ============================================================================

function getTrendLabel(data) {
  return data?.trend?.label ?? data?.trend?.query ?? "unknown";
}

function getPlatformCounts(events) {
  return events.reduce((counts, event) => {
    counts[event.platform] = (counts[event.platform] || 0) + 1;

    return counts;
  }, {});
}

// ============================================================================
// SAFE NUMERIC HELPERS
// ============================================================================

/**
 * Convert a value to a non-negative integer.
 *
 * Used for PostgreSQL BIGINT engagement fields that are NOT NULL.
 *
 * null / undefined / invalid / negative -> fallback
 */
function toSafeInteger(value, fallback = 0) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }

  if (typeof value === "bigint") {
    return value >= 0n ? value.toString() : String(fallback);
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number < 0) {
    return fallback;
  }

  return Math.trunc(number);
}

/**
 * Convert a value to a finite number.
 */
function toSafeNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : fallback;
}

/**
 * Convert undefined values inside an object to null recursively.
 *
 * Also handles Date and BigInt values safely for JSON/JSONB columns.
 */
function cleanForJson(value) {
  if (value === undefined) {
    return null;
  }

  if (value === null) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (Array.isArray(value)) {
    return value.map(cleanForJson);
  }

  if (value && typeof value === "object") {
    const result = {};

    for (const [key, child] of Object.entries(value)) {
      result[key] = cleanForJson(child);
    }

    return result;
  }

  return value;
}

function json(value) {
  return JSON.stringify(cleanForJson(value ?? null));
}

// ============================================================================
// DATABASE HELPERS
// ============================================================================

/**
 * Execute a PostgreSQL query with a driver-level timeout.
 *
 * node-postgres supports query_timeout on the query config.
 */
async function queryWithTimeout(text, values = [], timeoutMs = 45_000) {
  if (shuttingDown) {
    throw new Error(
      "PostgreSQL query aborted because shutdown is in progress.",
    );
  }

  const executor = txStorage.getStore() || pgPool;
  return executor.query({
    text,
    values,
    query_timeout: timeoutMs,
  });
}

/**
 * Verify pooled PostgreSQL connectivity without serializing workers behind one client.
 */
async function ensurePostgresConnection() {
  if (shuttingDown) {
    throw new Error(
      "PostgreSQL connection check aborted because shutdown is in progress.",
    );
  }

  if (postgresConnectionPromise) {
    return postgresConnectionPromise;
  }

  const connectionAttempt = (async () => {
    try {
      await pgPool.query("SELECT 1");
    } catch (err) {
      if (shuttingDown) {
        throw new Error(
          "PostgreSQL reconnect aborted because shutdown is in progress.",
        );
      }
      log("Database", `PostgreSQL pool check failed (${err.message}) — ensuring primary client...`);
      await connectPostgres();
      await pgPool.query("SELECT 1");
    }
  })();

  postgresConnectionPromise = connectionAttempt;

  try {
    await connectionAttempt;
  } finally {
    if (postgresConnectionPromise === connectionAttempt) {
      postgresConnectionPromise = null;
    }
  }
}

// ============================================================================
// TREND HELPERS
// ============================================================================

function buildTrendKey(data) {
  const raw =
    data?.trend?.key ??
    data?.trend?.trendKey ??
    data?.trend?.trendId ??
    data?.trend?.id ??
    getTrendLabel(data);

  return String(raw).trim().toLowerCase().replace(/\s+/g, "-");
}

// ============================================================================
// COLLECTION HELPERS
// ============================================================================

function resolveCollectionTimestamp(data) {
  return (
    data?.collection?.startedAt ??
    data?.collection?.started_at ??
    data?.collection?.createdAt ??
    data?.collection?.created_at ??
    data?.collection?.collectedAt ??
    data?.collection?.collected_at ??
    new Date().toISOString()
  );
}

function resolveCollectionCompletedAt(data) {
  return (
    data?.collection?.completedAt ??
    data?.collection?.completed_at ??
    data?.collection?.finishedAt ??
    data?.collection?.finished_at ??
    null
  );
}

function resolveCollectorVersion(data) {
  return (
    data?.collection?.collectorVersion ??
    data?.collection?.collector_version ??
    null
  );
}

function resolveCollectionObservedAt(data) {
  return (
    data?.collection?.observedAt ??
    data?.collection?.observed_at ??
    resolveCollectionTimestamp(data)
  );
}

function calculatePrimaryEventCount(data) {
  return data.events.length;
}

function calculateRelationshipCount(data) {
  let count = 0;

  const platforms = data?.platforms ?? {};

  for (const platformData of Object.values(platforms)) {
    count += Number(
      platformData?.pagination?.relationshipRecordsCollected ?? 0,
    );
  }

  return Number.isFinite(count) ? count : 0;
}

function resolvePlatformStatus(data) {
  if (data?.platforms && typeof data.platforms === "object") {
    return data.platforms;
  }

  return {};
}

function resolveCollectionQuality(data) {
  return data?.quality ?? {};
}

function resolveCollectionDiagnostics(data) {
  const diagnostics = {};

  if (data?.diagnostics !== undefined) {
    diagnostics.collection = data.diagnostics;
  }

  if (data?.platforms && typeof data.platforms === "object") {
    diagnostics.platforms = {};

    for (const [platform, platformData] of Object.entries(data.platforms)) {
      if (platformData?.diagnostics !== undefined) {
        diagnostics.platforms[platform] = platformData.diagnostics;
      }
    }
  }

  return diagnostics;
}

// ============================================================================
// EVENT HELPERS
// ============================================================================

function extractEventAuthorId(event) {
  return (
    event?.author?.authorId ??
    event?.author?.id ??
    event?.author?.userId ??
    null
  );
}

function extractEventText(event) {
  return event?.content?.text ?? null;
}

function extractContentFingerprint(event) {
  return (
    event?.content?.contentFingerprint ?? event?.contentFingerprint ?? null
  );
}

function extractPublishedAt(event) {
  return event?.time?.publishedAt ?? null;
}

function extractObservedAt(event) {
  return event?.time?.observedAt ?? new Date().toISOString();
}

function extractEditedAt(event) {
  return event?.time?.editedAt ?? null;
}

function extractTitle(event) {
  return event?.content?.title ?? null;
}

function extractLanguage(event) {
  return event?.content?.language ?? null;
}

function extractDetectedLanguage(event) {
  return (
    event?.content?.detectedLang ?? event?.content?.detectedLanguage ?? null
  );
}

function extractLanguageConfidence(event) {
  return (
    event?.content?.languageDetectionConfidence ??
    event?.content?.languageDetectConfidence ??
    null
  );
}

function extractHashtags(event) {
  return Array.isArray(event?.content?.hashtags) ? event.content.hashtags : [];
}

function extractMentions(event) {
  return Array.isArray(event?.content?.mentions) ? event.content.mentions : [];
}

function extractUrls(event) {
  return Array.isArray(event?.content?.urls) ? event.content.urls : [];
}

function extractAttachments(event) {
  return Array.isArray(event?.content?.attachments)
    ? event.content.attachments
    : [];
}

// ============================================================================
// SNAPSHOT METRICS
// ============================================================================

function calculateSnapshotMetrics(events) {
  let likes = 0;
  let replies = 0;
  let reposts = 0;
  let quotes = 0;
  let reach = 0;

  const authors = new Set();

  let latestEventAt = null;

  for (const event of events) {
    const authorId = extractEventAuthorId(event);

    if (authorId) {
      authors.add(`${event.platform}:${authorId}`);
    }

    const engagement = event?.engagement ?? {};

    const platformData = event?.platformData ?? {};

    /*
     * Reddit may provide score instead of likes.
     */
    const rawLikes =
      engagement.likes ??
      (event.platform === "reddit" ? platformData.score : null) ??
      event?.metrics?.likes ??
      0;

    likes += toSafeNumber(rawLikes, 0);

    replies += toSafeNumber(
      engagement.replies ?? event?.metrics?.comments ?? 0,
      0,
    );

    reposts += toSafeNumber(
      engagement.reposts ?? event?.metrics?.shares ?? 0,
      0,
    );

    quotes += toSafeNumber(engagement.quotes ?? 0, 0);

    reach += toSafeNumber(engagement.views ?? event?.metrics?.views ?? 0, 0);

    const publishedAt = extractPublishedAt(event);

    if (publishedAt) {
      if (!latestEventAt || new Date(publishedAt) > new Date(latestEventAt)) {
        latestEventAt = publishedAt;
      }
    }
  }

  return {
    postCount: events.length,

    uniqueAuthors: authors.size,

    likes: toSafeNumber(likes),

    replies: toSafeNumber(replies),

    reposts: toSafeNumber(reposts),

    quotes: toSafeNumber(quotes),

    reach: toSafeNumber(reach),

    latestEventAt,
  };
}

// ============================================================================
// TREND PERSISTENCE
// ============================================================================

async function upsertTrend(data) {
  const trendKey = buildTrendKey(data);

  const label = getTrendLabel(data);

  const observedAt = resolveCollectionObservedAt(data);

  const query = `
    INSERT INTO trends (
      trend_key,
      canonical_label,
      first_seen_at,
      last_seen_at,
      status,
      created_at,
      updated_at
    )
    VALUES (
      $1,
      $2,
      $3,
      $3,
      'active',
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (trend_key)
    DO UPDATE SET
      canonical_label =
        EXCLUDED.canonical_label,

      last_seen_at =
        GREATEST(
          COALESCE(
            trends.last_seen_at,
            EXCLUDED.last_seen_at
          ),
          EXCLUDED.last_seen_at
        ),

      status =
        'active',

      updated_at =
        CURRENT_TIMESTAMP

    RETURNING
      id,
      trend_key,
      canonical_label,
      first_seen_at,
      last_seen_at,
      status
  `;

  const result = await queryWithTimeout(query, [trendKey, label, observedAt]);

  if (!result.rows[0]) {
    throw new Error(`Failed to create or resolve trend '${label}'.`);
  }

  return result.rows[0];
}

// ============================================================================
// COLLECTION PERSISTENCE
// ============================================================================

async function getNextCollectionSequence(trendId) {
  await queryWithTimeout(
    `
      SELECT pg_advisory_xact_lock(
        hashtext($1::text)
      )
    `,
    [String(trendId)],
  );

  const result = await queryWithTimeout(
    `
        SELECT
          COALESCE(
            MAX(collection_sequence),
            0
          ) + 1 AS next_sequence
        FROM collections
        WHERE trend_id = $1
      `,
    [trendId],
  );

  return Number(result.rows[0]?.next_sequence ?? 1);
}

async function createCollection(data, trend, runId) {
  if (!runId) {
    throw new Error("Cannot create collection without runId.");
  }

  const existingQuery = `
    SELECT
      id,
      trend_id,
      external_collection_id,
      collection_sequence,
      started_at,
      completed_at,
      observed_at,
      collector_version,
      status,
      event_count,
      primary_event_count,
      relationship_count,
      quality,
      platform_status,
      diagnostics,
      created_at
    FROM collections
    WHERE external_collection_id = $1
    LIMIT 1
  `;

  const existingResult = await queryWithTimeout(existingQuery, [runId]);

  if (existingResult.rows[0]) {
    const existing = existingResult.rows[0];

    if (String(existing.trend_id) !== String(trend.id)) {
      throw new Error(
        `Collection '${runId}' already belongs to ` +
          `trend '${existing.trend_id}', ` +
          `but current trend is '${trend.id}'.`,
      );
    }

    log(
      "Database",
      `Collection already exists | ` +
        `id=${existing.id} | ` +
        `external=${existing.external_collection_id} | ` +
        `sequence=#${existing.collection_sequence} | ` +
        `status=${existing.status}`,
    );

    return existing;
  }

  const sequence = await getNextCollectionSequence(trend.id);

  const startedAt = resolveCollectionTimestamp(data);

  const completedAt = resolveCollectionCompletedAt(data);

  const observedAt = resolveCollectionObservedAt(data);

  const collectorVersion = resolveCollectorVersion(data);

  const eventCount = data.events.length;

  const primaryEventCount = calculatePrimaryEventCount(data);

  const relationshipCount = calculateRelationshipCount(data);

  const quality = resolveCollectionQuality(data);

  const platformStatus = resolvePlatformStatus(data);

  const diagnostics = resolveCollectionDiagnostics(data);

  const insertQuery = `
    INSERT INTO collections (
      trend_id,
      external_collection_id,
      collection_sequence,
      started_at,
      completed_at,
      observed_at,
      collector_version,
      status,
      event_count,
      primary_event_count,
      relationship_count,
      quality,
      platform_status,
      diagnostics,
      created_at
    )
    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5,
      $6,
      $7,
      'running',
      $8,
      $9,
      $10,
      $11,
      $12,
      $13,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (
      external_collection_id
    )
    DO NOTHING
    RETURNING
      id,
      trend_id,
      external_collection_id,
      collection_sequence,
      started_at,
      completed_at,
      observed_at,
      collector_version,
      status,
      event_count,
      primary_event_count,
      relationship_count,
      quality,
      platform_status,
      diagnostics,
      created_at
  `;

  const result = await queryWithTimeout(insertQuery, [
    trend.id,
    runId,
    sequence,
    startedAt,
    completedAt,
    observedAt,
    collectorVersion,
    eventCount,
    primaryEventCount,
    relationshipCount,
    json(quality),
    json(platformStatus),
    json(diagnostics),
  ]);

  if (result.rows[0]) {
    return result.rows[0];
  }

  const concurrentResult = await queryWithTimeout(existingQuery, [runId]);

  if (!concurrentResult.rows[0]) {
    throw new Error(
      `Failed to resolve collection '${runId}' after insert conflict.`,
    );
  }

  const concurrent = concurrentResult.rows[0];

  if (String(concurrent.trend_id) !== String(trend.id)) {
    throw new Error(`Collection '${runId}' belongs to a different trend.`);
  }

  return concurrent;
}

// ============================================================================
// AUTHOR PERSISTENCE
// ============================================================================

const INDIAN_STATE_PATTERNS = [
  { state: "Maharashtra", re: /\b(maharashtra|mumbai|bombay|pune|nagpur|thane|nashik|aurangabad|navi mumbai)\b/i },
  { state: "Delhi", re: /\b(new delhi|delhi|ncr|dwarka|rohini|saket)\b/i },
  { state: "Karnataka", re: /\b(karnataka|bengaluru|bangalore|blr|mysuru|mysore|mangaluru|hubballi|developersindia)\b/i },
  { state: "Telangana", re: /\b(telangana|hyderabad|hyd|warangal|secunderabad)\b/i },
  { state: "Tamil Nadu", re: /\b(tamil nadu|tamilnadu|chennai|madras|coimbatore|madurai|trichy|puducherry|pondicherry)\b/i },
  { state: "West Bengal", re: /\b(west bengal|kolkata|calcutta|howrah|siliguri|durgapur)\b/i },
  { state: "Gujarat", re: /\b(gujarat|ahmedabad|amdavad|surat|vadodara|rajkot|kheda|gandhinagar)\b/i },
  { state: "Uttar Pradesh", re: /\b(uttar pradesh|lucknow|noida|greater noida|ghaziabad|kanpur|varanasi|prayagraj|agra|meerut)\b/i },
  { state: "Haryana", re: /\b(haryana|gurugram|gurgaon|faridabad|panipat|rohtak|ambala)\b/i },
  { state: "Rajasthan", re: /\b(rajasthan|jaipur|udaipur|jodhpur|kota|ajmer|bikaner)\b/i },
  { state: "Bihar", re: /\b(bihar|patna|gaya|muzaffarpur|bhagalpur)\b/i },
  { state: "Madhya Pradesh", re: /\b(madhya pradesh|bhopal|indore|jabalpur|gwalior|ujjain)\b/i },
  { state: "Punjab", re: /\b(punjab|chandigarh|amritsar|ludhiana|jalandhar|mohali|patiala)\b/i },
  { state: "Kerala", re: /\b(kerala|kochi|cochin|trivandrum|thiruvananthapuram|kozhikode|thrissur)\b/i },
  { state: "Odisha", re: /\b(odisha|orissa|bhubaneswar|cuttack|puri|rourkela)\b/i },
  { state: "Jharkhand", re: /\b(jharkhand|ranchi|jamshedpur|dhanbad|bokaro)\b/i },
  { state: "Assam", re: /\b(assam|guwahati|dibrugarh|silchar)\b/i },
  { state: "Uttarakhand", re: /\b(uttarakhand|dehradun|haridwar|rishikesh|nainital|haldwani)\b/i },
  { state: "Chhattisgarh", re: /\b(chhattisgarh|raipur|bhilai|bilaspur)\b/i },
  { state: "Himachal", re: /\b(himachal|shimla|manali|dharamshala|solan)\b/i },
  { state: "Goa", re: /\b(goa|panaji|margao)\b/i },
  { state: "Jammu & Kashmir", re: /\b(jammu|kashmir|srinagar)\b/i },
  { state: "Ladakh", re: /\b(ladakh|leh|kargil)\b/i },
  { state: "Andhra Pradesh", re: /\b(andhra pradesh|visakhapatnam|vizag|vijayawada|tirupati|amaravati)\b/i },
  { state: "Sikkim", re: /\b(sikkim|gangtok)\b/i },
  { state: "Arunachal", re: /\b(arunachal|itanagar)\b/i },
  { state: "Manipur", re: /\b(manipur|imphal)\b/i },
  { state: "Meghalaya", re: /\b(meghalaya|shillong)\b/i },
  { state: "Mizoram", re: /\b(mizoram|aizawl)\b/i },
  { state: "Nagaland", re: /\b(nagaland|kohima|dimapur)\b/i },
  { state: "Tripura", re: /\b(tripura|agartala)\b/i },
  { state: "Andaman", re: /\b(andaman|nicobar|port blair)\b/i },
];

function resolveIndianStateFromText(text) {
  if (!text || typeof text !== "string") return null;
  for (const entry of INDIAN_STATE_PATTERNS) {
    if (entry.re.test(text)) {
      return entry.state;
    }
  }
  return null;
}

function extractAuthorFields(event) {
  const authorId = extractEventAuthorId(event);
  if (!authorId) {
    return null;
  }

  const platform = event.platform;
  const handle = event?.author?.authorHandle ?? event?.author?.username ?? null;
  const displayName = event?.author?.authorName ?? event?.author?.name ?? null;
  const bio = event?.author?.authorBio ?? event?.author?.bio ?? null;
  const location =
    event?.author?.authorLocation ?? event?.author?.location ?? null;

  const explicitRegion =
    event?.author?.region ?? event?.author?.profile?.region ?? null;
  const subredditText = event?.platformData?.subreddit
    ? String(event.platformData.subreddit)
    : "";
  const region =
    explicitRegion ||
    resolveIndianStateFromText(
      [location, bio, subredditText].filter(Boolean).join(" "),
    ) ||
    null;

  const followerCount =
    event?.platformData?.authorFollowers ??
    event?.author?.profile?.followers ??
    event?.author?.followers ??
    null;

  const verified =
    event?.platformData?.authorVerified ??
    event?.author?.profile?.verified ??
    event?.author?.verified ??
    null;

  const platformData = event?.platformData ?? null;

  const profileImageUrl =
    event?.author?.profileImageUrl ??
    event?.author?.profile?.imageUrl ??
    event?.author?.profile?.profileImageUrl ??
    null;

  const profileUrl =
    event?.author?.profileUrl ?? event?.author?.profile?.url ?? null;

  const accountCreatedAt =
    event?.platformData?.authorCreatedAt ??
    event?.author?.accountCreatedAt ??
    event?.author?.profile?.createdAt ??
    null;

  return {
    key: `${platform}:${String(authorId)}`,
    platform,
    externalAuthorId: String(authorId),
    handle,
    displayName,
    bio,
    location,
    region,
    followerCount: followerCount === null || followerCount === undefined ? null : toSafeInteger(followerCount, null),
    verified: typeof verified === "boolean" ? verified : null,
    accountCreatedAt,
    profileImageUrl,
    profileUrl,
    platformDataJson: json(platformData),
  };
}

const AUTHOR_CACHE_TTL_MS = 20 * 60 * 1000;
const AUTHOR_CACHE_MAX_ENTRIES = 5000;
const recentAuthorCache = new Map();
const pendingAuthorCacheByClient = new WeakMap();

function buildAuthorCacheSignature(fields) {
  return [
    fields.handle ?? "",
    fields.displayName ?? "",
    fields.bio ?? "",
    fields.location ?? "",
    fields.region ?? "",
    fields.followerCount ?? "",
    fields.verified === null ? "" : String(fields.verified),
    fields.profileImageUrl ?? "",
    fields.profileUrl ?? "",
  ].join("\u001f");
}

function setRecentAuthorCacheEntry(key, id, signature) {
  if (recentAuthorCache.has(key)) {
    recentAuthorCache.delete(key);
  } else if (recentAuthorCache.size >= AUTHOR_CACHE_MAX_ENTRIES) {
    const oldestKey = recentAuthorCache.keys().next().value;
    if (oldestKey !== undefined) recentAuthorCache.delete(oldestKey);
  }
  recentAuthorCache.set(key, {
    id,
    signature,
    expiresAt: Date.now() + AUTHOR_CACHE_TTL_MS,
  });
}

async function upsertAuthorsBatch(events) {
  const uniqueMap = new Map();
  for (const event of events) {
    const fields = extractAuthorFields(event);
    if (fields && !uniqueMap.has(fields.key)) {
      uniqueMap.set(fields.key, fields);
    }
  }

  const idMap = new Map();
  if (uniqueMap.size === 0) {
    return idMap;
  }

  const now = Date.now();
  const rows = [];
  const sigByKey = new Map();
  const sortedFields = [...uniqueMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  for (const fields of sortedFields) {
    const sig = buildAuthorCacheSignature(fields);
    const cached = recentAuthorCache.get(fields.key);
    if (cached && now < cached.expiresAt && cached.signature === sig) {
      idMap.set(fields.key, cached.id);
    } else {
      sigByKey.set(fields.key, sig);
      rows.push(fields);
    }
  }

  if (rows.length === 0) {
    return idMap;
  }

  const platforms = rows.map((r) => r.platform);
  const extIds = rows.map((r) => r.externalAuthorId);

  const upsertQuery = `
    INSERT INTO authors (
      platform,
      external_author_id,
      handle,
      display_name,
      bio,
      location,
      region,
      follower_count,
      verified,
      account_created_at,
      profile_image_url,
      profile_url,
      platform_data,
      first_seen_at,
      last_seen_at,
      created_at,
      updated_at
    )
    SELECT
      u.platform,
      u.external_author_id,
      u.handle,
      u.display_name,
      u.bio,
      u.location,
      u.region,
      u.follower_count,
      u.verified,
      u.account_created_at,
      u.profile_image_url,
      u.profile_url,
      u.platform_data_text::jsonb,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    FROM UNNEST(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::text[],
      $5::text[],
      $6::text[],
      $7::text[],
      $8::bigint[],
      $9::boolean[],
      $10::timestamptz[],
      $11::text[],
      $12::text[],
      $13::text[]
    ) AS u(
      platform,
      external_author_id,
      handle,
      display_name,
      bio,
      location,
      region,
      follower_count,
      verified,
      account_created_at,
      profile_image_url,
      profile_url,
      platform_data_text
    )
    ON CONFLICT (
      platform,
      external_author_id
    )
    DO UPDATE SET
      handle = COALESCE(EXCLUDED.handle, authors.handle),
      display_name = COALESCE(EXCLUDED.display_name, authors.display_name),
      bio = COALESCE(EXCLUDED.bio, authors.bio),
      location = COALESCE(EXCLUDED.location, authors.location),
      region = COALESCE(EXCLUDED.region, authors.region),
      follower_count = COALESCE(EXCLUDED.follower_count, authors.follower_count),
      verified = COALESCE(EXCLUDED.verified, authors.verified),
      account_created_at = COALESCE(EXCLUDED.account_created_at, authors.account_created_at),
      profile_image_url = COALESCE(EXCLUDED.profile_image_url, authors.profile_image_url),
      profile_url = COALESCE(EXCLUDED.profile_url, authors.profile_url),
      platform_data = COALESCE(authors.platform_data, EXCLUDED.platform_data),
      last_seen_at = CURRENT_TIMESTAMP,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      authors.follower_count IS DISTINCT FROM COALESCE(EXCLUDED.follower_count, authors.follower_count)
      OR authors.handle IS DISTINCT FROM COALESCE(EXCLUDED.handle, authors.handle)
      OR authors.display_name IS DISTINCT FROM COALESCE(EXCLUDED.display_name, authors.display_name)
      OR authors.bio IS DISTINCT FROM COALESCE(EXCLUDED.bio, authors.bio)
      OR authors.verified IS DISTINCT FROM COALESCE(EXCLUDED.verified, authors.verified)
      OR authors.last_seen_at IS NULL
      OR authors.last_seen_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
  `;

  await queryWithTimeout(upsertQuery, [
    platforms,
    extIds,
    rows.map((r) => r.handle),
    rows.map((r) => r.displayName),
    rows.map((r) => r.bio),
    rows.map((r) => r.location),
    rows.map((r) => r.region),
    rows.map((r) => r.followerCount),
    rows.map((r) => r.verified),
    rows.map((r) => r.accountCreatedAt),
    rows.map((r) => r.profileImageUrl),
    rows.map((r) => r.profileUrl),
    rows.map((r) => r.platformDataJson),
  ]);

  const resolved = await queryWithTimeout(
    `
      SELECT id, platform, external_author_id
      FROM authors
      WHERE (platform, external_author_id) IN (
        SELECT * FROM UNNEST($1::text[], $2::text[])
      )
    `,
    [platforms, extIds],
  );

  const activeClient = txStorage.getStore();
  let pendingEntries = activeClient ? pendingAuthorCacheByClient.get(activeClient) : null;
  if (activeClient && !pendingEntries) {
    pendingEntries = [];
    pendingAuthorCacheByClient.set(activeClient, pendingEntries);
  }

  for (const row of resolved.rows) {
    const key = `${row.platform}:${row.external_author_id}`;
    idMap.set(key, row.id);
    const signature = sigByKey.get(key) || "";
    if (pendingEntries) {
      pendingEntries.push({ key, id: row.id, signature });
    } else {
      setRecentAuthorCacheEntry(key, row.id, signature);
    }
  }
  return idMap;
}

async function upsertAuthor(event) {
  const fields = extractAuthorFields(event);
  if (!fields) {
    return null;
  }
  const map = await upsertAuthorsBatch([event]);
  return map.get(fields.key) ?? null;
}

// ============================================================================
// EVENT PERSISTENCE
// ============================================================================

async function upsertEvent(event, collectionId) {
  if (!event || typeof event !== "object") {
    throw new Error("Cannot persist invalid event.");
  }

  if (!event.eventId) {
    throw new Error("Cannot persist event without eventId.");
  }

  if (!event.platform) {
    throw new Error(`Event '${event.eventId}' is missing platform.`);
  }

  if (!event.platformPostId) {
    throw new Error(`Event '${event.eventId}' is missing platformPostId.`);
  }

  const authorDbId = await upsertAuthor(event);

  const engagement = event?.engagement ?? {};

  const relationships = event?.relationships ?? {};

  const platformData = event?.platformData ?? {};

  const source = event?.source ?? {};

  const retrieval = event?.retrieval ?? {};

  const rawSource = event?.rawSource ?? null;

  // --------------------------------------------------------------------------
  // Required engagement fields
  // --------------------------------------------------------------------------

  /*
   * Reddit commonly has:
   *
   *   engagement.likes = null
   *   platformData.score = <actual Reddit score>
   *
   * Therefore use score as the likes-equivalent fallback.
   */
  const rawLikes =
    engagement.likes ??
    (event.platform === "reddit" ? platformData.score : null) ??
    event?.metrics?.likes ??
    0;

  const likes = toSafeInteger(rawLikes, 0);

  const replies = toSafeInteger(
    engagement.replies ?? event?.metrics?.comments ?? 0,
    0,
  );

  const reposts = toSafeInteger(
    engagement.reposts ?? event?.metrics?.shares ?? 0,
    0,
  );

  const quotes = toSafeInteger(engagement.quotes ?? 0, 0);

  const views = toSafeInteger(
    engagement.views ?? event?.metrics?.views ?? 0,
    0,
  );

  // --------------------------------------------------------------------------
  // Nullable engagement fields
  // --------------------------------------------------------------------------

  const bookmarks =
    engagement.bookmarks === null ||
    engagement.bookmarks === undefined ||
    engagement.bookmarks === ""
      ? null
      : toSafeInteger(engagement.bookmarks, null);

  const impressions =
    engagement.impressions === null ||
    engagement.impressions === undefined ||
    engagement.impressions === ""
      ? null
      : toSafeInteger(engagement.impressions, null);

  // --------------------------------------------------------------------------
  // Final defensive validation
  // --------------------------------------------------------------------------

  const requiredMetrics = {
    likes,
    replies,
    reposts,
    quotes,
    views,
  };

  for (const [metric, value] of Object.entries(requiredMetrics)) {
    if (value === null || value === undefined) {
      throw new Error(
        `Required engagement metric '${metric}' ` +
          `resolved to NULL for event '${event.eventId}'.`,
      );
    }

    const numeric = Number(value);

    if (!Number.isFinite(numeric) || numeric < 0) {
      throw new Error(
        `Required engagement metric '${metric}' ` +
          `is invalid for event '${event.eventId}': ${String(value)}`,
      );
    }
  }

  log(
    "Database",
    `Event engagement normalized | ` +
      `event=${event.eventId} | ` +
      `platform=${event.platform} | ` +
      `likes=${likes} | ` +
      `replies=${replies} | ` +
      `reposts=${reposts} | ` +
      `quotes=${quotes} | ` +
      `views=${views}`,
  );

  // --------------------------------------------------------------------------
  // PostgreSQL INSERT
  // --------------------------------------------------------------------------

  const query = `
    INSERT INTO events (
      event_id,
      platform,
      platform_post_id,
      collection_id,
      author_id,
      published_at,
      observed_at,
      edited_at,
      content_text,
      title,
      language,
      detected_language,
      language_confidence,
      content_fingerprint,
      hashtags,
      mentions,
      urls,
      attachments,
      likes,
      replies,
      reposts,
      quotes,
      bookmarks,
      views,
      impressions,
      reply_to_id,
      reply_to_author_id,
      quote_of_id,
      forward_of_id,
      conversation_id,
      possibly_sensitive,
      is_edited,
      author_followers,
      author_verified,
      canonical,
      source,
      retrieval,
      raw_source,
      platform_data,
      created_at
    )
    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5,
      $6,
      $7,
      $8,
      $9,
      $10,
      $11,
      $12,
      $13,
      $14,
      $15,
      $16,
      $17,
      $18,

      COALESCE($19, 0),
      COALESCE($20, 0),
      COALESCE($21, 0),
      COALESCE($22, 0),

      $23,

      COALESCE($24, 0),

      $25,
      $26,
      $27,
      $28,
      $29,
      $30,
      $31,
      $32,
      $33,
      $34,
      $35,
      $36,
      $37,
      $38,
      $39,

      CURRENT_TIMESTAMP
    )
    ON CONFLICT (
      platform,
      platform_post_id
    )
    DO UPDATE SET

      author_id =
        COALESCE(
          EXCLUDED.author_id,
          events.author_id
        ),

      observed_at =
        COALESCE(
          EXCLUDED.observed_at,
          events.observed_at
        ),

      edited_at =
        COALESCE(
          EXCLUDED.edited_at,
          events.edited_at
        ),

      content_text =
        COALESCE(
          EXCLUDED.content_text,
          events.content_text
        ),

      title =
        COALESCE(
          EXCLUDED.title,
          events.title
        ),

      language =
        COALESCE(
          EXCLUDED.language,
          events.language
        ),

      detected_language =
        COALESCE(
          EXCLUDED.detected_language,
          events.detected_language
        ),

      language_confidence =
        COALESCE(
          EXCLUDED.language_confidence,
          events.language_confidence
        ),

      content_fingerprint =
        COALESCE(
          EXCLUDED.content_fingerprint,
          events.content_fingerprint
        ),

      hashtags =
        COALESCE(
          EXCLUDED.hashtags,
          events.hashtags
        ),

      mentions =
        COALESCE(
          EXCLUDED.mentions,
          events.mentions
        ),

      urls =
        COALESCE(
          EXCLUDED.urls,
          events.urls
        ),

      attachments =
        COALESCE(
          EXCLUDED.attachments,
          events.attachments
        ),

      likes =
        EXCLUDED.likes,

      replies =
        EXCLUDED.replies,

      reposts =
        EXCLUDED.reposts,

      quotes =
        EXCLUDED.quotes,

      bookmarks =
        COALESCE(
          EXCLUDED.bookmarks,
          events.bookmarks
        ),

      views =
        EXCLUDED.views,

      impressions =
        COALESCE(
          EXCLUDED.impressions,
          events.impressions
        ),

      reply_to_id =
        COALESCE(
          EXCLUDED.reply_to_id,
          events.reply_to_id
        ),

      reply_to_author_id =
        COALESCE(
          EXCLUDED.reply_to_author_id,
          events.reply_to_author_id
        ),

      quote_of_id =
        COALESCE(
          EXCLUDED.quote_of_id,
          events.quote_of_id
        ),

      forward_of_id =
        COALESCE(
          EXCLUDED.forward_of_id,
          events.forward_of_id
        ),

      conversation_id =
        COALESCE(
          EXCLUDED.conversation_id,
          events.conversation_id
        ),

      possibly_sensitive =
        COALESCE(
          EXCLUDED.possibly_sensitive,
          events.possibly_sensitive
        ),

      is_edited =
        COALESCE(
          EXCLUDED.is_edited,
          events.is_edited
        ),

      author_followers =
        COALESCE(
          EXCLUDED.author_followers,
          events.author_followers
        ),

      author_verified =
        COALESCE(
          EXCLUDED.author_verified,
          events.author_verified
        ),

      canonical =
        COALESCE(
          events.canonical,
          EXCLUDED.canonical
        ),

      source =
        COALESCE(
          events.source,
          EXCLUDED.source
        ),

      retrieval =
        COALESCE(
          events.retrieval,
          EXCLUDED.retrieval
        ),

      raw_source =
        COALESCE(
          events.raw_source,
          EXCLUDED.raw_source
        ),

      platform_data =
        COALESCE(
          events.platform_data,
          EXCLUDED.platform_data
        )

    WHERE
      events.likes IS DISTINCT FROM EXCLUDED.likes
      OR events.replies IS DISTINCT FROM EXCLUDED.replies
      OR events.reposts IS DISTINCT FROM EXCLUDED.reposts
      OR events.quotes IS DISTINCT FROM EXCLUDED.quotes
      OR events.views IS DISTINCT FROM EXCLUDED.views
      OR events.content_text IS DISTINCT FROM COALESCE(EXCLUDED.content_text, events.content_text)
      OR events.title IS DISTINCT FROM COALESCE(EXCLUDED.title, events.title)

    RETURNING id
  `;

  const values = [
    event.eventId,
    event.platform,
    event.platformPostId,
    collectionId,
    authorDbId,
    extractPublishedAt(event),
    extractObservedAt(event),
    extractEditedAt(event),
    extractEventText(event),
    extractTitle(event),
    extractLanguage(event),
    extractDetectedLanguage(event),
    extractLanguageConfidence(event),
    extractContentFingerprint(event),
    json(extractHashtags(event)),
    json(extractMentions(event)),
    json(extractUrls(event)),
    json(extractAttachments(event)),
    likes,
    replies,
    reposts,
    quotes,
    bookmarks,
    views,
    impressions,
    relationships.replyToId ?? null,
    relationships.replyToAuthorId ?? null,
    relationships.quoteOfId ?? null,
    relationships.forwardOfId ?? relationships.crosspostOfId ?? null,
    relationships.conversationId ?? null,
    platformData.possiblySensitive ?? null,
    platformData.isEdited ?? null,
    platformData.authorFollowers ?? null,
    platformData.authorVerified ?? null,
    json(event),
    json(source),
    json(retrieval),
    json(rawSource),
    json(platformData),
  ];

  const result = await queryWithTimeout(query, values);

  if (result.rows[0]?.id) {
    return result.rows[0].id;
  }

  const existingEvent = await queryWithTimeout(
    `SELECT id FROM events WHERE platform = $1 AND platform_post_id = $2 LIMIT 1`,
    [event.platform, event.platformPostId]
  );

  if (!existingEvent.rows[0]) {
    throw new Error(`Failed to persist event '${event.eventId}'.`);
  }

  return existingEvent.rows[0].id;
}

async function persistEvents(data, collectionId) {
  const inputEvents = Array.isArray(data?.events) ? data.events : [];
  if (inputEvents.length === 0) {
    return [];
  }

  // Deterministic ordering by eventId + dedupe by (platform, platformPostId)
  // prevents circular locks and ON CONFLICT double-row errors in batch UNNEST.
  const ordered = [...inputEvents].sort((a, b) =>
    String(a?.eventId || "").localeCompare(String(b?.eventId || "")),
  );

  const uniqueMap = new Map();
  for (const ev of ordered) {
    if (!ev || typeof ev !== "object") {
      throw new Error("Cannot persist invalid event.");
    }
    if (!ev.eventId) {
      throw new Error("Cannot persist event without eventId.");
    }
    if (!ev.platform) {
      throw new Error(`Event '${ev.eventId}' is missing platform.`);
    }
    if (!ev.platformPostId) {
      throw new Error(`Event '${ev.eventId}' is missing platformPostId.`);
    }
    const dedupeKey = `${ev.platform}:${ev.platformPostId}`;
    if (!uniqueMap.has(dedupeKey)) {
      uniqueMap.set(dedupeKey, ev);
    }
  }

  const uniqueEvents = [...uniqueMap.values()];
  const authorIdMap = await upsertAuthorsBatch(uniqueEvents);

  const prepared = uniqueEvents.map((event) => {
    const engagement = event?.engagement ?? {};
    const relationships = event?.relationships ?? {};
    const platformData = event?.platformData ?? {};
    const source = event?.source ?? {};
    const retrieval = event?.retrieval ?? {};
    const rawSource = event?.rawSource ?? null;

    const rawLikes =
      engagement.likes ??
      (event.platform === "reddit" ? platformData.score : null) ??
      event?.metrics?.likes ??
      0;
    const likes = toSafeInteger(rawLikes, 0);
    const replies = toSafeInteger(
      engagement.replies ?? event?.metrics?.comments ?? 0,
      0,
    );
    const reposts = toSafeInteger(
      engagement.reposts ?? event?.metrics?.shares ?? 0,
      0,
    );
    const quotes = toSafeInteger(engagement.quotes ?? 0, 0);
    const views = toSafeInteger(
      engagement.views ?? event?.metrics?.views ?? 0,
      0,
    );

    const bookmarks =
      engagement.bookmarks === null ||
      engagement.bookmarks === undefined ||
      engagement.bookmarks === ""
        ? null
        : toSafeInteger(engagement.bookmarks, null);

    const impressions =
      engagement.impressions === null ||
      engagement.impressions === undefined ||
      engagement.impressions === ""
        ? null
        : toSafeInteger(engagement.impressions, null);

    for (const [metric, value] of Object.entries({
      likes,
      replies,
      reposts,
      quotes,
      views,
    })) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric < 0) {
        throw new Error(
          `Required engagement metric '${metric}' is invalid for event '${event.eventId}': ${String(value)}`,
        );
      }
    }

    const extAuthorId = extractEventAuthorId(event);
    const authorDbId = extAuthorId
      ? authorIdMap.get(`${event.platform}:${String(extAuthorId)}`) ?? null
      : null;

    const followerVal = platformData.authorFollowers;
    const authorFollowers =
      followerVal === null || followerVal === undefined
        ? null
        : toSafeInteger(followerVal, null);

    const langConfRaw = extractLanguageConfidence(event);
    const langConf =
      langConfRaw === null || langConfRaw === undefined || !Number.isFinite(Number(langConfRaw))
        ? null
        : Number(langConfRaw);

    return {
      eventId: event.eventId,
      platform: event.platform,
      platformPostId: event.platformPostId,
      collectionId,
      authorId: authorDbId,
      publishedAt: extractPublishedAt(event),
      observedAt: extractObservedAt(event),
      editedAt: extractEditedAt(event),
      contentText: extractEventText(event),
      title: extractTitle(event),
      language: extractLanguage(event),
      detectedLanguage: extractDetectedLanguage(event),
      languageConfidence: langConf,
      contentFingerprint: extractContentFingerprint(event),
      hashtagsJson: json(extractHashtags(event)),
      mentionsJson: json(extractMentions(event)),
      urlsJson: json(extractUrls(event)),
      attachmentsJson: json(extractAttachments(event)),
      likes,
      replies,
      reposts,
      quotes,
      bookmarks,
      views,
      impressions,
      replyToId: relationships.replyToId ?? null,
      replyToAuthorId: relationships.replyToAuthorId ?? null,
      quoteOfId: relationships.quoteOfId ?? null,
      forwardOfId: relationships.forwardOfId ?? relationships.crosspostOfId ?? null,
      conversationId: relationships.conversationId ?? null,
      possiblySensitive: typeof platformData.possiblySensitive === "boolean" ? platformData.possiblySensitive : null,
      isEdited: typeof platformData.isEdited === "boolean" ? platformData.isEdited : null,
      authorFollowers,
      authorVerified: typeof platformData.authorVerified === "boolean" ? platformData.authorVerified : null,
      canonicalJson: json(event),
      sourceJson: json(source),
      retrievalJson: json(retrieval),
      rawSourceJson: json(rawSource),
      platformDataJson: json(platformData),
    };
  });

  const batchUpsertQuery = `
    INSERT INTO events (
      event_id,
      platform,
      platform_post_id,
      collection_id,
      author_id,
      published_at,
      observed_at,
      edited_at,
      content_text,
      title,
      language,
      detected_language,
      language_confidence,
      content_fingerprint,
      hashtags,
      mentions,
      urls,
      attachments,
      likes,
      replies,
      reposts,
      quotes,
      bookmarks,
      views,
      impressions,
      reply_to_id,
      reply_to_author_id,
      quote_of_id,
      forward_of_id,
      conversation_id,
      possibly_sensitive,
      is_edited,
      author_followers,
      author_verified,
      canonical,
      source,
      retrieval,
      raw_source,
      platform_data,
      created_at
    )
    SELECT
      u.event_id,
      u.platform,
      u.platform_post_id,
      u.collection_id,
      u.author_id,
      u.published_at,
      u.observed_at,
      u.edited_at,
      u.content_text,
      u.title,
      u.language,
      u.detected_language,
      u.language_confidence,
      u.content_fingerprint,
      u.hashtags_text::jsonb,
      u.mentions_text::jsonb,
      u.urls_text::jsonb,
      u.attachments_text::jsonb,
      COALESCE(u.likes, 0),
      COALESCE(u.replies, 0),
      COALESCE(u.reposts, 0),
      COALESCE(u.quotes, 0),
      u.bookmarks,
      COALESCE(u.views, 0),
      u.impressions,
      u.reply_to_id,
      u.reply_to_author_id,
      u.quote_of_id,
      u.forward_of_id,
      u.conversation_id,
      u.possibly_sensitive,
      u.is_edited,
      u.author_followers,
      u.author_verified,
      u.canonical_text::jsonb,
      u.source_text::jsonb,
      u.retrieval_text::jsonb,
      u.raw_source_text::jsonb,
      u.platform_data_text::jsonb,
      CURRENT_TIMESTAMP
    FROM UNNEST(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::uuid[],
      $5::uuid[],
      $6::timestamptz[],
      $7::timestamptz[],
      $8::timestamptz[],
      $9::text[],
      $10::text[],
      $11::text[],
      $12::text[],
      $13::numeric[],
      $14::text[],
      $15::text[],
      $16::text[],
      $17::text[],
      $18::text[],
      $19::bigint[],
      $20::bigint[],
      $21::bigint[],
      $22::bigint[],
      $23::bigint[],
      $24::bigint[],
      $25::bigint[],
      $26::text[],
      $27::text[],
      $28::text[],
      $29::text[],
      $30::text[],
      $31::boolean[],
      $32::boolean[],
      $33::bigint[],
      $34::boolean[],
      $35::text[],
      $36::text[],
      $37::text[],
      $38::text[],
      $39::text[]
    ) AS u(
      event_id,
      platform,
      platform_post_id,
      collection_id,
      author_id,
      published_at,
      observed_at,
      edited_at,
      content_text,
      title,
      language,
      detected_language,
      language_confidence,
      content_fingerprint,
      hashtags_text,
      mentions_text,
      urls_text,
      attachments_text,
      likes,
      replies,
      reposts,
      quotes,
      bookmarks,
      views,
      impressions,
      reply_to_id,
      reply_to_author_id,
      quote_of_id,
      forward_of_id,
      conversation_id,
      possibly_sensitive,
      is_edited,
      author_followers,
      author_verified,
      canonical_text,
      source_text,
      retrieval_text,
      raw_source_text,
      platform_data_text
    )
    ON CONFLICT (platform, platform_post_id)
    DO UPDATE SET
      author_id = COALESCE(EXCLUDED.author_id, events.author_id),
      observed_at = COALESCE(EXCLUDED.observed_at, events.observed_at),
      edited_at = COALESCE(EXCLUDED.edited_at, events.edited_at),
      content_text = COALESCE(EXCLUDED.content_text, events.content_text),
      title = COALESCE(EXCLUDED.title, events.title),
      language = COALESCE(EXCLUDED.language, events.language),
      detected_language = COALESCE(EXCLUDED.detected_language, events.detected_language),
      language_confidence = COALESCE(EXCLUDED.language_confidence, events.language_confidence),
      content_fingerprint = COALESCE(EXCLUDED.content_fingerprint, events.content_fingerprint),
      hashtags = COALESCE(EXCLUDED.hashtags, events.hashtags),
      mentions = COALESCE(EXCLUDED.mentions, events.mentions),
      urls = COALESCE(EXCLUDED.urls, events.urls),
      attachments = COALESCE(EXCLUDED.attachments, events.attachments),
      likes = EXCLUDED.likes,
      replies = EXCLUDED.replies,
      reposts = EXCLUDED.reposts,
      quotes = EXCLUDED.quotes,
      bookmarks = COALESCE(EXCLUDED.bookmarks, events.bookmarks),
      views = EXCLUDED.views,
      impressions = COALESCE(EXCLUDED.impressions, events.impressions),
      reply_to_id = COALESCE(EXCLUDED.reply_to_id, events.reply_to_id),
      reply_to_author_id = COALESCE(EXCLUDED.reply_to_author_id, events.reply_to_author_id),
      quote_of_id = COALESCE(EXCLUDED.quote_of_id, events.quote_of_id),
      forward_of_id = COALESCE(EXCLUDED.forward_of_id, events.forward_of_id),
      conversation_id = COALESCE(EXCLUDED.conversation_id, events.conversation_id),
      possibly_sensitive = COALESCE(EXCLUDED.possibly_sensitive, events.possibly_sensitive),
      is_edited = COALESCE(EXCLUDED.is_edited, events.is_edited),
      author_followers = COALESCE(EXCLUDED.author_followers, events.author_followers),
      author_verified = COALESCE(EXCLUDED.author_verified, events.author_verified),
      canonical = COALESCE(events.canonical, EXCLUDED.canonical),
      source = COALESCE(events.source, EXCLUDED.source),
      retrieval = COALESCE(events.retrieval, EXCLUDED.retrieval),
      raw_source = COALESCE(events.raw_source, EXCLUDED.raw_source),
      platform_data = COALESCE(events.platform_data, EXCLUDED.platform_data)
    WHERE
      events.likes IS DISTINCT FROM EXCLUDED.likes
      OR events.replies IS DISTINCT FROM EXCLUDED.replies
      OR events.reposts IS DISTINCT FROM EXCLUDED.reposts
      OR events.quotes IS DISTINCT FROM EXCLUDED.quotes
      OR ABS(COALESCE(events.views, 0) - COALESCE(EXCLUDED.views, 0)) >= 10
      OR events.content_text IS DISTINCT FROM COALESCE(EXCLUDED.content_text, events.content_text)
      OR events.title IS DISTINCT FROM COALESCE(EXCLUDED.title, events.title)
  `;

  const platforms = prepared.map((r) => r.platform);
  const postIds = prepared.map((r) => r.platformPostId);

  await queryWithTimeout(batchUpsertQuery, [
    prepared.map((r) => r.eventId),
    platforms,
    postIds,
    prepared.map((r) => r.collectionId),
    prepared.map((r) => r.authorId),
    prepared.map((r) => r.publishedAt),
    prepared.map((r) => r.observedAt),
    prepared.map((r) => r.editedAt),
    prepared.map((r) => r.contentText),
    prepared.map((r) => r.title),
    prepared.map((r) => r.language),
    prepared.map((r) => r.detectedLanguage),
    prepared.map((r) => r.languageConfidence),
    prepared.map((r) => r.contentFingerprint),
    prepared.map((r) => r.hashtagsJson),
    prepared.map((r) => r.mentionsJson),
    prepared.map((r) => r.urlsJson),
    prepared.map((r) => r.attachmentsJson),
    prepared.map((r) => r.likes),
    prepared.map((r) => r.replies),
    prepared.map((r) => r.reposts),
    prepared.map((r) => r.quotes),
    prepared.map((r) => r.bookmarks),
    prepared.map((r) => r.views),
    prepared.map((r) => r.impressions),
    prepared.map((r) => r.replyToId),
    prepared.map((r) => r.replyToAuthorId),
    prepared.map((r) => r.quoteOfId),
    prepared.map((r) => r.forwardOfId),
    prepared.map((r) => r.conversationId),
    prepared.map((r) => r.possiblySensitive),
    prepared.map((r) => r.isEdited),
    prepared.map((r) => r.authorFollowers),
    prepared.map((r) => r.authorVerified),
    prepared.map((r) => r.canonicalJson),
    prepared.map((r) => r.sourceJson),
    prepared.map((r) => r.retrievalJson),
    prepared.map((r) => r.rawSourceJson),
    prepared.map((r) => r.platformDataJson),
  ]);

  const resolvedRows = await queryWithTimeout(
    `
      SELECT id, event_id, platform, platform_post_id
      FROM events
      WHERE (platform, platform_post_id) IN (
        SELECT * FROM UNNEST($1::text[], $2::text[])
      )
    `,
    [platforms, postIds],
  );

  const eventDbMap = new Map();
  for (const row of resolvedRows.rows) {
    eventDbMap.set(`${row.platform}:${row.platform_post_id}`, row.id);
  }

  const persistedEvents = [];
  for (const event of uniqueEvents) {
    const dbId = eventDbMap.get(`${event.platform}:${event.platformPostId}`);
    if (!dbId) {
      throw new Error(`Failed to persist event '${event.eventId}'.`);
    }
    persistedEvents.push({
      eventId: event.eventId,
      databaseId: dbId,
      platform: event.platform,
      platformPostId: event.platformPostId,
    });
  }

  log("Database", `Batch persisted ${persistedEvents.length} events + ${authorIdMap.size} authors in 4 queries.`);
  return persistedEvents;
}

// ============================================================================
// TREND EVENT LINKS
// ============================================================================

async function persistTrendEvent(trendId, eventDbId, collectionId) {
  await persistTrendEvents(trendId, collectionId, [{ databaseId: eventDbId }]);
}

async function persistTrendEvents(trendId, collectionId, persistedEvents) {
  const uniqueEventIds = [
    ...new Set(
      (persistedEvents || [])
        .map((e) => e?.databaseId)
        .filter(Boolean),
    ),
  ];
  if (uniqueEventIds.length === 0) {
    return;
  }

  const query = `
    INSERT INTO trend_events (
      trend_id,
      event_id,
      collection_id,
      first_seen_at
    )
    SELECT
      $1::uuid,
      eid,
      $2::uuid,
      CURRENT_TIMESTAMP
    FROM UNNEST($3::uuid[]) AS eid
    ON CONFLICT (
      trend_id,
      event_id
    )
    DO NOTHING
  `;

  await queryWithTimeout(query, [trendId, collectionId, uniqueEventIds]);
}

// ============================================================================
// TREND SNAPSHOT
// ============================================================================

async function createTrendSnapshot(data, trend, collection, analytics) {
  const metrics = calculateSnapshotMetrics(data.events);

  const trendAnalytics = analytics.trend ?? {};

  const rank =
    trendAnalytics?.globalRanking?.leaderboardPosition ??
    trendAnalytics?.globalRanking?.rank ??
    null;

  const score = trendAnalytics?.trendScore ?? trendAnalytics?.score ?? null;

  const tier =
    trendAnalytics?.influence?.viralityTier ?? trendAnalytics?.tier ?? null;

  const capturedAt =
    collection.observed_at ??
    collection.started_at ??
    collection.created_at ??
    resolveCollectionTimestamp(data);

  const query = `
    INSERT INTO trend_snapshots (
      trend_id,
      collection_id,
      captured_at,
      rank,
      score,
      tier,
      post_count,
      unique_authors,
      likes,
      replies,
      reposts,
      quotes,
      reach,
      latest_event_at,
      created_at
    )
    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5,
      $6,
      $7,
      $8,
      $9,
      $10,
      $11,
      $12,
      $13,
      $14,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT (
      trend_id,
      captured_at
    )
    DO UPDATE SET
      collection_id =
        EXCLUDED.collection_id,

      rank =
        EXCLUDED.rank,

      score =
        EXCLUDED.score,

      tier =
        EXCLUDED.tier,

      post_count =
        EXCLUDED.post_count,

      unique_authors =
        EXCLUDED.unique_authors,

      likes =
        EXCLUDED.likes,

      replies =
        EXCLUDED.replies,

      reposts =
        EXCLUDED.reposts,

      quotes =
        EXCLUDED.quotes,

      reach =
        EXCLUDED.reach,

      latest_event_at =
        EXCLUDED.latest_event_at

    RETURNING id
  `;

  const result = await queryWithTimeout(query, [
    trend.id,
    collection.id,
    capturedAt,
    rank,
    score,
    tier,
    metrics.postCount,
    metrics.uniqueAuthors,
    metrics.likes,
    metrics.replies,
    metrics.reposts,
    metrics.quotes,
    metrics.reach,
    metrics.latestEventAt,
  ]);

  if (!result.rows[0]) {
    throw new Error(`Failed to create trend snapshot for trend '${trend.id}'.`);
  }

  return {
    id: result.rows[0].id,

    metrics,
  };
}

// ============================================================================
// ANALYTICS ARCHIVE
// ============================================================================

async function persistAnalyticsSnapshot(snapshotId, analytics) {
  const trendAnalytics = analytics?.trend;
  if (!trendAnalytics || typeof trendAnalytics !== "object") {
    return;
  }

  const payload = {
    description: trendAnalytics.description ?? null,
    trendScore: trendAnalytics.trendScore ?? null,
    growthPercent: trendAnalytics.growthPercent ?? null,
    fastestPlatform: trendAnalytics.fastestPlatform ?? null,
    platformActivity: trendAnalytics.platformActivity ?? null,
    lifecycle: trendAnalytics.lifecycle ?? null,
    globalRanking: trendAnalytics.globalRanking ?? null,
    forecastData: trendAnalytics.forecastData ?? null,
    influence: trendAnalytics.influence ?? null,
    pressIntel: trendAnalytics.pressIntel ?? null,
    domainIntelligence: trendAnalytics.domainIntelligence ?? null,
  };

  await queryWithTimeout(
    `
      UPDATE trend_snapshots
      SET analytics = $2
      WHERE id = $1
    `,
    [snapshotId, json(payload)],
  );

  if (
    typeof trendAnalytics.description === "string" &&
    trendAnalytics.description.trim() &&
    trendAnalytics.description !== "No description available."
  ) {
    await queryWithTimeout(
      `
        UPDATE trends
        SET description = $2,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = (SELECT trend_id FROM trend_snapshots WHERE id = $1)
      `,
      [snapshotId, trendAnalytics.description.trim()],
    );
  }
}

// ============================================================================
// SENTIMENT SNAPSHOT
// ============================================================================

async function persistSentimentSnapshot(snapshotId, sentiment) {
  if (!sentiment) {
    return;
  }

  let positiveCount = 0;
  let neutralCount = 0;
  let negativeCount = 0;

  const assocs = Array.isArray(sentiment.eventAssociations) ? sentiment.eventAssociations : [];
  if (assocs.length > 0) {
    for (const a of assocs) {
      const lbl = String(a?.sentimentLabel || '').toLowerCase();
      if (lbl === 'positive') positiveCount++;
      else if (lbl === 'negative') negativeCount++;
      else if (lbl === 'neutral') neutralCount++;
      else if (lbl === 'mixed') {
        positiveCount += 0.5;
        negativeCount += 0.5;
      }
    }
    positiveCount = Math.round(positiveCount);
    negativeCount = Math.round(negativeCount);
    neutralCount = Math.round(neutralCount);
  } else if (sentiment.distribution && typeof sentiment.distribution === 'object') {
    const batchTotal = Math.max(
      1,
      Array.isArray(sentiment.batches)
        ? sentiment.batches.reduce((sum, b) => sum + (Array.isArray(b.eventIds) ? b.eventIds.length : 0), 0)
        : 100
    );
    const d = sentiment.distribution;
    const mixedHalf = Number(d.mixed || 0) * 0.5;
    positiveCount = Math.round((Number(d.positive || 0) + mixedHalf) * batchTotal);
    negativeCount = Math.round((Number(d.negative || 0) + mixedHalf) * batchTotal);
    neutralCount = Math.round(Number(d.neutral || 0) * batchTotal);
  }

  const totalCount = positiveCount + neutralCount + negativeCount;
  const posPct = totalCount > 0 ? Number(((positiveCount / totalCount) * 100).toFixed(4)) : null;
  const neuPct = totalCount > 0 ? Number(((neutralCount / totalCount) * 100).toFixed(4)) : null;
  const negPct = totalCount > 0 ? Number(((negativeCount / totalCount) * 100).toFixed(4)) : null;
  const polarityIndex =
    totalCount > 0 ? Number(((positiveCount - negativeCount) / totalCount).toFixed(5)) : null;

  /*
   * Store the complete JEV sentiment analytics object directly
   * into the 'data' JSONB column of trend_sentiment_snapshots,
   * alongside normalized scalar counts & percentages for SQL queries.
   */
  const query = `
    INSERT INTO trend_sentiment_snapshots (
      snapshot_id,
      positive_count,
      neutral_count,
      negative_count,
      positive_percentage,
      neutral_percentage,
      negative_percentage,
      polarity_index,
      data
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9
    )
    ON CONFLICT (
      snapshot_id
    )
    DO UPDATE SET
      positive_count = EXCLUDED.positive_count,
      neutral_count = EXCLUDED.neutral_count,
      negative_count = EXCLUDED.negative_count,
      positive_percentage = EXCLUDED.positive_percentage,
      neutral_percentage = EXCLUDED.neutral_percentage,
      negative_percentage = EXCLUDED.negative_percentage,
      polarity_index = EXCLUDED.polarity_index,
      data = EXCLUDED.data
  `;

  await queryWithTimeout(
    query,
    [
      snapshotId,
      positiveCount,
      neutralCount,
      negativeCount,
      posPct,
      neuPct,
      negPct,
      polarityIndex,
      JSON.stringify(sentiment),
    ],
  );
}

/**
 * Coordinates relational persistence for multi-narrative intelligence:
 * global narratives, trend links, per-batch decisions, relevant event links,
 * and narrative-level snapshots.
 */
async function persistNarrativeIntelligence({ trend, collection, snapshot, persistedEvents, sentiment }) {
  if (!sentiment || !trend?.id) return;

  const batches = Array.isArray(sentiment.batches) ? sentiment.batches : [];
  const narrativeSummaries = Array.isArray(sentiment.narratives) ? sentiment.narratives : [];
  const eventAssociations = Array.isArray(sentiment.eventAssociations) ? sentiment.eventAssociations : [];
  if (batches.length === 0 && narrativeSummaries.length === 0) return;

  const extToDbId = new Map();
  for (const pe of persistedEvents || []) {
    if (pe?.eventId && pe?.databaseId) {
      extToDbId.set(String(pe.eventId), pe.databaseId);
    }
  }

  const normalizeKey = (txt) =>
    String(txt || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  // 1. Upsert global narratives and trend links
  const canonicalNarIdMap = new Map();
  const persistedNarratives = new Map();
  for (const ns of narrativeSummaries) {
    if (!ns?.id || !ns?.description) continue;
    const normKey = normalizeKey(ns.description);
    const titleVal = ns.title || ns.description.slice(0, 88);
    const existingNar = await queryWithTimeout(
      `SELECT id FROM narratives WHERE id = $1 OR normalized_key = $2 LIMIT 1`,
      [ns.id, normKey],
    );
    let resolvedNarId = existingNar.rows[0]?.id;
    if (resolvedNarId) {
      await queryWithTimeout(
        `UPDATE narratives SET title = COALESCE($2, title), updated_at = NOW() WHERE id = $1`,
        [resolvedNarId, titleVal],
      );
    } else {
      const upNar = await queryWithTimeout(
        `
          INSERT INTO narratives (id, title, description, normalized_key, keywords, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW())
          ON CONFLICT DO NOTHING
          RETURNING id
        `,
        [ns.id, titleVal, ns.description, normKey, JSON.stringify(ns.keywords || [])],
      );
      resolvedNarId = upNar.rows[0]?.id;
      if (!resolvedNarId) {
        const retrySel = await queryWithTimeout(
          `SELECT id FROM narratives WHERE id = $1 OR normalized_key = $2 LIMIT 1`,
          [ns.id, normKey],
        );
        resolvedNarId = retrySel.rows[0]?.id || ns.id;
      }
    }
    canonicalNarIdMap.set(ns.id, resolvedNarId);
    if (!persistedNarratives.has(resolvedNarId)) {
      persistedNarratives.set(resolvedNarId, {
        id: resolvedNarId,
        title: titleVal,
        description: ns.description,
        keywords: Array.isArray(ns.keywords) ? ns.keywords : [],
        trendLabel: trend.canonical_label || trend.trend_key || undefined,
      });
    }

    const relEvCnt = Math.max(0, Number(ns.relevantEventCount || 0));
    const batchCnt = batches.filter((b) => b.primaryNarrativeId === ns.id).length;

    await queryWithTimeout(
      `
        INSERT INTO narrative_trend_links (
          narrative_id, trend_id, first_seen_at, last_seen_at,
          batch_count, relevant_event_count, latest_sentiment, latest_stance
        )
        VALUES ($1, $2, NOW(), NOW(), $3, $4, $5, $6)
        ON CONFLICT (narrative_id, trend_id)
        DO UPDATE SET
          last_seen_at = NOW(),
          batch_count = narrative_trend_links.batch_count + EXCLUDED.batch_count,
          relevant_event_count = GREATEST(narrative_trend_links.relevant_event_count, EXCLUDED.relevant_event_count),
          latest_sentiment = COALESCE(EXCLUDED.latest_sentiment, narrative_trend_links.latest_sentiment),
          latest_stance = COALESCE(EXCLUDED.latest_stance, narrative_trend_links.latest_stance)
      `,
      [resolvedNarId, trend.id, batchCnt, relEvCnt, ns.sentimentResult || null, ns.stance || null],
    );

    if (snapshot?.id) {
      await queryWithTimeout(
        `
          INSERT INTO narrative_snapshots (
            id, narrative_id, trend_id, snapshot_id, captured_at,
            batch_volume, relevant_event_count, affect, distribution,
            sentiment_result, stance
          )
          VALUES ($1, $2, $3, $4, NOW(), $5, $6, $7::jsonb, $8::jsonb, $9, $10)
          ON CONFLICT (narrative_id, snapshot_id)
          DO UPDATE SET
            batch_volume = EXCLUDED.batch_volume,
            relevant_event_count = EXCLUDED.relevant_event_count,
            affect = EXCLUDED.affect,
            distribution = EXCLUDED.distribution,
            sentiment_result = EXCLUDED.sentiment_result,
            stance = EXCLUDED.stance
        `,
        [
          randomUUID(),
          resolvedNarId,
          trend.id,
          snapshot.id,
          Number(ns.batchVolume || 0),
          relEvCnt,
          JSON.stringify(ns.affect || null),
          JSON.stringify(ns.distribution || null),
          ns.sentimentResult || null,
          ns.stance || null,
        ],
      );
    }
  }

  // 2. Persist per-batch classification records (idempotent by collection.id + batchIndex)
  const batchIdByIndex = new Map();
  for (const b of batches) {
    const idx = Number(b.batchIndex || 0);
    const batchKey = `${collection.id}:${idx}`;
    const resolvedNarId = b.primaryNarrativeId
      ? canonicalNarIdMap.get(b.primaryNarrativeId) || b.primaryNarrativeId
      : null;
    const validStatus = ["matched", "proposed", "mixed", "unmatched", "insufficient_evidence", "failed"].includes(b.status)
      ? b.status
      : "mixed";
    const batchUuid = randomUUID();
    const res = await queryWithTimeout(
      `
        INSERT INTO narrative_batches (
          id, collection_id, trend_id, batch_index, batch_key, status,
          primary_narrative_id, confidence, relevance, stance, sentiment_result,
          affect, distribution, event_count, meta, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::jsonb, NOW())
        ON CONFLICT (batch_key)
        DO UPDATE SET
          status = EXCLUDED.status,
          primary_narrative_id = EXCLUDED.primary_narrative_id,
          confidence = EXCLUDED.confidence,
          relevance = EXCLUDED.relevance,
          stance = EXCLUDED.stance,
          sentiment_result = EXCLUDED.sentiment_result,
          affect = EXCLUDED.affect,
          distribution = EXCLUDED.distribution,
          event_count = EXCLUDED.event_count
        RETURNING id
      `,
      [
        batchUuid,
        collection.id,
        trend.id,
        idx,
        batchKey,
        validStatus,
        resolvedNarId,
        b.confidence ?? null,
        b.relevance ?? null,
        b.stance?.label ?? null,
        b.result ?? null,
        JSON.stringify(b.affect || null),
        JSON.stringify(b.distribution || null),
        Array.isArray(b.eventIds) ? b.eventIds.length : 0,
        JSON.stringify({ source: b.source || "jev" }),
      ],
    );
    batchIdByIndex.set(idx, res.rows[0]?.id || batchUuid);
  }

  // 3. Persist evidence-aware narrative_event_links
  for (const assoc of eventAssociations) {
    const dbEventId = extToDbId.get(String(assoc.postId));
    const resolvedNarId = canonicalNarIdMap.get(assoc.narrativeId) || assoc.narrativeId;
    if (!dbEventId || !resolvedNarId) continue;
    const batchIdx = batches.find((b) => Array.isArray(b.eventIds) && b.eventIds.includes(String(assoc.postId)))?.batchIndex;
    const batchDbId = batchIdx !== undefined ? batchIdByIndex.get(Number(batchIdx)) || null : null;

    await queryWithTimeout(
      `
        INSERT INTO narrative_event_links (
          narrative_id, event_id, trend_id, batch_id, relevance,
          sentiment_label, stance, is_estimate, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        ON CONFLICT (narrative_id, event_id, trend_id)
        DO UPDATE SET
          relevance = GREATEST(narrative_event_links.relevance, EXCLUDED.relevance),
          sentiment_label = COALESCE(EXCLUDED.sentiment_label, narrative_event_links.sentiment_label),
          stance = COALESCE(EXCLUDED.stance, narrative_event_links.stance)
      `,
      [
        resolvedNarId,
        dbEventId,
        trend.id,
        batchDbId,
        Number(assoc.relevance || 0.5),
        assoc.sentimentLabel || null,
        assoc.stance || null,
        assoc.isEstimate !== false,
      ],
    );
  }

  // 4. Phase 3: Lightweight non-blocking streaming cluster assignment
  if (persistedNarratives.size > 0) {
    void enqueueLiveNarrativeClustering(Array.from(persistedNarratives.values())).catch(() => {});
  }
}

// ============================================================================
// DEMOGRAPHIC SNAPSHOT
// ============================================================================

function buildFallbackAuthorProfiles(events) {
  const profiles = [];
  const seen = new Set();

  for (const event of events) {
    const authorId = extractEventAuthorId(event);

    if (!authorId) {
      continue;
    }

    const key = `${event.platform}:${authorId}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    profiles.push({
      platform: event.platform,

      authorId: String(authorId),

      handle: event?.author?.authorHandle ?? event?.author?.username ?? null,

      displayName: event?.author?.authorName ?? event?.author?.name ?? null,

      bio: event?.author?.authorBio ?? event?.author?.bio ?? null,

      location:
        event?.author?.authorLocation ?? event?.author?.location ?? null,

      followerCount:
        event?.platformData?.authorFollowers ??
        event?.author?.profile?.followers ??
        event?.author?.followers ??
        null,

      verified:
        event?.platformData?.authorVerified ??
        event?.author?.profile?.verified ??
        event?.author?.verified ??
        null,

      accountCreatedAt:
        event?.platformData?.authorCreatedAt ??
        event?.author?.accountCreatedAt ??
        event?.author?.profile?.createdAt ??
        null,
    });
  }

  return profiles;
}

async function persistDemographicSnapshot(snapshotId, demographic) {
  if (!demographic) {
    return;
  }

  const ageDistribution =
    demographic?.ageDistribution ?? demographic?.age_distribution ?? null;

  const genderDistribution =
    demographic?.genderDistribution ?? demographic?.gender_distribution ?? null;

  const professionalInterests =
    demographic?.professionalInterests ??
    demographic?.professional_interests ??
    null;

  const query = `
    INSERT INTO trend_demographic_snapshots (
      snapshot_id,
      age_distribution,
      gender_distribution,
      professional_interests,
      data
    )
    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5
    )
    ON CONFLICT (
      snapshot_id
    )
    DO UPDATE SET
      age_distribution =
        EXCLUDED.age_distribution,

      gender_distribution =
        EXCLUDED.gender_distribution,

      professional_interests =
        EXCLUDED.professional_interests,

      data =
        EXCLUDED.data
  `;

  await queryWithTimeout(query, [
    snapshotId,
    json(ageDistribution),
    json(genderDistribution),
    json(professionalInterests),
    json(demographic),
  ]);
}

// ============================================================================
// NETWORK SNAPSHOT
// ============================================================================

function resolveNetworkTopInfluencerScore(network) {
  const topInfluencer = network?.topInfluencers?.[0];

  if (!topInfluencer) {
    return null;
  }

  const candidates = [
    topInfluencer?.influence?.score,
    topInfluencer?.influenceScore,
    topInfluencer?.score,
    topInfluencer?.influence,
  ];

  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === "") {
      continue;
    }

    const numeric = Number(candidate);

    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  return null;
}

function resolveNetworkTopInfluencerId(network) {
  const topInfluencer = network?.topInfluencers?.[0];

  if (!topInfluencer) {
    return null;
  }

  return topInfluencer.authorId ?? topInfluencer.id ?? null;
}

function inferPlatformFromExternalId(externalId) {
  if (typeof externalId !== "string") {
    return null;
  }

  const separatorIndex = externalId.indexOf(":");

  if (separatorIndex <= 0) {
    return null;
  }

  const prefix = externalId.slice(0, separatorIndex).trim().toLowerCase();

  if (SUPPORTED_PLATFORMS.includes(prefix)) {
    return prefix;
  }

  return null;
}

function resolveNetworkEdgePlatform(edge, network, events = []) {
  const explicitPlatform =
    edge?.platform ??
    edge?.sourcePlatform ??
    edge?.targetPlatform ??
    network?.platform ??
    null;

  if (explicitPlatform) {
    const normalized = String(explicitPlatform).trim().toLowerCase();

    if (SUPPORTED_PLATFORMS.includes(normalized)) {
      return normalized;
    }
  }

  const candidates = [edge?.source, edge?.target];

  for (const candidate of candidates) {
    const inferred = inferPlatformFromExternalId(candidate);

    if (inferred) {
      return inferred;
    }
  }

  const platforms = new Set(
    events.map((event) => event?.platform).filter(Boolean),
  );

  if (platforms.size === 1) {
    return [...platforms][0];
  }

  return null;
}

async function resolveAuthorDbId(platform, externalAuthorId) {
  if (!platform || !externalAuthorId) {
    return null;
  }

  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    return null;
  }

  const result = await queryWithTimeout(
    `
        SELECT id
        FROM authors
        WHERE
          platform = $1
          AND external_author_id = $2
        LIMIT 1
      `,
    [platform, String(externalAuthorId)],
  );

  return result.rows[0]?.id ?? null;
}

function compactNetworkNode(node) {
  if (!node || typeof node !== "object") return null;
  return {
    id: node.id,
    username: node.username ?? null,
    label: node.label ?? null,
    platform: node.platform ?? "x",
    displayName: node.displayName ?? null,
    influenceScore: node.influenceScore ?? node.score ?? 0,
    score: node.score ?? node.influenceScore ?? 0,
    networkSignals: node.networkSignals
      ? {
          followers: Number(node.networkSignals.followers || 0),
          reach: Number(node.networkSignals.reach || 0),
          totalInteractions: Number(node.networkSignals.totalInteractions || 0),
        }
      : undefined,
    centrality: node.centrality
      ? {
          pagerank: Number(node.centrality.pagerank || 0),
          betweennessCentrality: Number(node.centrality.betweennessCentrality || 0),
        }
      : undefined,
  };
}

function compactNetworkEdge(edge) {
  if (!edge || typeof edge !== "object") return null;
  return {
    source: edge.source,
    target: edge.target,
    firstInteraction: edge.firstInteraction ?? null,
    lastInteraction: edge.lastInteraction ?? null,
    weight: Number(edge.weight || 1),
    interactions: edge.interactions
      ? {
          quotes: Number(edge.interactions.quotes || 0),
          replies: Number(edge.interactions.replies || 0),
          follows: Number(edge.interactions.follows || 0),
        }
      : undefined,
  };
}

async function persistNetworkSnapshot(snapshotId, network) {
  if (!network) {
    return;
  }

  const summary = network.summary ?? {};

  const topInfluencerScore = resolveNetworkTopInfluencerScore(network);

  const topInfluencerId = resolveNetworkTopInfluencerId(network);

  const topInfluencerPlatform = inferPlatformFromExternalId(topInfluencerId);

  let topInfluencerAuthorDbId = null;

  if (topInfluencerId && topInfluencerPlatform) {
    topInfluencerAuthorDbId = await resolveAuthorDbId(
      topInfluencerPlatform,
      topInfluencerId,
    );
  }

  const nodeCount = Number(summary.nodes ?? network.nodes?.length ?? 0);

  const edgeCount = Number(summary.edges ?? network.edges?.length ?? 0);

  const communityCount = Number(
    summary.communities ??
      (Array.isArray(network.communities) ? network.communities.length : 0),
  );

  const density = Number(summary.density ?? network.density ?? 0);

  const networkData = {
    nodes: Array.isArray(network.nodes)
      ? network.nodes.slice(0, 50).map(compactNetworkNode).filter(Boolean)
      : [],
    edges: Array.isArray(network.edges)
      ? network.edges.slice(0, 120).map(compactNetworkEdge).filter(Boolean)
      : [],
    topInfluencers: Array.isArray(network.topInfluencers)
      ? network.topInfluencers.slice(0, 15).map(compactNetworkNode).filter(Boolean)
      : [],
    suspectedCIB: Boolean(network.suspectedCIB),
  };

  const relationshipCounts = network.relationshipCounts ?? null;
  const propagation = network.propagation ?? network.behaviorPattern ?? null;

  const query = `
    INSERT INTO trend_network_snapshots (
      snapshot_id,
      nodes,
      edges,
      communities,
      density,
      top_influencer_author_id,
      top_influencer_score,
      relationship_counts,
      propagation,
      data
    )
    VALUES (
      $1,
      $2,
      $3,
      $4,
      $5,
      $6,
      $7,
      $8,
      $9,
      $10
    )
    ON CONFLICT (
      snapshot_id
    )
    DO UPDATE SET
      nodes =
        EXCLUDED.nodes,

      edges =
        EXCLUDED.edges,

      communities =
        EXCLUDED.communities,

      density =
        EXCLUDED.density,

      top_influencer_author_id =
        EXCLUDED.top_influencer_author_id,

      top_influencer_score =
        EXCLUDED.top_influencer_score,

      relationship_counts =
        EXCLUDED.relationship_counts,

      propagation =
        EXCLUDED.propagation,

      data =
        EXCLUDED.data
  `;

  await queryWithTimeout(query, [
    snapshotId,

    Number.isFinite(nodeCount) ? nodeCount : 0,

    Number.isFinite(edgeCount) ? edgeCount : 0,

    Number.isFinite(communityCount) ? communityCount : 0,

    Number.isFinite(density) ? density : 0,

    topInfluencerAuthorDbId,

    topInfluencerScore ?? null,

    json(relationshipCounts),

    json(propagation),

    json(networkData),
  ]);
}

// ============================================================================
// NETWORK RELATIONSHIPS
// ============================================================================

async function persistNetworkRelationships(collectionId, network, events = []) {
  if (!network) {
    return;
  }

  const edges = Array.isArray(network.edges) ? network.edges : [];

  await queryWithTimeout(
    `
      DELETE FROM network_relationships
      WHERE collection_id = $1
    `,
    [collectionId],
  );

  for (const edge of edges) {
    const interactions = edge?.interactions ?? {};

    const relationshipTypes = [
      ["follow", interactions.follows],
      ["like", interactions.likes],
      ["mention", interactions.mentions],
      ["reply", interactions.replies],
      ["quote", interactions.quotes],
      ["repost", interactions.reposts],
    ];

    const platform = resolveNetworkEdgePlatform(edge, network, events);

    if (!platform) {
      log(
        "Database",
        `Skipping network edge because platform could not be resolved | ` +
          `source=${edge?.source ?? "unknown"} | ` +
          `target=${edge?.target ?? "unknown"}`,
      );

      continue;
    }

    if (!SUPPORTED_PLATFORMS.includes(platform)) {
      log(
        "Database",
        `Skipping network edge because platform '${platform}' ` +
          `is unsupported | ` +
          `source=${edge?.source ?? "unknown"} | ` +
          `target=${edge?.target ?? "unknown"}`,
      );

      continue;
    }

    const sourceAuthorDbId = await resolveAuthorDbId(platform, edge?.source);

    const targetAuthorDbId = await resolveAuthorDbId(platform, edge?.target);

    for (const [relationshipType, count] of relationshipTypes) {
      const numericCount = Number(count ?? 0);

      if (!Number.isFinite(numericCount) || numericCount <= 0) {
        continue;
      }

      const query = `
        INSERT INTO network_relationships (
          collection_id,
          event_id,
          source_author_id,
          target_author_id,
          source_external_id,
          target_external_id,
          platform,
          relationship_type,
          occurred_at,
          metadata,
          created_at
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          CURRENT_TIMESTAMP
        )
      `;

      await queryWithTimeout(query, [
        collectionId,

        null,

        sourceAuthorDbId,
        targetAuthorDbId,

        edge?.source ?? null,

        edge?.target ?? null,

        platform,

        relationshipType,

        edge?.lastInteraction ?? new Date().toISOString(),

        json({
          count: numericCount,

          firstInteraction: edge?.firstInteraction ?? null,

          lastInteraction: edge?.lastInteraction ?? null,

          eventIds: Array.isArray(edge?.eventIds) ? edge.eventIds : [],
        }),
      ]);
    }
  }
}

// ============================================================================
// COLLECTION STATUS
// ============================================================================

async function markCollectionCompleted(collectionId, eventCount) {
  const query = `
    UPDATE collections
    SET
      status = 'completed',

      completed_at =
        COALESCE(
          completed_at,
          CURRENT_TIMESTAMP
        ),

      event_count = $2

    WHERE id = $1
  `;

  const result = await queryWithTimeout(query, [collectionId, eventCount]);

  if (result.rowCount !== 1) {
    throw new Error(
      `Failed to mark collection '${collectionId}' as completed.`,
    );
  }
}

// ============================================================================
// DATABASE TRANSACTION
// ============================================================================

async function withTransaction(callback) {
  if (shuttingDown) {
    throw new Error("Transaction aborted because shutdown is in progress.");
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = await pgPool.connect();
    try {
      if (shuttingDown) {
        throw new Error("Transaction aborted because shutdown is in progress.");
      }

      await client.query({ text: "BEGIN", query_timeout: 30_000 });

      const result = await txStorage.run(client, async () => {
        if (shuttingDown) {
          throw new Error("Transaction aborted because shutdown started after BEGIN.");
        }
        return await callback();
      });

      if (shuttingDown) {
        throw new Error("Transaction aborted because shutdown started before COMMIT.");
      }

      await client.query({ text: "COMMIT", query_timeout: 30_000 });
      const pendingAuthors = pendingAuthorCacheByClient.get(client);
      if (pendingAuthors) {
        for (const entry of pendingAuthors) {
          setRecentAuthorCacheEntry(entry.key, entry.id, entry.signature);
        }
      }
      return result;
    } catch (err) {
      try {
        await client.query({ text: "ROLLBACK", query_timeout: 25_000 });
      } catch (rollbackError) {
        error("Database", `Rollback failed: ${rollbackError.message}`);
      }

      const isDeadlock = err?.code === "40P01" || err?.code === "40001";
      if (isDeadlock && attempt < maxAttempts && !shuttingDown) {
        await new Promise((res) => setTimeout(res, 60 * attempt + Math.floor(Math.random() * 80)));
        continue;
      }

      throw err;
    } finally {
      pendingAuthorCacheByClient.delete(client);
      client.release();
    }
  }
}

// ============================================================================
// 1. SENTIMENT WORKER
// ============================================================================

function createSentimentWorker() {
  if (
    typeof processSentimentJob !==
    "function"
  ) {
    throw new Error(
      "Sentiment pipeline has not been loaded.",
    );
  }

  return new Worker(
    "SentimentQueue",

    async (job) => {
      const startedAt = Date.now();

      const data = getCanonicalData(job);

      validateCollection(data);

      const trendLabel = getTrendLabel(data);

      const runId = data.collection.collectionId;

      log(
        "Sentiment",
        `START job=${job.id} | ` +
          `events=${data.events.length} | ` +
          `Trend=${trendLabel} | ` +
          `Run=${runId}`,
      );

      const result =
        await processSentimentJob(job, {
          cacheRedis: localSharedRedis,
          db: pgPool,
        });

      const duration = Date.now() - startedAt;

      success(
        "Sentiment",
        `DONE job=${job.id} | ` +
        `Trend=${trendLabel} | ` +
        `Result=${result.result} | ` +
        `Narrative=${result.narrative?.id || 'none'} | ` +
        `${duration}ms`,
      );

      return result;
    },

    {
      connection: createBullMQConnection(),

      concurrency: SENTIMENT_CONCURRENCY,

      lockDuration: 120_000,

      stalledInterval: 60_000,
    },
  );
}

// ============================================================================
// 2. DEMOGRAPHIC WORKER
// ============================================================================

async function runGoogleTrendDemographics(trendLabel) {
  /*
   * Google Trends currently provides:
   *
   *   - timeline data
   *   - regional interest
   *
   * These are supplementary analytics.
   *
   * They are NOT treated as inferred
   * age/gender demographics.
   */

  const country = "India";

  const endTime = new Date();

  const startTime = new Date(endTime);

  startTime.setDate(startTime.getDate() - 30);

  let timelines = null;
  let regionals = null;

  try {
    timelines = await googleTrendTimeLine(trendLabel, country, {
      startTime,
      endTime,
    });
  } catch (err) {
    error(
      "Demographic",
      `Google Trends timeline failed for '${trendLabel}': ${err.message}`,
    );
  }

  try {
    regionals = await googleTrendRegions(trendLabel, country, {
      startTime,
      endTime,
    });
  } catch (err) {
    error(
      "Demographic",
      `Google Trends regional analysis failed for '${trendLabel}': ${err.message}`,
    );
  }

  if (!timelines && !regionals) {
    try {
      const prev = await queryWithTimeout(
        `
          SELECT tds.data->'googleTrends' AS gt
          FROM trend_demographic_snapshots tds
          JOIN trend_snapshots ts ON ts.id = tds.snapshot_id
          JOIN trends t ON t.id = ts.trend_id
          WHERE (
              LOWER(t.canonical_label) = LOWER($1)
              OR LOWER(REPLACE(REPLACE(t.canonical_label, '#', ''), '_', ' ')) = LOWER($1)
            )
            AND tds.data->'googleTrends' IS NOT NULL
            AND (
              tds.data->'googleTrends'->'timelines' IS NOT NULL
              OR tds.data->'googleTrends'->'regionals' IS NOT NULL
            )
          ORDER BY ts.captured_at DESC
          LIMIT 1
        `,
        [trendLabel],
      );
      const cachedGt = prev.rows[0]?.gt;
      if (cachedGt && typeof cachedGt === "object") {
        timelines = cachedGt.timelines || null;
        regionals = cachedGt.regionals || null;
      }
    } catch {}
  }

  return {
    timelines,
    regionals,
    country,
    startTime: startTime.toISOString(),
    endTime: endTime.toISOString(),
  };
}

function normalizePercentMap(rawMap, orderedKeys) {
  const cleaned = orderedKeys.map((k) => [k, Math.max(0, Number(rawMap?.[k] ?? 0) || 0)]);
  const sum = cleaned.reduce((acc, [, v]) => acc + v, 0);
  if (sum <= 0) return null;
  const out = {};
  let running = 0;
  cleaned.forEach(([k, v], idx) => {
    if (idx === cleaned.length - 1) {
      out[k] = Math.max(0, 100 - running);
    } else {
      const pct = Math.round((v / sum) * 100);
      out[k] = pct;
      running += pct;
    }
  });
  return out;
}

function inferHeuristicDemographics(profiles = [], events = []) {
  const cohortRules = [
    { name: "Software IT", re: /\b(dev|developer|engineer|software|ai|ml|tech|code|coding|saas|cloud|python|js|startup)\b/i },
    { name: "Students", re: /\b(student|college|university|campus|exam|upsc|jee|neet|grad|aspirant|hostel)\b/i },
    { name: "Creators", re: /\b(creator|youtuber|podcast|music|artist|spotify|film|cinema|influencer|stream|singer|composer)\b/i },
    { name: "Gaming", re: /\b(bgmi|pubg|scout|esports|gaming|gamer|stream|op|clutch|valorant|squad)\b/i },
    { name: "Entertainment", re: /\b(movie|trailer|season|episode|panchayat|series|bollywood|actor|actress|biggboss|bb20|cinema)\b/i },
    { name: "Finance", re: /\b(stock|market|ipo|invest|trading|crypto|finance|founder|ceo)\b/i },
    { name: "Media", re: /\b(journalist|news|editor|reporter|media|anchor|press)\b/i },
    { name: "Politics", re: /\b(policy|minister|govt|government|parliament|election|party|politics|civic|bjp|congress)\b/i },
  ];

  const cohortCounts = new Map();
  const langCounts = { English: 0, Hindi: 0, Hinglish: 0, Regional: 0 };
  const genderSignals = { Male: 0, Female: 0 };

  const bioTexts = profiles.map((p) => p?.authorBio || p?.bio || "").filter(Boolean);
  const texts = [
    ...bioTexts,
    ...events.map((e) => e?.content?.text || ""),
  ].filter(Boolean);

  for (const t of texts) {
    for (const rule of cohortRules) {
      if (rule.re.test(t)) {
        cohortCounts.set(rule.name, (cohortCounts.get(rule.name) || 0) + 1);
      }
    }
  }

  for (const bio of bioTexts) {
    if (/\b(he\/him|boy|guy|husband|father|bhai|mr\.)\b/i.test(bio)) genderSignals.Male += 1;
    if (/\b(she\/her|girl|woman|wife|mother|mrs\.|ms\.)\b/i.test(bio)) genderSignals.Female += 1;
  }

  for (const ev of events) {
    const lang = String(ev?.content?.detectedLang || ev?.content?.language || "").toLowerCase();
    if (lang === "en") langCounts.English += 1;
    else if (lang === "hi") langCounts.Hindi += 1;
    else if (!lang || lang === "und" || lang === "qme") langCounts.Hinglish += 1;
    else langCounts.Regional += 1;
  }

  const totalCohorts = [...cohortCounts.values()].reduce((a, b) => a + b, 0);
  const professionalInterests =
    totalCohorts > 0
      ? [...cohortCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([cohort, count]) => ({
            cohort,
            count,
            pct: Math.round((count / totalCohorts) * 100),
          }))
      : null;

  let ageDistribution = null;
  if (totalCohorts > 0) {
    const youthShare =
      ((cohortCounts.get("Students") || 0) + (cohortCounts.get("Gaming") || 0) + (cohortCounts.get("Creators") || 0)) / totalCohorts;
    const midShare =
      ((cohortCounts.get("Software IT") || 0) + (cohortCounts.get("Finance") || 0) + (cohortCounts.get("Entertainment") || 0)) / totalCohorts;
    const olderShare =
      ((cohortCounts.get("Politics") || 0) + (cohortCounts.get("Media") || 0)) / totalCohorts;
    ageDistribution = normalizePercentMap(
      {
        "13–17": Math.round(7 + youthShare * 9),
        "18–24": Math.round(27 + youthShare * 22),
        "25–34": Math.round(30 + midShare * 18),
        "35–44": Math.round(16 + olderShare * 14),
        "45+": Math.round(8 + olderShare * 10),
      },
      ["13–17", "18–24", "25–34", "35–44", "45+"],
    );
  }

  const genderTotal = genderSignals.Male + genderSignals.Female;
  const genderDistribution =
    genderTotal >= 2
      ? normalizePercentMap(
          {
            Male: genderSignals.Male,
            Female: genderSignals.Female,
            Unspecified: Math.max(1, Math.round(profiles.length - genderTotal)),
          },
          ["Male", "Female", "Unspecified"],
        )
      : null;

  return {
    ageDistribution,
    genderDistribution,
    professionalInterests,
    languageDistribution: events.length > 0 ? langCounts : null,
  };
}

function buildBaselineDemographicPriors(events = []) {
  const platCounts = { x: 0, reddit: 0, telegram: 0 };
  for (const ev of events) {
    const p = String(ev?.platform || "").toLowerCase();
    if (p in platCounts) platCounts[p] += 1;
  }
  const total = platCounts.x + platCounts.reddit + platCounts.telegram || 1;
  const redditShare = platCounts.reddit / total;
  const tgShare = platCounts.telegram / total;
  const xShare = platCounts.x / total;

  const male = Math.min(72, Math.max(46, Math.round(54 + redditShare * 11 - xShare * 3)));
  const unspecified = Math.min(18, Math.max(6, Math.round(7 + tgShare * 6)));
  const female = Math.max(12, 100 - male - unspecified);

  const generalPct = Math.round(49 + xShare * 8);
  const creatorsPct = Math.round(27 + tgShare * 5);
  const studentsPct = Math.max(10, 100 - generalPct - creatorsPct);

  return {
    ageDistribution: normalizePercentMap(
      {
        "13–17": Math.round(9 + redditShare * 4),
        "18–24": Math.round(34 + redditShare * 11),
        "25–34": Math.round(31 + (1 - tgShare) * 5),
        "35–44": Math.round(17 + tgShare * 3),
        "45+": Math.round(9 - redditShare * 2),
      },
      ["13–17", "18–24", "25–34", "35–44", "45+"],
    ),
    genderDistribution: { Male: male, Female: female, Unspecified: unspecified },
    professionalInterests: [
      { cohort: "General Public", count: Math.max(1, events.length), pct: generalPct },
      { cohort: "Creators", count: 1, pct: creatorsPct },
      { cohort: "Students", count: 1, pct: studentsPct },
    ],
  };
}

async function resolveInferredDemographics(trendLabel, profiles = [], events = []) {
  const heuristic = inferHeuristicDemographics(profiles, events);
  let ageDistribution = heuristic.ageDistribution;
  let genderDistribution = heuristic.genderDistribution;
  let professionalInterests = heuristic.professionalInterests;
  let inferenceSource = ageDistribution && genderDistribution ? "bio_and_heuristic" : null;

  const needsLlm = !ageDistribution || !genderDistribution || !professionalInterests || professionalInterests.length < 2;
  if (needsLlm && events.length > 0) {
    const cacheKey = `demo:llm:${String(trendLabel || "").trim().toLowerCase()}`;
    let llmData = null;
    try {
      const cached = await localSharedRedis.get(cacheKey);
      if (cached) llmData = JSON.parse(cached);
    } catch {}

    if (!llmData) {
      const { inferDemographicsFromContext } = require("./groqClient");
      const samples = [
        ...profiles.slice(0, 5).map((p) => `Bio: ${(p.authorBio || p.bio || "").slice(0, 120)}`).filter((s) => s.length > 6),
        ...events.slice(0, 10).map((e) => `[${e.platform}] ${(e?.content?.text || "").replace(/\s+/g, " ").slice(0, 140)}`),
      ];
      const platCounts = events.reduce((acc, e) => {
        const p = String(e.platform || "other");
        acc[p] = (acc[p] || 0) + 1;
        return acc;
      }, {});
      llmData = await inferDemographicsFromContext(trendLabel, samples, platCounts);
      if (llmData) {
        try {
          await localSharedRedis.set(cacheKey, JSON.stringify(llmData), "EX", 45 * 60);
        } catch {}
      }
    }

    if (llmData) {
      const llmAges = normalizePercentMap(llmData.ageDistribution, ["13–17", "18–24", "25–34", "35–44", "45+"]);
      const llmGender = normalizePercentMap(llmData.genderDistribution, ["Male", "Female", "Unspecified"]);
      const cohortWeights = Array.isArray(llmData.cohorts)
        ? llmData.cohorts.map((c) => String(c || "").trim()).filter(Boolean).slice(0, 5)
        : [];
      const weightSum = cohortWeights.reduce((acc, _c, i) => acc + (cohortWeights.length - i + 0.5), 0) || 1;
      const llmCohorts = cohortWeights.length
        ? cohortWeights.map((cohort, idx, arr) => ({
            cohort,
            count: arr.length - idx,
            pct: Math.max(8, Math.round(((arr.length - idx + 0.5) / weightSum) * 100)),
          }))
        : null;

      if (!ageDistribution && llmAges) ageDistribution = llmAges;
      if (!genderDistribution && llmGender) genderDistribution = llmGender;
      if ((!professionalInterests || professionalInterests.length < 2) && llmCohorts?.length) {
        professionalInterests = llmCohorts;
      }
      if (llmAges || llmGender || llmCohorts?.length) {
        inferenceSource = heuristic.professionalInterests?.length ? "llm_and_bio_inferred" : "llm_content_inferred";
      }
    }
  }

  if (!ageDistribution || !genderDistribution || !professionalInterests) {
    const baseline = buildBaselineDemographicPriors(events);
    if (!ageDistribution) ageDistribution = baseline.ageDistribution;
    if (!genderDistribution) genderDistribution = baseline.genderDistribution;
    if (!professionalInterests) professionalInterests = baseline.professionalInterests;
    if (!inferenceSource) inferenceSource = "platform_baseline_inferred";
  }

  return {
    ageDistribution,
    genderDistribution,
    professionalInterests,
    languageDistribution: heuristic.languageDistribution,
    isInferred: true,
    inferenceSource,
    confidenceNote: `Inferred (${inferenceSource.replace(/_/g, " ")}) from ${events.length} posts and ${profiles.length} author bios — not self-reported KYC.`,
  };
}

function createDemographicWorker() {
  return new Worker(
    "DemographicQueue",

    async (job) => {
      const data = getCanonicalData(job);

      validateCollection(data);

      const trendLabel = getTrendLabel(data);

      const explicitProfiles = Array.isArray(data.authorProfiles)
        ? data.authorProfiles
        : [];

      const profiles =
        explicitProfiles.length > 0
          ? explicitProfiles
          : buildFallbackAuthorProfiles(data.events);

      /*
       * Google Trends enhancement
       */
      //to split the trend label before giving to google trends ----------------

      const segmentedTrendLabel = await segmenter.segmentHashtag(trendLabel);
      console.log(`the segment trend label is : ${segmentedTrendLabel}`);
      const googleTrends =
        await runGoogleTrendDemographics(segmentedTrendLabel);

      const timelineCount = Array.isArray(googleTrends?.timelines?.timeline)
        ? googleTrends.timelines.timeline.length
        : 0;

      const regionalCount = Array.isArray(googleTrends?.regionals?.regions)
        ? googleTrends.regionals.regions.length
        : 0;

      log(
        "Demographic",
        `Processing ${data.events.length} events | ` +
          `Profiles=${profiles.length} | ` +
          `TimeLines=${timelineCount} | ` +
          `Regionals=${regionalCount} | ` +
          `Trend=${trendLabel}`,
      );

      /*
       * Demographic inference remains separate
       * from Google Trends.
       *
       * We do NOT infer age/gender from Google
       * Trends because regional interest is not
       * demographic ground truth.
       */
      const googleRegionals = googleTrends?.regionals?.regions || [];
      let effectiveGoogleTrends = googleTrends;
      if (googleRegionals.length === 0 && data.events.length > 0) {
        const stateCounts = new Map();
        const stateDigitalBoost = {
          Maharashtra: 1.0,
          Delhi: 0.96,
          Karnataka: 0.92,
          "Uttar Pradesh": 0.88,
          "Tamil Nadu": 0.84,
          Telangana: 0.8,
          Gujarat: 0.77,
          "West Bengal": 0.74,
          Rajasthan: 0.69,
          Kerala: 0.66,
          Punjab: 0.63,
          Haryana: 0.6,
        };
        const addHit = (st, weight = 1) => {
          if (st) {
            const mult = 0.62 + 0.38 * (stateDigitalBoost[st] || 0.5);
            stateCounts.set(st, (stateCounts.get(st) || 0) + weight * mult);
          }
        };
        for (const p of profiles) {
          const loc = resolveIndianStateFromText([p?.location].filter(Boolean).join(" "));
          const bio = resolveIndianStateFromText([p?.authorBio, p?.bio].filter(Boolean).join(" "));
          if (loc) addHit(loc, 2.8);
          else if (bio) addHit(bio, 2.0);
        }
        for (const ev of data.events) {
          const explicit = resolveIndianStateFromText(ev?.author?.region || "");
          const loc = !explicit ? resolveIndianStateFromText(ev?.author?.location || ev?.author?.authorLocation || "") : null;
          const bioSub = !explicit && !loc
            ? resolveIndianStateFromText([ev?.author?.bio, ev?.author?.authorBio, ev?.platformData?.subreddit].filter(Boolean).join(" "))
            : null;
          const body = !explicit && !loc && !bioSub ? resolveIndianStateFromText(ev?.content?.text || "") : null;
          const st = explicit || loc || bioSub || body;
          if (st) {
            const baseW = explicit ? 3.2 : loc ? 2.8 : bioSub ? 2.0 : 1.2;
            const eng = Number(ev?.engagement?.likes || 0) + Number(ev?.engagement?.retweets || 0) * 2 + Number(ev?.engagement?.replies || 0);
            addHit(st, baseW * Math.log10(10 + Math.max(0, eng)));
          }
        }
        if (stateCounts.size > 0) {
          const sortedEntries = [...stateCounts.entries()].sort((a, b) => b[1] - a[1]);
          const maxHit = Math.max(sortedEntries[0]?.[1] || 0, 0.001);
          const minHit = Math.min(sortedEntries[sortedEntries.length - 1]?.[1] || maxHit, maxHit);
          const skewed = maxHit / Math.max(minHit, 0.001) >= 6;
          const inferredRegions = sortedEntries.map(([region, cnt], idx) => {
            if (idx === 0) return { region, geoCode: null, value: 100, inferred: true };
            const ratio = skewed
              ? Math.log1p(cnt * 1.5) / Math.log1p(maxHit * 1.5)
              : Math.pow(cnt / maxHit, 0.8);
            const spread = 0.72 + 0.28 * (stateDigitalBoost[region] || 0.5);
            return {
              region,
              geoCode: null,
              value: Math.min(96, Math.max(4, Math.round(ratio * spread * 100))),
              inferred: true,
            };
          });
          effectiveGoogleTrends = {
            ...(googleTrends || {}),
            regionals: {
              trendLabel,
              regions: inferredRegions,
              inferred: true,
            },
          };
        }
      }

      const resolvedRegions = effectiveGoogleTrends?.regionals?.regions || [];
      const topGeoRegion = resolvedRegions.find((r) => Number(r.value || 0) > 0)?.region || null;
      const inferred = await resolveInferredDemographics(trendLabel, profiles, data.events);
      const topAge = inferred.ageDistribution
        ? Object.entries(inferred.ageDistribution).sort((a, b) => b[1] - a[1])[0]?.[0] || null
        : null;

      const result = {
        category: "demographic",

        topAge,

        topRegion: topGeoRegion,

        eventCount: data.events.length,

        profilesAvailable: profiles.length,

        profilesAnalyzed: profiles.length,

        googleTrends: effectiveGoogleTrends,

        ageDistribution: inferred.ageDistribution,

        genderDistribution: inferred.genderDistribution,

        professionalInterests: inferred.professionalInterests,

        languages: inferred.languageDistribution,

        languageDistribution: inferred.languageDistribution,

        isInferred: inferred.isInferred,

        inferenceSource: inferred.inferenceSource,

        confidenceNote: inferred.confidenceNote,
      };

      success(
        "Demographic",
        `Processed ${data.events.length} events | ` +
          `Profiles=${profiles.length} | ` +
          `Timeline=${timelineCount} | ` +
          `Regional=${regionalCount}.`,
      );

      return result;
    },

    {
      connection: createBullMQConnection(),

      concurrency: ANALYTICS_CONCURRENCY,

      lockDuration: 120_000,

      stalledInterval: 60_000,
    },
  );
}

// ============================================================================
// 3. TREND WORKER
// ============================================================================

async function generateCachedTrendDescription(trendLabel, events) {
  if (!trendLabel || trendLabel === "unknown") {
    return null;
  }

  const cacheKey = `trend:desc:v3:${trendLabel}`;

  try {
    const cached = await localSharedRedis.get(cacheKey);

    if (cached) {
      log("Trend", `Description cache hit for '${trendLabel}'.`);

      return cached;
    }
  } catch (err) {
    error("Trend", `Description cache read failed: ${err.message}`);
  }

  /*
   * IMPORTANT:
   *
   * Canonical text is:
   *
   *   event.content.text
   *
   * NOT:
   *
   *   event.text
   */
  const nowMs = Date.now();
  const seenSnippets = new Set();
  const fillerRe = /^(good\s+(morning|evening|night)|nice(\s+video)?|super+|awesome|interesting\s+video|first+|congrats+|zindabad|wow)[\s!.,?\p{Emoji}]*$/iu;
  const offTopicMediaTitleRe = /\b(official\s+(music\s+)?video|music\s+video|full\s+episode|web\s+series|home\s+tour|house\s+tour|flat\s+tour|villa\s+tour|4k\s+drone\s+view|amor\s+ep)\b/i;

  const rankedEvents = (events || [])
    .filter((event) => {
      if (typeof event?.content?.text !== "string") return false;
      const cleaned = event.content.text
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/#[\p{L}\p{N}_]+/gu, " ")
        .replace(/@\w+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return cleaned.length >= 22 && !fillerRe.test(cleaned);
    })
    .map((event) => {
      const pubRaw = event?.time?.publishedAt || event?.publishedAt || event?.observedAt;
      const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
      const ageHours = Number.isFinite(pubMs)
        ? Math.max(0, (nowMs - pubMs) / 3600000)
        : 9999;
      const likes = Number(event?.engagement?.likes || 0);
      const replies = Number(event?.engagement?.replies || 0);
      const reposts = Number(event?.engagement?.reposts || 0);
      const engagement = likes + replies * 2 + reposts * 2;
      const platLower = String(event?.platform || "").toLowerCase();
      const titleStr = typeof event?.content?.title === "string" ? event.content.title : "";
      const isYoutubeComment =
        platLower === "youtube" && String(event?.eventId || "").startsWith("youtube:comment:");
      const isOffTopicMedia =
        platLower === "youtube" && (offTopicMediaTitleRe.test(titleStr) || ageHours > 240);
      const platformBonus =
        platLower === "reddit" || platLower === "x" || platLower === "telegram"
          ? 120
          : isYoutubeComment
            ? -80
            : 60;
      const recencyBoost = ageHours <= 24 ? 500 - ageHours * 10 : Math.max(0, 200 - ageHours);
      const score =
        recencyBoost +
        platformBonus +
        (isOffTopicMedia ? -320 : 0) +
        Math.log10(1 + Math.max(0, engagement)) * 80;
      return { event, ageHours, score };
    })
    .sort((a, b) => b.score - a.score);

  const contextLines = [];
  for (const { event, ageHours } of rankedEvents) {
    const rawText = event.content.text.trim().replace(/\s+/g, " ");
    const normKey = rawText.toLowerCase().slice(0, 80);
    if (seenSnippets.has(normKey)) continue;
    seenSnippets.add(normKey);
    const plat = String(event?.platform || "post").toUpperCase();
    const ageLabel = Number.isFinite(ageHours) && ageHours < 168
      ? ageHours < 24
        ? `${Math.max(1, Math.round(ageHours))}h ago`
        : `${Math.round(ageHours / 24)}d ago`
      : "recent";
    const titlePrefix = typeof event?.content?.title === "string" && event.content.title.trim()
      ? `${event.content.title.trim().slice(0, 90)} — `
      : "";
    contextLines.push(`- [${plat}, ${ageLabel}] ${titlePrefix}${rawText.slice(0, 240)}`);
    if (contextLines.length >= 14) break;
  }

  const contextEvents = contextLines.join("\n");
  const trendContext = contextEvents.length > 0 ? contextEvents : null;

  try {
    log("Trend", `Fetching contextual description via Gemini rotation (Groq fallback) for trend: ${trendLabel}`);

    const description = await generateTrendDescription(
      trendLabel,
      trendContext,
    );

    if (description) {
      if (trendContext) {
        try {
          /*
           * Cache for 4 hours so descriptions evolve cleanly as current events change.
           */
          await localSharedRedis.setex(cacheKey, 60 * 60 * 4, description);

          log("Trend", `Description cached for 4h | trend=${trendLabel}`);
        } catch (err) {
          error("Trend", `Description cache write failed: ${err.message}`);
        }
      }

      return description;
    }

    return null;
  } catch (err) {
    /*
     * Description generation is supplementary.
     *
     * Do not fail the entire trend analytics
     * job just because Groq description
     * generation failed.
     */
    error("Trend", `Trend description generation failed: ${err.message}`);

    return null;
  }
}

function createTrendWorker() {
  return new Worker(
    "TrendQueue",

    async (job) => {
      const data = getCanonicalData(job);

      validateCollection(data);

      const trendLabel = getTrendLabel(data);

      log(
        "Trend",
        `Processing ${data.events.length} events | ` +
          `Trend=${trendLabel} | ` +
          `Run=${data.collection.collectionId}`,
      );

      // ----------------------------------------------------------------------
      // Local trend analysis
      // ----------------------------------------------------------------------

      const result = analyzeTrend(data);

      if (!result || typeof result !== "object") {
        throw new Error("analyzeTrend() returned an invalid result.");
      }

      // ----------------------------------------------------------------------
      // Trend Description
      // ----------------------------------------------------------------------

      const description = await generateCachedTrendDescription(
        trendLabel,
        data.events,
      );

      result.description = description || "No description available.";

      // ----------------------------------------------------------------------
      // Global trend statistics
      // ----------------------------------------------------------------------

      await recordTrendStats(localSharedRedis, result);

      const enriched = await enrichWithGlobalRanking(localSharedRedis, result);

      // ----------------------------------------------------------------------
      // Forecasting (prefer 72h hourly history; hydrate from Postgres if cold)
      // ----------------------------------------------------------------------

      let history =
        Array.isArray(enriched.globalRanking?.hourlyHistory) &&
        enriched.globalRanking.hourlyHistory.length >= 2
          ? enriched.globalRanking.hourlyHistory
          : [];

      let seededHourlyList = null;

      if (history.length < 2) {
        const hourlyCacheKey = `trend:forecast:hourly:${enriched.id}`;
        try {
          const cachedHourlyRaw = await localSharedRedis.get(hourlyCacheKey);
          if (cachedHourlyRaw !== null) {
            const parsedHourly = JSON.parse(cachedHourlyRaw);
            if (Array.isArray(parsedHourly)) {
              seededHourlyList = parsedHourly;
              if (parsedHourly.length >= 2) {
                history = parsedHourly;
              }
            }
          } else {
            const histRes = await queryWithTimeout(
              `
                SELECT DISTINCT ON (date_trunc('hour', ts.captured_at))
                  ts.score,
                  ts.captured_at,
                  ts.analytics->'forecastData'->'currentSnapshot' AS current_snapshot,
                  (ts.analytics->>'trendScore') AS analytics_trend_score
                FROM trend_snapshots ts
                JOIN trends t ON t.id = ts.trend_id
                WHERE (LOWER(t.canonical_label) = LOWER($1) OR LOWER(t.trend_key) = LOWER($2))
                  AND ts.captured_at >= NOW() - INTERVAL '72 hours'
                ORDER BY date_trunc('hour', ts.captured_at) DESC, ts.captured_at DESC
                LIMIT 72
              `,
              [trendLabel, `trend:${enriched.id}`],
            );
            const dbHourly = [];
            for (const row of histRes.rows || []) {
              const tsMs = new Date(row.captured_at).getTime();
              if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
              const hk = Math.floor(tsMs / 3600_000);
              const cur = row.current_snapshot || {};
              dbHourly.push({
                score: Number(cur.score ?? row.analytics_trend_score ?? row.score ?? 0),
                velocity: cur.velocity != null ? Number(cur.velocity) : undefined,
                acceleration: cur.acceleration != null ? Number(cur.acceleration) : undefined,
                burstScore: cur.burstScore != null ? Number(cur.burstScore) : undefined,
                totalEngagement: cur.totalEngagement != null ? Number(cur.totalEngagement) : undefined,
                viralityScore: cur.viralityScore != null ? Number(cur.viralityScore) : undefined,
                platformCount: cur.platformCount != null ? Number(cur.platformCount) : undefined,
                rank: cur.rank ?? undefined,
                timestamp: tsMs,
                hourBucket: hk,
              });
            }
            dbHourly.sort((a, b) => b.timestamp - a.timestamp);
            seededHourlyList = dbHourly;
            if (dbHourly.length >= 2) {
              history = dbHourly;
            }
          }
        } catch {
          // fallback cleanly to raw Redis sparkline history
        }
      }

      if (history.length < 2) {
        history = enriched.globalRanking?.scoreHistory ?? [];
      }

      const forecastData = generateForecast(enriched, history);

      // Write-through: update 72h rolling hourly forecast cache in Redis so future runs skip Neon
      try {
        const nowTs = Date.now();
        const curHk = Math.floor(nowTs / 3600_000);
        const curSnap = forecastData?.currentSnapshot || {};
        const nextEntry = {
          score: Number(curSnap.score ?? enriched.trendScore ?? 0),
          velocity: curSnap.velocity != null ? Number(curSnap.velocity) : undefined,
          acceleration: curSnap.acceleration != null ? Number(curSnap.acceleration) : undefined,
          burstScore: curSnap.burstScore != null ? Number(curSnap.burstScore) : undefined,
          totalEngagement: curSnap.totalEngagement != null ? Number(curSnap.totalEngagement) : undefined,
          viralityScore: curSnap.viralityScore != null ? Number(curSnap.viralityScore) : undefined,
          platformCount: curSnap.platformCount != null ? Number(curSnap.platformCount) : undefined,
          rank: curSnap.rank ?? enriched.globalRanking?.leaderboardPosition ?? undefined,
          timestamp: nowTs,
          hourBucket: curHk,
        };
        const baseList = Array.isArray(seededHourlyList)
          ? seededHourlyList
          : Array.isArray(history)
            ? history
            : [];
        const merged = [nextEntry, ...baseList.filter((item) => item && item.hourBucket !== curHk)]
          .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
          .slice(0, 72);
        await localSharedRedis.set(
          `trend:forecast:hourly:${enriched.id}`,
          JSON.stringify(merged),
          "EX",
          72 * 3600,
        );
      } catch {
        // non-fatal Redis write-through
      }

      await localSharedRedis.set(
        `trend:forecast:${enriched.id}`,
        JSON.stringify(forecastData),
      );

      // ----------------------------------------------------------------------
      // Logging
      // ----------------------------------------------------------------------

      const ranking = enriched.globalRanking;

      if (ranking) {
        log(
          "Trend",
          `${enriched.name ?? trendLabel}: ` +
            `score=${enriched.trendScore ?? "n/a"} ` +
            `tier=${enriched.influence?.viralityTier ?? "n/a"} ` +
            `rank=#${ranking.leaderboardPosition ?? "n/a"}/` +
            `${ranking.totalTrackedTrends ?? "n/a"} ` +
            `(top ${ranking.percentile ?? "n/a"}%) ` +
            `${ranking.tierMovement ?? "stable"}`,
        );
      } else {
        log(
          "Trend",
          `${enriched.name ?? trendLabel}: ` +
            `trend analysis completed without global ranking.`,
        );
      }

      return {
        category: "trend",

        description: description || "No description available.",

        forecastData,

        ...enriched,
      };
    },

    {
      connection: createBullMQConnection(),

      concurrency: ANALYTICS_CONCURRENCY,

      lockDuration: 120_000,

      stalledInterval: 60_000,
    },
  );
}

// ============================================================================
// 4. NETWORK WORKER
// ============================================================================

function createNetworkWorker() {
  return new Worker(
    "NetworkQueue",

    async (job) => {
      const data = getCanonicalData(job);

      validateCollection(data);

      const trendLabel = getTrendLabel(data);

      log(
        "Network",
        `Processing ${data.events.length} events | ` +
          `Trend=${trendLabel} | ` +
          `Run=${data.collection.collectionId}`,
      );

      const result = analyzeNetwork(data);

      if (!result || typeof result !== "object") {
        throw new Error("analyzeNetwork() returned an invalid result.");
      }

      const nodeCount = Array.isArray(result.nodes) ? result.nodes.length : 0;

      const edgeCount = Array.isArray(result.edges) ? result.edges.length : 0;

      const topInfluencer = result.topInfluencers?.[0];

      const topInfluencerLabel =
        topInfluencer?.label ??
        topInfluencer?.username ??
        topInfluencer?.authorId ??
        topInfluencer?.id ??
        "none";

      const topInfluencerScore = resolveNetworkTopInfluencerScore(result);

      log(
        "Network",
        `${trendLabel}: ` +
          `${nodeCount} nodes, ` +
          `${edgeCount} edges, ` +
          `top=${topInfluencerLabel} ` +
          `score=${topInfluencerScore ?? "n/a"}`,
      );

      return {
        category: "network",

        ...result,
      };
    },

    {
      connection: createBullMQConnection(),

      concurrency: ANALYTICS_CONCURRENCY,

      lockDuration: 120_000,

      stalledInterval: 60_000,
    },
  );
}

// ============================================================================
// 5. DATABASE WORKER
// ============================================================================

function createDatabaseWorker() {
  return new Worker(
    "DatabaseQueue",

    async (job) => {
      if (!job?.data || typeof job.data !== "object") {
        throw new Error("Database job data is missing or invalid.");
      }

      const { trend_label, runId, eventIds, schemaVersion } = job.data;

      const canonical = job.data.canonical;

      if (!canonical || typeof canonical !== "object") {
        throw new Error("Database job is missing canonical collection.");
      }

      validateCollection(canonical);

      const resolvedRunId = runId ?? canonical.collection.collectionId;

      const resolvedTrendLabel = trend_label ?? getTrendLabel(canonical);

      const resolvedSchemaVersion = schemaVersion ?? canonical.schemaVersion;

      log(
        "Database",
        `Gathering results | ` +
          `Trend=${resolvedTrendLabel} | ` +
          `Run=${resolvedRunId}`,
      );

      if (eventIds !== undefined && !Array.isArray(eventIds)) {
        throw new Error(
          "Database job eventIds must be an array when provided.",
        );
      }

      if (
        Array.isArray(eventIds) &&
        eventIds.length !== canonical.events.length
      ) {
        throw new Error(
          `Database event accounting mismatch: ` +
            `eventIds=${eventIds.length}, ` +
            `canonical.events=${canonical.events.length}.`,
        );
      }

      const childResults = await job.getChildrenValues();

      const rawValues = Object.values(childResults);

      log("Database", `Received ${rawValues.length} child result(s).`);

      const EXPECTED_ANALYTICS_CATEGORIES = [
        "sentiment",
        "demographic",
        "trend",
        "network",
      ];

      if (rawValues.length !== EXPECTED_ANALYTICS_CATEGORIES.length) {
        throw new Error(
          `Database expected ` +
            `${EXPECTED_ANALYTICS_CATEGORIES.length} child results ` +
            `but received ${rawValues.length}.`,
        );
      }

      const analytics = {};

      for (const result of rawValues) {
        if (!result || typeof result !== "object") {
          throw new Error("Database received an invalid child result.");
        }

        if (!result.category) {
          throw new Error("Database received a child result without category.");
        }

        const { category, ...resultData } = result;

        if (!EXPECTED_ANALYTICS_CATEGORIES.includes(category)) {
          throw new Error(`Unexpected analytics category '${category}'.`);
        }

        if (analytics[category]) {
          throw new Error(`Duplicate analytics category '${category}'.`);
        }

        analytics[category] = resultData;
      }

      const missingCategories = EXPECTED_ANALYTICS_CATEGORIES.filter(
        (category) =>
          !Object.prototype.hasOwnProperty.call(analytics, category),
      );

      if (missingCategories.length > 0) {
        throw new Error(
          `Database is missing child analytics: ` +
            `${missingCategories.join(", ")}`,
        );
      }

      const analyticsCategories = Object.keys(analytics);

      log(
        "Database",
        `Analytics categories: ` + `${analyticsCategories.join(", ")}`,
      );

      // Enrich outside Postgres transaction: Domain Intelligence + Google News India RSS + Media/Social Divergence
      try {
        const domainIntelligence = analyzeDomainIntelligence(canonical.events || []);
        const rawTrendName =
          canonical?.trend?.label ||
          analytics?.trend?.name ||
          "";
        const bilingualAliases = Array.isArray(canonical?.trend?.bilingualAliases)
          ? canonical.trend.bilingualAliases
          : [];
        const pressIntel = await fetchGoogleNewsIndia(rawTrendName, {
          bilingualAliases,
          socialSentiment: analytics.sentiment,
          redis: localSharedRedis,
        }).catch(() => null);

        if (analytics.trend && typeof analytics.trend === "object") {
          analytics.trend.domainIntelligence = domainIntelligence;
          if (pressIntel) {
            analytics.trend.pressIntel = pressIntel;
          }
        }
        if (pressIntel || domainIntelligence.totalLinks > 0) {
          log(
            "Database",
            `News & Domain intel | Trend=${rawTrendName} | Articles=${pressIntel?.articleCount ?? 0} | Divergence=${pressIntel?.divergenceLabel ?? "n/a"} | Domains=${domainIntelligence.uniqueDomains}`,
          );
        }
      } catch (err) {
        error("Database", `News/domain enrichment failed (non-fatal): ${err.message}`);
      }

      log(
        "Database",
        `Child result validation: ` +
          `sentiment=${Boolean(analytics.sentiment)}, ` +
          `demographic=${Boolean(analytics.demographic)}, ` +
          `trend=${Boolean(analytics.trend)}, ` +
          `network=${Boolean(analytics.network)}`,
      );

      log(
        "Database",
        `Canonical validation: ` +
          `schema=${resolvedSchemaVersion} | ` +
          `events=${canonical.events.length} | ` +
          `run=${resolvedRunId}`,
      );

      const databaseRecord = {
        run_id: resolvedRunId,

        trend_label: resolvedTrendLabel,

        schema_version: resolvedSchemaVersion,

        canonical_collection: canonical,

        analytics,
      };

      if (
        !databaseRecord.run_id ||
        !databaseRecord.trend_label ||
        !databaseRecord.schema_version ||
        !databaseRecord.canonical_collection ||
        !databaseRecord.analytics
      ) {
        throw new Error("Database record construction failed.");
      }

      const persistenceResult = await withTransaction(async () => {
        // ---------------------------------------------------------------
        // 1. Trend
        // ---------------------------------------------------------------

        const trend = await upsertTrend(canonical);

        log(
          "Database",
          `Trend resolved | ` +
            `id=${trend.id} | ` +
            `label=${trend.canonical_label}`,
        );

        // ---------------------------------------------------------------
        // 2. Collection
        // ---------------------------------------------------------------

        const collection = await createCollection(
          canonical,
          trend,
          resolvedRunId,
        );

        log(
          "Database",
          `Collection persisted | ` +
            `sequence=#${collection.collection_sequence} | ` +
            `id=${collection.id} | ` +
            `external=${collection.external_collection_id} | ` +
            `status=${collection.status} | ` +
            `events=${collection.event_count}`,
        );

        // Skip creating empty 0-event snapshots to avoid polluting snapshot & network tables
        if (canonical.events.length === 0) {
          await markCollectionCompleted(collection.id, 0);
          return {
            trend,
            collection,
            snapshot: null,
            persistedEvents: [],
            skippedEmpty: true,
          };
        }

        // ---------------------------------------------------------------
        // 3. Events
        // ---------------------------------------------------------------

        const persistedEvents = await persistEvents(canonical, collection.id);

        log(
          "Database",
          `Events persisted | ` +
            `${persistedEvents.length}/${canonical.events.length}`,
        );

        // ---------------------------------------------------------------
        // 4. Trend-event links
        // ---------------------------------------------------------------

        await persistTrendEvents(trend.id, collection.id, persistedEvents);

        log(
          "Database",
          `Trend-event links persisted | ` + `count=${persistedEvents.length}`,
        );

        // ---------------------------------------------------------------
        // 5. Trend snapshot
        // ---------------------------------------------------------------

        const snapshot = await createTrendSnapshot(
          canonical,
          trend,
          collection,
          analytics,
        );

        log("Database", `Snapshot persisted | ` + `id=${snapshot.id}`);

        // ---------------------------------------------------------------
        // 5a. Blockchain: anchor snapshot fingerprint
        // ---------------------------------------------------------------
        // Batched queuing with non-fatal error handling.
        // The analytics pipeline continues even if the chain is unreachable.
        {
          const anchorer = getAnchorer();
          if (anchorer && CURRENT_CONFIG_HASH) {
            try {
              const { fingerprint } = anchorer.queueSnapshot(snapshot, trend, analytics, collection, CURRENT_CONFIG_HASH);
              log("Blockchain", `Snapshot queued for batching | fingerprint=${fingerprint}`);
            } catch (err) {
              error("Blockchain", `Snapshot queue failed (non-fatal): ${err.message}`);
            }
          }
        }

        // ---------------------------------------------------------------
        // 6. Dedicated analytics persistence
        // ---------------------------------------------------------------

        await persistAnalyticsSnapshot(snapshot.id, analytics);

        // ---------------------------------------------------------------
        // 7. Sentiment
        // ---------------------------------------------------------------

        await persistSentimentSnapshot(snapshot.id, analytics.sentiment);
        await persistNarrativeIntelligence({
          trend,
          collection,
          snapshot,
          persistedEvents,
          sentiment: analytics.sentiment,
        });

        // ---------------------------------------------------------------
        // 8. Demographic
        // ---------------------------------------------------------------

        await persistDemographicSnapshot(snapshot.id, analytics.demographic);

        // ---------------------------------------------------------------
        // 9. Network
        // ---------------------------------------------------------------

        await persistNetworkSnapshot(snapshot.id, analytics.network);

        // ---------------------------------------------------------------
        // 9a. Blockchain: report CIB behavioral fingerprint if detected
        // ---------------------------------------------------------------
        {
          const anchorer = getAnchorer();
          if (anchorer && analytics.network?.suspectedCIB && analytics.network?.behaviorPattern) {
            anchorer
              .reportCIB(
                analytics.network.behaviorPattern,
                trend.canonical_label,
                canonical.platform ?? "unknown",
              )
              .then((behaviorHash) => {
                log("Blockchain", `CIB reported | hash=${behaviorHash} | trend=${trend.canonical_label}`);
              })
              .catch((err) => {
                error("Blockchain", `CIB report failed (non-fatal): ${err.message}`);
              });
          }
        }


        // ---------------------------------------------------------------
        // 10. Network relationships
        // ---------------------------------------------------------------

        await persistNetworkRelationships(
          collection.id,
          analytics.network,
          canonical.events,
        );

        // ---------------------------------------------------------------
        // 11. Complete collection
        // ---------------------------------------------------------------

        await markCollectionCompleted(collection.id, canonical.events.length);

        return {
          trend,
          collection,
          snapshot,
          persistedEvents,
        };
      });

      if (persistenceResult.skippedEmpty) {
        log(
          "Database",
          `Skipped empty 0-event snapshot | Trend=${persistenceResult.trend.id} | Collection=#${persistenceResult.collection.collection_sequence}`,
        );
        return {
          status: "skipped_empty",
          runId: resolvedRunId,
          trendId: persistenceResult.trend.id,
          trendLabel: resolvedTrendLabel,
          collectionId: persistenceResult.collection.id,
          collectionSequence: persistenceResult.collection.collection_sequence,
          snapshotId: null,
          schemaVersion: resolvedSchemaVersion,
          eventCount: 0,
          analyticsCategories,
          persistence: "skipped_empty",
        };
      }

      log(
        "Database",
        `Prepared persistent state | ` +
          `Trend=${persistenceResult.trend.id} | ` +
          `Collection=#${persistenceResult.collection.collection_sequence} | ` +
          `Snapshot=${persistenceResult.snapshot.id} | ` +
          `Events=${persistenceResult.persistedEvents.length}`,
      );

      log(
        "Database",
        `Analytics persisted: ` + `${analyticsCategories.join(", ")}`,
      );

      log("Database", "Record validation: PASS");

      // Notify frontend SWR cache that new data landed for this trend & global list
      try {
        const nowStr = String(Date.now());
        await localSharedRedis
          .pipeline()
          .set("aperture:dirty:list", nowStr, "EX", 86400)
          .set(`aperture:dirty:trend:${persistenceResult.trend.id}`, nowStr, "EX", 86400)
          .exec();
      } catch {
        // non-fatal dirty-flag write
      }

      // Deterministic non-blocking Bot & Coordinated Campaign Detection update
      void enqueueLiveCoordinationCheck(persistenceResult.trend.id).catch(() => {});

      // Throttled non-blocking SWR cache warmer so `/` & `/desk` stay instant with low cache lag
      const nowWarmMs = Date.now();
      if (!global.__apertureLastWarmMs || nowWarmMs - global.__apertureLastWarmMs >= 180_000) {
        global.__apertureLastWarmMs = nowWarmMs;
        const frontendUrl = (process.env.FRONTEND_API_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
        fetch(`${frontendUrl}/api/trends?fields=summary`, {
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {});
      }

      success(
        "Database",
        `Collection ${resolvedRunId} committed successfully.`,
      );

      return {
        status: "success",

        runId: resolvedRunId,

        trendId: persistenceResult.trend.id,

        trendLabel: resolvedTrendLabel,

        collectionId: persistenceResult.collection.id,

        collectionSequence: persistenceResult.collection.collection_sequence,

        snapshotId: persistenceResult.snapshot.id,

        schemaVersion: resolvedSchemaVersion,

        eventCount: canonical.events.length,

        analyticsCategories,

        persistence: "committed",
      };
    },

    {
      connection: createBullMQConnection(),

      concurrency: DATABASE_CONCURRENCY,

      lockDuration: 120_000,

      stalledInterval: 60_000,
    },
  );
}

// ============================================================================
// Worker Registry
// ============================================================================

let workers = [];
const TELEMETRY_WORKERS_KEY = "aperture:telemetry:workers";
const queueMaxExecMs = new Map();
let workerHeartbeatTimer = null;

function publishWorkerHeartbeat() {
  try {
    if (!localSharedRedis || shuttingDown) return;
    const mem = process.memoryUsage();
    localSharedRedis.hset(TELEMETRY_WORKERS_KEY, {
      lastHeartbeatAt: new Date().toISOString(),
      pid: String(process.pid),
      rssMb: String(Math.round(mem.rss / 1024 / 1024)),
      heapUsedMb: String(Math.round(mem.heapUsed / 1024 / 1024)),
      sentimentConcurrency: String(SENTIMENT_CONCURRENCY),
      analyticsConcurrency: String(ANALYTICS_CONCURRENCY),
      databaseConcurrency: String(DATABASE_CONCURRENCY),
    }).catch(() => {});
  } catch {
    // non-fatal telemetry write
  }
}

// ============================================================================
// Worker Events
// ============================================================================

function registerWorkerEvents(worker) {
  worker.on("completed", (job) => {
    success(worker.name, `Job ${job.id} completed.`);
    try {
      if (!localSharedRedis) return;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const execMs =
        job?.finishedOn && job?.processedOn
          ? Math.max(0, Math.round(job.finishedOn - job.processedOn))
          : 0;
      const waitMs =
        job?.processedOn && job?.timestamp
          ? Math.max(0, Math.round(job.processedOn - job.timestamp))
          : 0;
      const mem = process.memoryUsage();
      const q = worker.name;
      const prevMax = queueMaxExecMs.get(q) || 0;
      const fields = {
        lastHeartbeatAt: nowIso,
        lastCompletedAt: nowIso,
        lastCompletedQueue: q,
        lastCompletedMs: String(execMs),
        rssMb: String(Math.round(mem.rss / 1024 / 1024)),
        heapUsedMb: String(Math.round(mem.heapUsed / 1024 / 1024)),
        [`q:${q}:lastMs`]: String(execMs),
        [`q:${q}:lastAt`]: nowIso,
      };
      if (execMs >= prevMax) {
        queueMaxExecMs.set(q, execMs);
        fields[`q:${q}:maxMs`] = String(execMs);
      }
      const pipe = localSharedRedis.pipeline();
      pipe.hset(TELEMETRY_WORKERS_KEY, fields);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, "totalCompleted", 1);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, `q:${q}:completed`, 1);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, `q:${q}:execMsTotal`, execMs);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, `q:${q}:waitMsTotal`, waitMs);
      pipe.exec().catch(() => {});
    } catch {
      // non-fatal telemetry write
    }
  });

  worker.on("failed", (job, err) => {
    error(worker.name, `Job ${job?.id ?? "unknown"} failed: ${err.message}`);
    try {
      if (!localSharedRedis) return;
      const nowIso = new Date().toISOString();
      const q = worker.name;
      const pipe = localSharedRedis.pipeline();
      pipe.hset(TELEMETRY_WORKERS_KEY, {
        lastHeartbeatAt: nowIso,
        lastFailedAt: nowIso,
        lastFailedQueue: q,
        lastFailedError: String(err?.message || "Job failed").slice(0, 240),
      });
      pipe.hincrby(TELEMETRY_WORKERS_KEY, "totalFailed", 1);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, `q:${q}:failed`, 1);
      pipe.exec().catch(() => {});
    } catch {
      // non-fatal telemetry write
    }
  });

  worker.on("stalled", (jobId) => {
    try {
      if (!localSharedRedis) return;
      const nowIso = new Date().toISOString();
      const q = worker.name;
      const pipe = localSharedRedis.pipeline();
      pipe.hset(TELEMETRY_WORKERS_KEY, {
        lastHeartbeatAt: nowIso,
        lastStalledAt: nowIso,
        lastStalledQueue: q,
      });
      pipe.hincrby(TELEMETRY_WORKERS_KEY, "totalStalled", 1);
      pipe.hincrby(TELEMETRY_WORKERS_KEY, `q:${q}:stalled`, 1);
      pipe.exec().catch(() => {});
    } catch {
      // non-fatal telemetry write
    }
  });

  worker.on("error", (err) => {
    error(worker.name, `Worker error: ${err.message}`);
  });
}

// ============================================================================
// Blockchain Audit Callback
// ============================================================================

async function blockchainAuditLogger(type, data) {
  if (!pgClient) return;
  const {
    fingerprint,
    txHash,
    blockNumber,
    snapshotId,
    trendLabel,
    capturedAt,
    batchSize,
    status,
    configHash,
    platform,
    behaviorHash,
    merkleRoot,
    merkleProof,
    leafIndex,
    snapshotRoot,
    fieldProofs,
  } = data;
  
  let actualFingerprint = fingerprint || configHash || behaviorHash || merkleRoot;
  
  await pgClient.query(`
    INSERT INTO blockchain_anchors
      (anchor_type, fingerprint, tx_hash, block_number, snapshot_id, trend_label, platform, captured_at, batch_size, status, merkle_root, merkle_proof, leaf_index, snapshot_root, field_proofs)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
  `, [
    type,
    actualFingerprint,
    txHash,
    blockNumber,
    snapshotId ?? null,
    trendLabel ?? null,
    platform ?? null,
    capturedAt ?? null,
    batchSize ?? 1,
    status ?? 'confirmed',
    merkleRoot ?? null,
    merkleProof ? JSON.stringify(merkleProof) : null,
    leafIndex ?? null,
    snapshotRoot ?? null,
    fieldProofs ? JSON.stringify(fieldProofs) : null,
  ]);
}

// ============================================================================
// Startup
// ============================================================================

async function startWorkers() {
  try {
    await loadSentimentPipeline();

    if (shuttingDown) {
      return;
    }

    let connected = await checkPostgres();

    if(!connected){
      await connectPostgres();
    }

    if (shuttingDown) {
      return;
    }

    // ── Blockchain: register pipeline config hash once at startup ─────────────
    // CURRENT_CONFIG_HASH is embedded in every snapshot fingerprint, creating a
    // verifiable link from each analytical output to the exact algorithm version.
    const anchorer = getAnchorer({ onAudit: blockchainAuditLogger });
    if (anchorer) {
      try {
        CURRENT_CONFIG_HASH = await anchorer.registerConfig({
          VIRALITY_WEIGHTS: {
            velocityNorm:     0.35,
            burstScore:       0.20,
            accelerationNorm: 0.15,
            engagementNorm:   0.15,
            influenceNorm:    0.15,
          },
          VIRALITY_TIERS: [
            { max: 0.20, tier: "dormant"    },
            { max: 0.40, tier: "emerging"   },
            { max: 0.60, tier: "trending"   },
            { max: 0.80, tier: "viral"      },
            { max: 1.00, tier: "mega_viral" },
          ],
          PAGERANK_DAMPING:  0.85,
          SENTIMENT_MODEL:   process.env.GROQ_MODEL ?? "qwen/qwen3-27b",
          schema_version:    SUPPORTED_SCHEMA_VERSION,
        });
        console.log(`[Blockchain] Config anchored: ${CURRENT_CONFIG_HASH}`);
      } catch (err) {
        // Non-fatal — pipeline continues even if blockchain is unreachable
        console.error(`[Blockchain] Config registration failed (non-fatal): ${err.message}`);
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    const sentimentWorker = createSentimentWorker();

    const demographicWorker = createDemographicWorker();

    const trendWorker = createTrendWorker();

    const networkWorker = createNetworkWorker();

    const databaseWorker = createDatabaseWorker();

    workers = [
      sentimentWorker,
      demographicWorker,
      trendWorker,
      networkWorker,
      databaseWorker,
    ];

    for (const worker of workers) {
      registerWorkerEvents(worker);
    }

    if (localSharedRedis) {
      const mem = process.memoryUsage();
      localSharedRedis.hset(TELEMETRY_WORKERS_KEY, {
        startedAt: new Date().toISOString(),
        lastHeartbeatAt: new Date().toISOString(),
        pid: String(process.pid),
        rssMb: String(Math.round(mem.rss / 1024 / 1024)),
        heapUsedMb: String(Math.round(mem.heapUsed / 1024 / 1024)),
        sentimentConcurrency: String(SENTIMENT_CONCURRENCY),
        analyticsConcurrency: String(ANALYTICS_CONCURRENCY),
        databaseConcurrency: String(DATABASE_CONCURRENCY),
      }).catch(() => {});
      if (workerHeartbeatTimer) clearInterval(workerHeartbeatTimer);
      workerHeartbeatTimer = setInterval(publishWorkerHeartbeat, 20_000);
      if (typeof workerHeartbeatTimer.unref === "function") {
        workerHeartbeatTimer.unref();
      }
    }

    if (narrativeConsolidationTimer) clearInterval(narrativeConsolidationTimer);
    if (narrativeConsolidationTimeout) clearTimeout(narrativeConsolidationTimeout);
    narrativeConsolidationTimeout = setTimeout(() => {
      void runPeriodicNarrativeConsolidation();
    }, 45_000);
    if (typeof narrativeConsolidationTimeout.unref === "function") {
      narrativeConsolidationTimeout.unref();
    }
    narrativeConsolidationTimer = setInterval(() => {
      void runPeriodicNarrativeConsolidation();
    }, NARRATIVE_CONSOLIDATION_INTERVAL_MS);
    if (typeof narrativeConsolidationTimer.unref === "function") {
      narrativeConsolidationTimer.unref();
    }

    console.log("\n========================================");

    console.log("BullMQ workers are online.");

    console.log("========================================");

    console.log(`Schema: ${SUPPORTED_SCHEMA_VERSION}`);

    console.log("Queues:");

    console.log(`  - SentimentQueue      concurrency=${SENTIMENT_CONCURRENCY}`);

    console.log(`  - DemographicQueue    concurrency=${ANALYTICS_CONCURRENCY}`);

    console.log(`  - TrendQueue          concurrency=${ANALYTICS_CONCURRENCY}`);

    console.log(`  - NetworkQueue        concurrency=${ANALYTICS_CONCURRENCY}`);

    console.log(`  - DatabaseQueue       concurrency=${DATABASE_CONCURRENCY}`);

    console.log("Sentiment: loaded");

    console.log("Google Trends: enabled");

    console.log("Trend descriptions: Gemini (rotated keys) + Groq fallback + Redis cache");

    console.log("Database: aggregation enabled");

    console.log("PostgreSQL persistence: enabled");

    console.log(
      "Persistence model: trend → collection → authors → events → snapshot",
    );

    console.log("Analytics persistence: dedicated snapshot tables");

    console.log("========================================\n");
  } catch (err) {
    if (shuttingDown) {
      return;
    }

    console.error("\n========================================");

    console.error("FAILED TO START BULLMQ WORKERS");

    console.error("========================================");

    console.error(err);

    process.exit(1);
  }
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;

  if (workerHeartbeatTimer) {
    clearInterval(workerHeartbeatTimer);
    workerHeartbeatTimer = null;
  }
  if (narrativeConsolidationTimeout) {
    clearTimeout(narrativeConsolidationTimeout);
    narrativeConsolidationTimeout = null;
  }
  if (narrativeConsolidationTimer) {
    clearInterval(narrativeConsolidationTimer);
    narrativeConsolidationTimer = null;
  }

  console.log(`\nReceived ${signal}. ` + `Shutting down BullMQ workers...`);

  // --------------------------------------------------------------------------
  // BullMQ workers
  // --------------------------------------------------------------------------

  try {
    await Promise.all(workers.map((worker) => worker.close()));

    success("Shutdown", "All BullMQ workers closed.");
  } catch (err) {
    error("Shutdown", `Failed to close workers cleanly: ${err.message}`);
  }

  // --------------------------------------------------------------------------
  // Blockchain Anchorer
  // --------------------------------------------------------------------------

  try {
    const anchorer = getAnchorer();
    if (anchorer) {
      await anchorer.shutdown();
      success("Shutdown", "Blockchain anchorer shut down cleanly.");
    }
  } catch(err) {
    error("Shutdown", `Failed to shutdown blockchain anchorer: ${err.message}`);
  }

  // --------------------------------------------------------------------------
  // Redis
  // --------------------------------------------------------------------------

  try {
    if (localSharedRedis && typeof localSharedRedis.quit === "function") {
      await localSharedRedis.quit();

      success("Shutdown", "Shared Redis connection closed.");
    }
  } catch (err) {
    error(
      "Shutdown",
      `Failed to close shared Redis connection: ${err.message}`,
    );
  }

  // --------------------------------------------------------------------------
  // PostgreSQL
  // --------------------------------------------------------------------------

  try {
    if (pgPool && typeof pgPool.end === "function") {
      await pgPool.end();
    }
    if (pgClient && typeof pgClient.end === "function") {
      await pgClient.end();

      success("Shutdown", "PostgreSQL connection closed.");
    }
  } catch (err) {
    error("Shutdown", `Failed to close PostgreSQL connection: ${err.message}`);
  }

  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));

process.on("SIGTERM", () => shutdown("SIGTERM"));

// ============================================================================
// Start
// ============================================================================

startWorkers();
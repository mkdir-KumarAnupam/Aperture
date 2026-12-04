"use strict";

const path = require("node:path");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(__dirname, "../.env") });

function parseNum(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseIntPos(raw, fallback) {
  const n = parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const POOLING_CONFIG = Object.freeze({
  // Embedding configuration (Gemini multilingual embeddings + pgvector 768-dim)
  embeddingProvider: process.env.POOLING_EMBEDDING_PROVIDER || "gemini",
  embeddingModel: process.env.POOLING_EMBEDDING_MODEL || "gemini-embedding-001",
  embeddingVersion: process.env.POOLING_EMBEDDING_VERSION || "2025-05-clustering-768",
  embeddingTaskType: process.env.POOLING_EMBEDDING_TASK_TYPE || "CLUSTERING",
  embeddingDim: parseIntPos(process.env.POOLING_EMBEDDING_DIM, 768),
  embeddingBatchSize: parseIntPos(process.env.POOLING_EMBEDDING_BATCH_SIZE, 25),
  embeddingTimeoutMs: parseIntPos(process.env.POOLING_EMBEDDING_TIMEOUT_MS, 25_000),

  // Empirically calibrated assignment thresholds for L2-normalized gemini-embedding-001 (768d)
  assignEstablishedThreshold: parseNum(process.env.POOLING_ASSIGN_EST_THRESHOLD, 0.84),
  assignProvisionalThreshold: parseNum(process.env.POOLING_ASSIGN_PROV_THRESHOLD, 0.86),
  candidateTopK: parseIntPos(process.env.POOLING_CANDIDATE_TOP_K, 15),
  maxRepresentatives: parseIntPos(process.env.POOLING_MAX_REPS, 5),

  // Pool lifecycle & cap
  promotionMinNarratives: parseIntPos(process.env.POOLING_PROMOTION_MIN_NARRATIVES, 5),
  promotionMinCohesion: parseNum(process.env.POOLING_PROMOTION_MIN_COHESION, 0.75),
  maxActivePools: parseIntPos(process.env.POOLING_MAX_ACTIVE_POOLS, 500),

  // Consolidation (multi-signal + borderline LLM verification)
  consolidateScanMinSim: parseNum(process.env.POOLING_CONSOLIDATE_SCAN_MIN_SIM, 0.78),
  consolidateAutoCentroidSim: parseNum(process.env.POOLING_CONSOLIDATE_AUTO_CENTROID_SIM, 0.91),
  consolidateAutoLinkageSim: parseNum(process.env.POOLING_CONSOLIDATE_AUTO_LINKAGE_SIM, 0.88),
  consolidateAutoKeywordMin: parseNum(process.env.POOLING_CONSOLIDATE_AUTO_KW_MIN, 0.12),
  consolidateLlmMinConfidence: parseNum(process.env.POOLING_CONSOLIDATE_LLM_MIN_CONF, 0.80),
  consolidateMaxPairsPerRun: parseIntPos(process.env.POOLING_CONSOLIDATE_MAX_PAIRS, 25),

  // Hybrid labeling triggers
  labelGrowthRatio: parseNum(process.env.POOLING_LABEL_GROWTH_RATIO, 0.25),
  labelMinDelta: parseIntPos(process.env.POOLING_LABEL_MIN_DELTA, 3),
  labelStaleHours: parseIntPos(process.env.POOLING_LABEL_STALE_HOURS, 168),
  labelBatchLimit: parseIntPos(process.env.POOLING_LABEL_BATCH_LIMIT, 15),

  // Periodic background scheduling (default 5 minutes within 5-10 min SLA)
  syncIntervalMs: parseIntPos(process.env.POOLING_SYNC_INTERVAL_MS, 5 * 60 * 1000),
  consolidateIntervalMs: parseIntPos(process.env.POOLING_CONSOLIDATE_INTERVAL_MS, 15 * 60 * 1000),
  syncBatchLimit: parseIntPos(process.env.POOLING_SYNC_BATCH_LIMIT, 50),

  // Concurrency, retries & DB isolation
  workerConcurrency: parseIntPos(process.env.POOLING_WORKER_CONCURRENCY, 2),
  maintenanceConcurrency: parseIntPos(process.env.POOLING_MAINT_CONCURRENCY, 1),
  dbPoolMax: parseIntPos(process.env.POOLING_DB_POOL_MAX, 4),
  maxRetryAttempts: parseIntPos(process.env.POOLING_MAX_RETRY_ATTEMPTS, 5),

  // Redis queue names & telemetry keys
  embedAssignQueueName: "NarrativeEmbedAssignQueue",
  maintenanceQueueName: "NarrativeMaintenanceQueue",
  telemetryKey: "aperture:telemetry:narrative_pooling",
});

module.exports = {
  POOLING_CONFIG,
};

"use strict";

const { Queue, Worker } = require("bullmq");
const Redis = require("ioredis");
const { POOLING_CONFIG } = require("./config");
const { PoolRepository } = require("./poolRepository");
const { EmbeddingService } = require("./embeddingService");
const { ConsolidationService } = require("./consolidationService");
const { AssignmentService } = require("./assignmentService");
const { LabelingService } = require("./labelingService");

function createLocalRedisConnection({ forBullMQ = true } = {}) {
  const url = process.env.LOCAL_REDIS_URL || "redis://127.0.0.1:6379";
  const client = new Redis(url, {
    maxRetriesPerRequest: forBullMQ ? null : 3,
    enableReadyCheck: true,
    connectTimeout: 10_000,
    retryStrategy(times) {
      return Math.min(1000 * Math.pow(2, times - 1), 10_000);
    },
  });
  client.on("error", (err) => {
    if (err?.code !== "ECONNRESET") {
      console.error("[PoolingRedis] Connection error:", err.message);
    }
  });
  return client;
}

function createPoolingServices(opts = {}) {
  const redis = opts.redis || null;
  const repo = opts.repo || new PoolRepository({ pool: opts.pool });
  const config = { ...POOLING_CONFIG, ...(opts.config || {}) };
  const embeddingService =
    opts.embeddingService || new EmbeddingService({ redis, ...opts.embeddingOpts });
  const consolidationService =
    opts.consolidationService ||
    new ConsolidationService({
      repo,
      embeddingService,
      verifyMergeFn: opts.verifyMergeFn,
      redis,
      config,
    });
  const assignmentService =
    opts.assignmentService ||
    new AssignmentService({
      repo,
      embeddingService,
      consolidationService,
      config,
    });
  const labelingService =
    opts.labelingService ||
    new LabelingService({
      repo,
      generateLabelFn: opts.generateLabelFn,
      redis,
      config,
    });

  return {
    config,
    repo,
    embeddingService,
    consolidationService,
    assignmentService,
    labelingService,
  };
}

/**
 * Incrementally fetches and assigns unpooled narratives in bounded cursor batches
 * without loading the full narrative table into memory.
 */
async function runSyncAndAssignPass(services, { maxBatches = 4 } = {}) {
  const { repo, assignmentService, config } = services;
  const totals = {
    batches: 0,
    processed: 0,
    assigned: 0,
    createdProvisional: 0,
    skippedDuplicate: 0,
    promoted: 0,
    failed: 0,
    affectedPoolIds: new Set(),
  };

  for (let i = 0; i < maxBatches; i++) {
    const batch = await repo.fetchUnpooledNarratives(config.syncBatchLimit);
    if (batch.length === 0) break;

    totals.batches++;
    const res = await assignmentService.assignBatch(batch);
    totals.processed += res.processed;
    totals.assigned += res.assigned;
    totals.createdProvisional += res.createdProvisional;
    totals.skippedDuplicate += res.skippedDuplicate;
    totals.promoted += res.promoted;
    totals.failed += res.failed;
    for (const pid of res.affectedPoolIds) {
      totals.affectedPoolIds.add(pid);
    }

    // Stop early if every item in this batch failed to avoid spinning on retries
    if (res.assigned === 0 && res.createdProvisional === 0 && res.skippedDuplicate === 0) {
      break;
    }
    if (batch.length < config.syncBatchLimit) {
      break;
    }
  }

  return {
    ...totals,
    affectedPoolIds: Array.from(totals.affectedPoolIds),
  };
}

/**
 * Executes one complete periodic batch cycle:
 *   1. Sync & assign unpooled narratives
 *   2. Consolidate redundant pools (multi-signal + LLM verification)
 *   3. Label new, promoted, merged, or substantially grown pools
 */
async function runPoolingCycle(services, { maxBatches = 10, consolidate = true, label = true } = {}) {
  const startedAt = Date.now();
  const assignStats = await runSyncAndAssignPass(services, { maxBatches });
  const consolidateStats = consolidate
    ? await services.consolidationService.consolidatePools({ triggerReason: "cycle" })
    : { scannedPairs: 0, mergedCount: 0, merges: [] };
  const labelStats = label
    ? await services.labelingService.labelPendingPools()
    : { processed: 0, updated: 0, results: [] };

  return {
    durationMs: Date.now() - startedAt,
    assignStats,
    consolidateStats,
    labelStats,
  };
}

async function publishPoolingTelemetry(redis, payload) {
  if (!redis || redis.status !== "ready") return;
  try {
    const mem = process.memoryUsage();
    await redis.hset(POOLING_CONFIG.telemetryKey, {
      lastHeartbeatAt: new Date().toISOString(),
      pid: String(process.pid),
      rssMb: String(Math.round(mem.rss / 1024 / 1024)),
      heapUsedMb: String(Math.round(mem.heapUsed / 1024 / 1024)),
      ...Object.fromEntries(
        Object.entries(payload || {}).map(([k, v]) => [k, String(v)])
      ),
    });
  } catch {
    // non-fatal telemetry write
  }
}

/**
 * Starts the standalone BullMQ workers and repeatable schedulers for
 * periodic batch pooling (default every 5 minutes) and consolidation (every 15 minutes).
 */
async function startPoolingWorkers(opts = {}) {
  const sharedRedis = opts.sharedRedis || createLocalRedisConnection({ forBullMQ: true });
  const services = createPoolingServices({ ...opts, redis: sharedRedis });
  const { config, repo, assignmentService, consolidationService, labelingService } = services;

  await repo.pool.query("SELECT 1");

  const defaultJobOpts = {
    attempts: config.maxRetryAttempts,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: { age: 3600, count: 100 },
    removeOnFail: { age: 86_400, count: 100 },
  };

  const assignQueue = new Queue(config.embedAssignQueueName, {
    connection: sharedRedis,
    defaultJobOptions: defaultJobOpts,
  });

  const maintenanceQueue = new Queue(config.maintenanceQueueName, {
    connection: sharedRedis,
    defaultJobOptions: defaultJobOpts,
  });

  const assignWorker = new Worker(
    config.embedAssignQueueName,
    async (job) => {
      if (job.name === "assign-batch") {
        const ids = Array.isArray(job.data?.narrativeIds) ? job.data.narrativeIds : [];
        const narratives = await repo.fetchNarrativesByIds(ids);
        const res = await assignmentService.assignBatch(narratives);
        if (res.createdProvisional > 0 || res.promoted > 0 || res.assigned > 0) {
          await maintenanceQueue.add(
            "label-pools",
            { reason: "post_assign" },
            { jobId: `label-pools-${Math.floor(Date.now() / 30_000)}` }
          );
        }
        return res;
      }

      if (job.name === "assign-narrative") {
        const id = job.data?.narrativeId;
        if (!id) throw new Error("assign-narrative job missing narrativeId.");
        const rows = await repo.fetchNarrativesByIds([id]);
        if (rows.length === 0) return { status: "missing_narrative", narrativeId: id };
        const res = await assignmentService.assignBatch(rows);
        if (res.createdProvisional > 0 || res.promoted > 0) {
          await maintenanceQueue.add(
            "label-pools",
            { reason: "post_single_assign" },
            { jobId: `label-pools-${Math.floor(Date.now() / 30_000)}` }
          );
        }
        return res;
      }

      throw new Error(`Unknown assign job name: ${job.name}`);
    },
    {
      connection: createLocalRedisConnection({ forBullMQ: true }),
      concurrency: config.workerConcurrency,
      lockDuration: 120_000,
      stalledInterval: 60_000,
    }
  );

  const maintenanceWorker = new Worker(
    config.maintenanceQueueName,
    async (job) => {
      if (job.name === "sync-unpooled") {
        let dispatchedBatches = 0;
        let dispatchedNarratives = 0;
        const maxChunks = Number(job.data?.maxChunks || 10);
        // Fetch unpooled IDs in bounded windows and fan out idempotent assign-batch jobs
        const unpooled = await repo.fetchUnpooledNarratives(config.syncBatchLimit * maxChunks);
        for (let i = 0; i < unpooled.length; i += config.syncBatchLimit) {
          const chunk = unpooled.slice(i, i + config.syncBatchLimit);
          const ids = chunk.map((n) => n.id);
          const firstId = ids[0] || "empty";
          await assignQueue.add(
            "assign-batch",
            { narrativeIds: ids },
            { jobId: `assign-batch-${ids.length}-${firstId}` }
          );
          dispatchedBatches++;
          dispatchedNarratives += ids.length;
        }
        // Also ensure any pending dirty/unlabeled pools get labeled even if no new narratives arrived
        await maintenanceQueue.add(
          "label-pools",
          { reason: "sync_check" },
          { jobId: `label-pools-${Math.floor(Date.now() / 60_000)}` }
        );
        return { dispatchedBatches, dispatchedNarratives };
      }

      if (job.name === "consolidate-pools") {
        const res = await consolidationService.consolidatePools({
          triggerReason: job.data?.reason || "scheduled",
        });
        if (res.mergedCount > 0) {
          await maintenanceQueue.add(
            "label-pools",
            { reason: "post_merge" },
            { jobId: `label-pools-${Math.floor(Date.now() / 30_000)}` }
          );
        }
        return res;
      }

      if (job.name === "label-pools") {
        return await labelingService.labelPendingPools(config.labelBatchLimit);
      }

      throw new Error(`Unknown maintenance job name: ${job.name}`);
    },
    {
      connection: createLocalRedisConnection({ forBullMQ: true }),
      concurrency: config.maintenanceConcurrency,
      lockDuration: 180_000,
      stalledInterval: 60_000,
    }
  );

  for (const w of [assignWorker, maintenanceWorker]) {
    w.on("completed", (job, result) => {
      console.log(`[Pooling:${w.name}] Completed ${job.name} (${job.id}):`, JSON.stringify(result));
      void publishPoolingTelemetry(sharedRedis, {
        lastCompletedJob: `${w.name}:${job.name}`,
        lastCompletedAt: new Date().toISOString(),
      });
    });
    w.on("failed", (job, err) => {
      console.error(`[Pooling:${w.name}] Failed ${job?.name} (${job?.id}):`, err.message);
      void publishPoolingTelemetry(sharedRedis, {
        lastFailedJob: `${w.name}:${job?.name || "unknown"}`,
        lastFailedError: String(err.message).slice(0, 200),
      });
    });
    w.on("error", (err) => {
      console.error(`[Pooling:${w.name}] Worker error:`, err.message);
    });
  }

  await maintenanceQueue.upsertJobScheduler(
    "narrative-pooling-sync-scheduler",
    { every: config.syncIntervalMs },
    { name: "sync-unpooled", data: { reason: "periodic_sync" } }
  );

  await maintenanceQueue.upsertJobScheduler(
    "narrative-pooling-consolidate-scheduler",
    { every: config.consolidateIntervalMs },
    { name: "consolidate-pools", data: { reason: "periodic_consolidate" } }
  );

  // Trigger an immediate initial sync on startup so backlogs don't wait 5 minutes
  await maintenanceQueue.add(
    "sync-unpooled",
    { reason: "startup_sync" },
    { jobId: `startup-sync-${Math.floor(Date.now() / 60_000)}` }
  );

  const heartbeatTimer = setInterval(() => {
    void publishPoolingTelemetry(sharedRedis, { status: "running" });
  }, 30_000);
  if (typeof heartbeatTimer.unref === "function") {
    heartbeatTimer.unref();
  }

  async function stop() {
    clearInterval(heartbeatTimer);
    await Promise.allSettled([assignWorker.close(), maintenanceWorker.close()]);
    await Promise.allSettled([assignQueue.close(), maintenanceQueue.close()]);
    await sharedRedis.quit().catch(() => {});
    await repo.close().catch(() => {});
  }

  return {
    services,
    assignQueue,
    maintenanceQueue,
    assignWorker,
    maintenanceWorker,
    stop,
  };
}

module.exports = {
  createLocalRedisConnection,
  createPoolingServices,
  runSyncAndAssignPass,
  runPoolingCycle,
  startPoolingWorkers,
};

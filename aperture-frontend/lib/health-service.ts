import { getDbPool } from "./db";
import { getFrontendRedis, getSwrJson, getDirtyTimestamp } from "./redis-cache";

export type HealthSeverity = "healthy" | "warning" | "critical";

export interface ComponentStatus {
  id: string;
  name: string;
  status: HealthSeverity;
  latencyMs: number | null;
  headline: string;
  details: Record<string, string | number | boolean | null>;
}

export interface QueueMetric {
  name: string;
  wait: number;
  active: number;
  delayed: number;
  failed: number;
  prioritized: number;
  totalPending: number;
  completedCount: number;
  failedTotalCount: number;
  stalledCount: number;
  avgExecMs: number | null;
  maxExecMs: number | null;
  lastExecMs: number | null;
  avgWaitMs: number | null;
  lastAt: string | null;
}

export interface ProducerStats {
  alive: boolean;
  status: HealthSeverity;
  startedAt: string | null;
  lastHeartbeatAt: string | null;
  heartbeatAgeSec: number | null;
  pollIntervalMs: number;
  batchLimit: number;
  totalPolls: number;
  dispatchedPolls: number;
  emptyPolls: number;
  failedPolls: number;
  totalFlowsDispatched: number;
  totalEventsDispatched: number;
  reclaimedPending: number;
  validationFailures: number;
  avgPollMs: number | null;
  lastPollDurationMs: number | null;
  lastDispatchDurationMs: number | null;
  lastDispatchFlows: number;
  lastDispatchEvents: number;
  lastDispatchAt: string | null;
  lastStreamLagMs: number | null;
  rssMb: number | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface WorkerStats {
  alive: boolean;
  status: HealthSeverity;
  startedAt: string | null;
  lastHeartbeatAt: string | null;
  heartbeatAgeSec: number | null;
  rssMb: number | null;
  heapUsedMb: number | null;
  totalCompleted: number;
  totalFailed: number;
  totalStalled: number;
  successRatePct: number | null;
  avgJobExecMs: number | null;
  avgQueueWaitMs: number | null;
  lastCompletedAt: string | null;
  lastCompletedQueue: string | null;
  lastCompletedMs: number | null;
  lastFailedAt: string | null;
  lastFailedQueue: string | null;
  lastFailedError: string | null;
  concurrencies: {
    sentiment: number | null;
    analytics: number | null;
    database: number | null;
  };
}

export interface PlatformHealthMetric {
  platform: "X" | "Reddit" | "Telegram" | "YouTube";
  runsAnalyzed: number;
  successCount: number;
  emptyCount: number;
  errorCount: number;
  totalEvents: number;
  successRatePct: number;
  errorRatePct: number;
  rateLimitProbabilityPct: number;
  status: HealthSeverity;
  lastError: string | null;
}

export interface ThroughputPoint {
  seq: number;
  startedAt: string;
  status: string;
  xEvents: number;
  redditEvents: number;
  telegramEvents: number;
  youtubeEvents: number;
  totalEvents: number;
  scrapeDurationMs: number;
  persistLagMs: number;
}

export interface LlmQuotaMetric {
  provider: string;
  model: string;
  status: HealthSeverity;
  configured: boolean;
  totalCalls: number;
  successCalls: number;
  errors429: number;
  errorsOther: number;
  tokensUsed: number;
  limitTokens: number | null;
  remainingTokens: number | null;
  limitRequests: number | null;
  remainingRequests: number | null;
  resetWindow: string | null;
  coolingKeys?: number;
  configuredKeys?: number;
  rateLimitProbabilityPct: number;
  lastError: string | null;
  updatedAt: string | null;
}

export interface DiagnosticFinding {
  id: string;
  severity: HealthSeverity;
  component: string;
  title: string;
  summary: string;
  recommendation: string;
}

export interface HealthLogEntry {
  ts: string;
  level: "error" | "warning" | "info";
  source: string;
  code: string;
  message: string;
}

export interface SystemHealthReport {
  generatedAt: string;
  cached: boolean;
  cacheAgeSec: number;
  deploymentMode: "vercel" | "local";
  monitored: {
    postgres: boolean;
    redis: boolean;
    scraper: boolean;
    workers: boolean;
  };
  overallScore: number;
  overallStatus: HealthSeverity;
  executiveSummary: string;
  components: ComponentStatus[];
  queues: QueueMetric[];
  platforms: PlatformHealthMetric[];
  throughputSeries: ThroughputPoint[];
  llmQuotas: LlmQuotaMetric[];
  findings: DiagnosticFinding[];
  logs: HealthLogEntry[];
  databaseStats: {
    trends: number;
    snapshots: number;
    collections: number;
    events: number;
    authors: number;
    newestSnapshotAt: string | null;
    snapshotAgeMin: number | null;
    snapshotAgeSec: number | null;
    newestCollectionAt: string | null;
    collectionAgeSec: number | null;
    nextExpectedSyncSec: number | null;
    dbSizeMb: number | null;
    bufferHitPct: number | null;
    deadTuples: number;
    deadlocks: number;
    activeBackends: number | null;
    commitRatePct: number | null;
  };
  cacheStats: {
    v2Keys: number;
    dirtyListAt: string | null;
    cacheListFetchedAt: string | null;
    cacheLagSec: number | null;
    usedMemoryHuman: string | null;
    connectedClients: number | null;
    hitRatePct: number | null;
    opsPerSec: number | null;
    keyspaceHits: number;
    keyspaceMisses: number;
    evictedKeys: number;
    expiredKeys: number;
    memFragRatio: number | null;
  };
  pipelineStats: {
    runsAnalyzed: number;
    runsPerHour: number;
    eventsPerHour: number;
    avgEventsPerRun: number;
    emptyRunPct: number;
    avgScrapeMs: number;
    p95ScrapeMs: number;
    avgPersistMs: number;
    p95PersistMs: number;
    scrapingVerdict: "normal" | "partial" | "degraded";
    overallFeedUsablePct: number;
  };
  runtimeStats: {
    uptimeSec: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    pgPoolTotal: number;
    pgPoolIdle: number;
    pgPoolWaiting: number;
  };
  producerStats: ProducerStats;
  workerStats: WorkerStats;
}

const HEALTH_CACHE_TTL_MS = 45_000;
const HEALTH_FORCE_COOLDOWN_MS = 15_000;

const globalForHealthCache = globalThis as typeof globalThis & {
  __apertureHealthReportCache?: {
    fetchedAt: number;
    report: SystemHealthReport;
  } | null;
  __apertureHealthInFlight?: Promise<SystemHealthReport> | null;
};

function parseNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseNullableNum(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseRedisInfoValue(infoText: string, key: string): string | null {
  const re = new RegExp(`^${key}:([^\\r\\n]+)`, "m");
  const match = infoText.match(re);
  return match ? match[1].trim() : null;
}

export async function generateSystemHealthReport(force = false): Promise<SystemHealthReport> {
  const reqNow = Date.now();
  const cached = globalForHealthCache.__apertureHealthReportCache;
  if (cached) {
    const ageMs = reqNow - cached.fetchedAt;
    const withinTtl = ageMs < HEALTH_CACHE_TTL_MS;
    const withinForceCooldown = force && ageMs < HEALTH_FORCE_COOLDOWN_MS;
    if ((withinTtl && !force) || withinForceCooldown) {
      return {
        ...cached.report,
        cached: true,
        cacheAgeSec: Math.max(0, Math.round(ageMs / 1000)),
      };
    }
  }

  if (globalForHealthCache.__apertureHealthInFlight) {
    const rep = await globalForHealthCache.__apertureHealthInFlight;
    return {
      ...rep,
      cached: true,
      cacheAgeSec: Math.max(0, Math.round((Date.now() - new Date(rep.generatedAt).getTime()) / 1000)),
    };
  }

  const runPromise = computeFreshHealthReport().then((report) => {
    globalForHealthCache.__apertureHealthReportCache = {
      fetchedAt: Date.now(),
      report,
    };
    return report;
  }).finally(() => {
    globalForHealthCache.__apertureHealthInFlight = null;
  });

  globalForHealthCache.__apertureHealthInFlight = runPromise;
  return runPromise;
}

async function computeFreshHealthReport(): Promise<SystemHealthReport> {
  const nowMs = Date.now();
  const generatedAt = new Date(nowMs).toISOString();

  const pool = getDbPool();
  const isVercelCloud = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const configuredRedisUrl = (
    process.env.REDIS_CACHE_URL ||
    process.env.LOCAL_REDIS_URL ||
    process.env.REDIS_URL ||
    ""
  ).trim();
  const isLocalHost = (url: string) => /127\.0\.0\.1|localhost|::1/i.test(url);
  const checkRedisAndWorkers =
    !isVercelCloud || (Boolean(configuredRedisUrl) && !isLocalHost(configuredRedisUrl));
  const configuredScraperUrl = (process.env.SCRAPER_API_URL || "").trim();
  const checkScraperApi =
    !isVercelCloud || (Boolean(configuredScraperUrl) && !isLocalHost(configuredScraperUrl));
  const deploymentMode: "vercel" | "local" = isVercelCloud ? "vercel" : "local";

  const redis = checkRedisAndWorkers ? getFrontendRedis() : null;
  const scraperBaseUrl = (configuredScraperUrl || "http://127.0.0.1:8000").replace(/\/$/, "");

  const logs: HealthLogEntry[] = [];
  const findings: DiagnosticFinding[] = [];

  // 1. Live Component Probes in Parallel
  const pgPromise = (async () => {
    if (!pool) {
      return { ok: false, latencyMs: null as number | null, error: "DATABASE_URL not configured" };
    }
    const t0 = performance.now();
    try {
      await pool.query("SELECT 1");
      return { ok: true, latencyMs: Math.round(performance.now() - t0), error: null as string | null };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        error: String(err?.message || err || "Postgres connection failed"),
      };
    }
  })();

  const redisPromise = (async () => {
    if (!checkRedisAndWorkers) {
      return {
        ok: false,
        latencyMs: null as number | null,
        error: "Skipped on Vercel",
        usedMemoryHuman: null as string | null,
        connectedClients: null as number | null,
        hitRatePct: null as number | null,
        opsPerSec: null as number | null,
        keyspaceHits: 0,
        keyspaceMisses: 0,
        evictedKeys: 0,
        expiredKeys: 0,
        memFragRatio: null as number | null,
      };
    }
    if (!redis) {
      return {
        ok: false,
        latencyMs: null as number | null,
        error: "Redis URL not configured",
        usedMemoryHuman: null as string | null,
        connectedClients: null as number | null,
        hitRatePct: null as number | null,
        opsPerSec: null as number | null,
        keyspaceHits: 0,
        keyspaceMisses: 0,
        evictedKeys: 0,
        expiredKeys: 0,
        memFragRatio: null as number | null,
      };
    }
    const t0 = performance.now();
    try {
      await redis.ping();
      const latencyMs = Math.round(performance.now() - t0);
      const [memInfo, clientsInfo, statsInfo] = await Promise.all([
        redis.info("memory").catch(() => ""),
        redis.info("clients").catch(() => ""),
        redis.info("stats").catch(() => ""),
      ]);
      const hits = parseNum(parseRedisInfoValue(statsInfo, "keyspace_hits"));
      const misses = parseNum(parseRedisInfoValue(statsInfo, "keyspace_misses"));
      const hitRatePct = hits + misses > 0 ? Math.round((hits / (hits + misses)) * 100) : null;
      const opsPerSec = parseNullableNum(parseRedisInfoValue(statsInfo, "instantaneous_ops_per_sec"));
      const evictedKeys = parseNum(parseRedisInfoValue(statsInfo, "evicted_keys"));
      const expiredKeys = parseNum(parseRedisInfoValue(statsInfo, "expired_keys"));
      const memFragRatio = parseNullableNum(parseRedisInfoValue(memInfo, "mem_fragmentation_ratio"));
      return {
        ok: true,
        latencyMs,
        error: null as string | null,
        usedMemoryHuman: parseRedisInfoValue(memInfo, "used_memory_human"),
        connectedClients: parseNullableNum(parseRedisInfoValue(clientsInfo, "connected_clients")),
        hitRatePct,
        opsPerSec,
        keyspaceHits: hits,
        keyspaceMisses: misses,
        evictedKeys,
        expiredKeys,
        memFragRatio,
      };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        error: String(err?.message || err || "Redis ping failed"),
        usedMemoryHuman: null as string | null,
        connectedClients: null as number | null,
        hitRatePct: null as number | null,
        opsPerSec: null as number | null,
        keyspaceHits: 0,
        keyspaceMisses: 0,
        evictedKeys: 0,
        expiredKeys: 0,
        memFragRatio: null as number | null,
      };
    }
  })();

  const scraperPromise = (async () => {
    if (!checkScraperApi) {
      return {
        ok: false,
        latencyMs: null as number | null,
        schemaVersion: null,
        collectorVersion: null,
        xPool: null as any,
        error: "Skipped on Vercel",
      };
    }
    const t0 = performance.now();
    try {
      const res = await fetch(`${scraperBaseUrl}/health`, {
        signal: AbortSignal.timeout(2200),
        cache: "no-store",
      });
      const latencyMs = Math.round(performance.now() - t0);
      if (!res.ok) {
        return { ok: false, latencyMs, schemaVersion: null, collectorVersion: null, xPool: null as any, error: `HTTP ${res.status}` };
      }
      const data = await res.json();
      return {
        ok: data?.status === "ok",
        latencyMs,
        schemaVersion: data?.schemaVersion || null,
        collectorVersion: data?.collectorVersion || null,
        xPool: data?.xPool || null,
        error: null as string | null,
      };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        schemaVersion: null,
        collectorVersion: null,
        xPool: null as any,
        error: String(err?.message || "Scraper API unreachable"),
      };
    }
  })();

  const [pgProbe, redisProbe, scraperProbe] = await Promise.all([pgPromise, redisPromise, scraperPromise]);

  // 2. Database Stats & Collection History
  let databaseStats = {
    trends: 0,
    snapshots: 0,
    collections: 0,
    events: 0,
    authors: 0,
    newestSnapshotAt: null as string | null,
    snapshotAgeMin: null as number | null,
    snapshotAgeSec: null as number | null,
    newestCollectionAt: null as string | null,
    collectionAgeSec: null as number | null,
    nextExpectedSyncSec: null as number | null,
    dbSizeMb: null as number | null,
    bufferHitPct: null as number | null,
    deadTuples: 0,
    deadlocks: 0,
    activeBackends: null as number | null,
    commitRatePct: null as number | null,
  };

  let collectionsRows: any[] = [];
  if (pool && pgProbe.ok) {
    try {
      const [countsRes, dbStatRes, newestRes, colRes, alertsRes] = await Promise.all([
        pool.query(
          `SELECT relname, n_live_tup::bigint AS est_rows, n_dead_tup::bigint AS dead_rows FROM pg_stat_user_tables WHERE relname = ANY($1::text[])`,
          [["trends", "trend_snapshots", "collections", "events", "authors"]]
        ),
        pool
          .query(
            `SELECT pg_database_size(current_database())::bigint AS db_bytes, numbackends::int AS backends, deadlocks::bigint AS deadlocks, blks_hit::bigint AS blks_hit, blks_read::bigint AS blks_read, xact_commit::bigint AS xact_commit, xact_rollback::bigint AS xact_rollback FROM pg_stat_database WHERE datname = current_database()`
          )
          .catch(() => ({ rows: [] as any[] })),
        pool.query(`SELECT last_seen_at FROM trends ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`),
        pool.query(`
          SELECT id, collection_sequence, started_at, completed_at, created_at, status, event_count, quality, platform_status
          FROM collections
          ORDER BY COALESCE(created_at, started_at) DESC
          LIMIT 30
        `),
        pool
          .query(`SELECT * FROM integrity_alerts ORDER BY created_at DESC LIMIT 10`)
          .catch(() => ({ rows: [] as any[] })),
      ]);

      const countMap: Record<string, number> = {};
      let deadTuples = 0;
      for (const row of countsRes.rows || []) {
        countMap[String(row.relname)] = parseNum(row.est_rows);
        deadTuples += parseNum(row.dead_rows);
      }
      const statRow = dbStatRes.rows?.[0];
      const dbSizeMb = statRow?.db_bytes ? Number((parseNum(statRow.db_bytes) / 1_048_576).toFixed(1)) : null;
      const blksHit = parseNum(statRow?.blks_hit);
      const blksRead = parseNum(statRow?.blks_read);
      const bufferHitPct =
        blksHit + blksRead > 0 ? Number(((blksHit / (blksHit + blksRead)) * 100).toFixed(1)) : null;
      const xactCommit = parseNum(statRow?.xact_commit);
      const xactRollback = parseNum(statRow?.xact_rollback);
      const commitRatePct =
        xactCommit + xactRollback > 0
          ? Number(((xactCommit / (xactCommit + xactRollback)) * 100).toFixed(1))
          : null;

      const newestIso = newestRes.rows?.[0]?.last_seen_at
        ? new Date(newestRes.rows[0].last_seen_at).toISOString()
        : null;
      const snapshotAgeSec = newestIso
        ? Math.max(0, Math.round((nowMs - new Date(newestIso).getTime()) / 1000))
        : null;
      const ageMin = snapshotAgeSec !== null ? Math.round(snapshotAgeSec / 60) : null;

      collectionsRows = colRes.rows || [];
      const newestColRow = collectionsRows[0];
      const newestColRaw = newestColRow?.completed_at || newestColRow?.created_at || newestColRow?.started_at;
      const newestColIso = newestColRaw ? new Date(newestColRaw).toISOString() : null;
      const collectionAgeSec = newestColIso
        ? Math.max(0, Math.round((nowMs - new Date(newestColIso).getTime()) / 1000))
        : null;
      const cadenceSec = Math.max(30, Number(process.env.TREND_REFRESH_INTERVAL || 540));
      const nextExpectedSyncSec =
        collectionAgeSec !== null ? Math.max(0, cadenceSec - (collectionAgeSec % cadenceSec)) : null;

      databaseStats = {
        trends: countMap.trends || 0,
        snapshots: countMap.trend_snapshots || 0,
        collections: countMap.collections || 0,
        events: countMap.events || 0,
        authors: countMap.authors || 0,
        newestSnapshotAt: newestIso,
        snapshotAgeMin: ageMin,
        snapshotAgeSec,
        newestCollectionAt: newestColIso,
        collectionAgeSec,
        nextExpectedSyncSec,
        dbSizeMb,
        bufferHitPct,
        deadTuples,
        deadlocks: parseNum(statRow?.deadlocks),
        activeBackends: parseNullableNum(statRow?.backends),
        commitRatePct,
      };

      for (const alert of alertsRes.rows || []) {
        logs.push({
          ts: alert.created_at ? new Date(alert.created_at).toISOString() : generatedAt,
          level: "warning",
          source: "postgres:integrity",
          code: String(alert.alert_type || alert.code || "INTEGRITY_ALERT"),
          message: String(alert.message || JSON.stringify(alert)).slice(0, 260),
        });
      }
    } catch (err: any) {
      logs.push({
        ts: generatedAt,
        level: "error",
        source: "postgres",
        code: "PG_STATS_ERROR",
        message: String(err?.message || err),
      });
    }
  }

  // 3. Redis Queues, Telemetry & Cache Health
  const queueNames = ["DatabaseQueue", "SentimentQueue", "DemographicQueue", "TrendQueue", "NetworkQueue"];
  const queues: QueueMetric[] = [];
  let groqRaw: Record<string, string> = {};
  let geminiTextRaw: Record<string, string> = {};
  let decisionRaw: Record<string, string> = {};
  let producerRaw: Record<string, string> = {};
  let workersRaw: Record<string, string> = {};
  let coolingKeysActive = 0;
  let geminiTextCoolingKeys = 0;
  let v2KeysCount = 0;
  let dirtyListMs = 0;
  let cacheListFetchedAtMs: number | null = null;

  if (redis && redisProbe.ok) {
    try {
      const queuePipe = redis.pipeline();
      for (const q of queueNames) {
        queuePipe.llen(`bull:${q}:wait`);
        queuePipe.llen(`bull:${q}:active`);
        queuePipe.zcard(`bull:${q}:delayed`);
        queuePipe.zcard(`bull:${q}:failed`);
        queuePipe.zcard(`bull:${q}:prioritized`);
      }
      const primaryTextModelKey = String(process.env.GEMINI_TEXT_MODEL || "gemini-4-hydrogen").replace(
        /[^a-z0-9._-]/gi,
        "_"
      );
      const fallbackTextModelKey = String(
        process.env.GEMINI_TEXT_FALLBACK_MODEL || "gemini-3.5-flash-lite"
      ).replace(/[^a-z0-9._-]/gi, "_");
      const textCoolKeys = Array.from({ length: 10 }, (_, idx) => `cooling:gemini:${primaryTextModelKey}:${idx}`);
      const fallbackCoolKeys = Array.from({ length: 10 }, (_, idx) => `cooling:gemini:${fallbackTextModelKey}:${idx}`);
      const [qRes, gHash, gtHash, dHash, prodHash, workHash, rawAlerts, dbSizeCount, coolingVals, textCoolingVals, fallbackCoolingVals, dirtyVal, swrList] = await Promise.all([
        queuePipe.exec(),
        redis.hgetall("aperture:telemetry:groq").catch(() => ({})),
        redis.hgetall("aperture:telemetry:gemini_text").catch(() => ({})),
        redis.hgetall("aperture:telemetry:decision").catch(() => ({})),
        redis.hgetall("aperture:telemetry:producer").catch(() => ({})),
        redis.hgetall("aperture:telemetry:workers").catch(() => ({})),
        redis.lrange("aperture:telemetry:alerts", 0, 29).catch(() => []),
        redis.dbsize().catch(() => 0),
        redis.mget("cooling:decision:0", "cooling:decision:1", "cooling:decision:2", "cooling:decision:3", "cooling:decision:4").catch(() => []),
        redis.mget(...textCoolKeys).catch(() => []),
        redis.mget(...fallbackCoolKeys).catch(() => []),
        getDirtyTimestamp("aperture:dirty:list"),
        getSwrJson<unknown[]>("aperture:cache:v2:list"),
      ]);

      groqRaw = gHash || {};
      geminiTextRaw = gtHash || {};
      decisionRaw = dHash || {};
      producerRaw = prodHash || {};
      workersRaw = workHash || {};
      v2KeysCount = parseNum(dbSizeCount);
      coolingKeysActive = Array.isArray(coolingVals) ? coolingVals.filter(Boolean).length : 0;
      const configuredOrTen = Math.max(1, Math.min(10, parseNum(geminiTextRaw.configuredKeys) || 5));
      let bothCooling = 0;
      for (let i = 0; i < configuredOrTen; i++) {
        if (textCoolingVals?.[i] && fallbackCoolingVals?.[i]) bothCooling++;
      }
      geminiTextCoolingKeys = bothCooling;
      dirtyListMs = dirtyVal || 0;
      cacheListFetchedAtMs = swrList?.fetchedAt ?? null;

      for (let i = 0; i < queueNames.length; i++) {
        const qName = queueNames[i];
        const base = i * 5;
        const wait = parseNum(qRes?.[base]?.[1]);
        const active = parseNum(qRes?.[base + 1]?.[1]);
        const delayed = parseNum(qRes?.[base + 2]?.[1]);
        const failed = parseNum(qRes?.[base + 3]?.[1]);
        const prioritized = parseNum(qRes?.[base + 4]?.[1]);
        const completedCount = parseNum(workersRaw[`q:${qName}:completed`]);
        const failedTotalCount = parseNum(workersRaw[`q:${qName}:failed`]);
        const stalledCount = parseNum(workersRaw[`q:${qName}:stalled`]);
        const execMsTotal = parseNum(workersRaw[`q:${qName}:execMsTotal`]);
        const waitMsTotal = parseNum(workersRaw[`q:${qName}:waitMsTotal`]);
        queues.push({
          name: qName,
          wait,
          active,
          delayed,
          failed,
          prioritized,
          totalPending: wait + active + delayed + prioritized,
          completedCount,
          failedTotalCount,
          stalledCount,
          avgExecMs: completedCount > 0 ? Math.round(execMsTotal / completedCount) : null,
          maxExecMs: parseNullableNum(workersRaw[`q:${qName}:maxMs`]),
          lastExecMs: parseNullableNum(workersRaw[`q:${qName}:lastMs`]),
          avgWaitMs: completedCount > 0 ? Math.round(waitMsTotal / completedCount) : null,
          lastAt: workersRaw[`q:${qName}:lastAt`] || null,
        });
      }

      for (const item of rawAlerts || []) {
        try {
          const parsed = JSON.parse(item);
          logs.push({
            ts: parsed.ts || generatedAt,
            level: parsed.level === "error" ? "error" : "warning",
            source: parsed.source || "telemetry",
            code: parsed.code || "ALERT",
            message: String(parsed.message || "").slice(0, 260),
          });
        } catch {
          // ignore malformed alert
        }
      }
    } catch (err: any) {
      logs.push({
        ts: generatedAt,
        level: "error",
        source: "redis",
        code: "REDIS_TELEMETRY_ERROR",
        message: String(err?.message || err),
      });
    }
  } else if (checkRedisAndWorkers) {
    for (const q of queueNames) {
      queues.push({
        name: q,
        wait: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        prioritized: 0,
        totalPending: 0,
        completedCount: 0,
        failedTotalCount: 0,
        stalledCount: 0,
        avgExecMs: null,
        maxExecMs: null,
        lastExecMs: null,
        avgWaitMs: null,
        lastAt: null,
      });
    }
  }

  const producerHbIso = producerRaw.lastHeartbeatAt || null;
  const producerHbAgeSec =
    producerHbIso && !Number.isNaN(new Date(producerHbIso).getTime())
      ? Math.max(0, Math.round((nowMs - new Date(producerHbIso).getTime()) / 1000))
      : null;
  const producerAlive = producerHbAgeSec !== null && producerHbAgeSec <= 60;
  const totalPolls = parseNum(producerRaw.totalPolls);
  const totalPollMs = parseNum(producerRaw.totalPollMs);
  const failedPolls = parseNum(producerRaw.failedPolls);
  const producerLastErrMs = producerRaw.lastErrorAt ? new Date(producerRaw.lastErrorAt).getTime() : NaN;
  const producerErrorRecent =
    Number.isFinite(producerLastErrMs) && nowMs - producerLastErrMs <= 30 * 60 * 1000;
  const producerStatus: HealthSeverity = !checkRedisAndWorkers
    ? "healthy"
    : !redisProbe.ok
      ? "critical"
      : producerHbAgeSec !== null && producerHbAgeSec > 180
        ? "critical"
        : (producerHbAgeSec !== null && producerHbAgeSec > 60) ||
            producerErrorRecent ||
            parseNum(producerRaw.validationFailures) > 0
          ? "warning"
          : "healthy";

  const producerStats: ProducerStats = {
    alive: producerAlive,
    status: producerStatus,
    startedAt: producerRaw.startedAt || null,
    lastHeartbeatAt: producerHbIso,
    heartbeatAgeSec: producerHbAgeSec,
    pollIntervalMs: parseNum(producerRaw.pollIntervalMs) || 4000,
    batchLimit: parseNum(producerRaw.batchLimit) || 30,
    totalPolls,
    dispatchedPolls: parseNum(producerRaw.dispatchedPolls),
    emptyPolls: parseNum(producerRaw.emptyPolls),
    failedPolls,
    totalFlowsDispatched: parseNum(producerRaw.totalFlowsDispatched),
    totalEventsDispatched: parseNum(producerRaw.totalEventsDispatched),
    reclaimedPending: parseNum(producerRaw.reclaimedPending),
    validationFailures: parseNum(producerRaw.validationFailures),
    avgPollMs: totalPolls > 0 ? Math.round(totalPollMs / totalPolls) : null,
    lastPollDurationMs: parseNullableNum(producerRaw.lastPollDurationMs),
    lastDispatchDurationMs: parseNullableNum(producerRaw.lastDispatchDurationMs),
    lastDispatchFlows: parseNum(producerRaw.lastDispatchFlows),
    lastDispatchEvents: parseNum(producerRaw.lastDispatchEvents),
    lastDispatchAt: producerRaw.lastDispatchAt || null,
    lastStreamLagMs: parseNullableNum(producerRaw.lastStreamLagMs),
    rssMb: parseNullableNum(producerRaw.rssMb),
    lastError: producerRaw.lastError || null,
    lastErrorAt: producerRaw.lastErrorAt || null,
  };

  const workerHbIso = workersRaw.lastHeartbeatAt || null;
  const workerHbAgeSec =
    workerHbIso && !Number.isNaN(new Date(workerHbIso).getTime())
      ? Math.max(0, Math.round((nowMs - new Date(workerHbIso).getTime()) / 1000))
      : null;
  const workerAlive = workerHbAgeSec !== null && workerHbAgeSec <= 65;
  const workerTotalCompleted = parseNum(workersRaw.totalCompleted);
  const workerTotalFailed = parseNum(workersRaw.totalFailed);
  const workerTotalStalled = parseNum(workersRaw.totalStalled);
  const workerTotalJobs = workerTotalCompleted + workerTotalFailed;
  const workerExecTotal = queues.reduce(
    (sum, q) => sum + (q.avgExecMs !== null ? q.avgExecMs * q.completedCount : 0),
    0
  );
  const workerWaitTotal = queues.reduce(
    (sum, q) => sum + (q.avgWaitMs !== null ? q.avgWaitMs * q.completedCount : 0),
    0
  );
  const workerCompletedSum = queues.reduce((sum, q) => sum + q.completedCount, 0);
  const workerSuccessRate =
    workerTotalJobs > 0 ? Math.round((workerTotalCompleted / workerTotalJobs) * 100) : null;

  const lastStalledMs = workersRaw.lastStalledAt ? new Date(workersRaw.lastStalledAt).getTime() : NaN;
  const workerStalledRecent =
    Number.isFinite(lastStalledMs) && nowMs - lastStalledMs <= 60 * 60 * 1000;
  const workerProcessStatus: HealthSeverity = !checkRedisAndWorkers
    ? "healthy"
    : !redisProbe.ok
      ? "critical"
      : workerHbAgeSec !== null && workerHbAgeSec > 180
        ? "critical"
        : (workerHbAgeSec !== null && workerHbAgeSec > 65) ||
            workerStalledRecent ||
            (workerSuccessRate !== null && workerSuccessRate < 90)
          ? "warning"
          : "healthy";

  const workerStats: WorkerStats = {
    alive: workerAlive,
    status: workerProcessStatus,
    startedAt: workersRaw.startedAt || null,
    lastHeartbeatAt: workerHbIso,
    heartbeatAgeSec: workerHbAgeSec,
    rssMb: parseNullableNum(workersRaw.rssMb),
    heapUsedMb: parseNullableNum(workersRaw.heapUsedMb),
    totalCompleted: workerTotalCompleted,
    totalFailed: workerTotalFailed,
    totalStalled: workerTotalStalled,
    successRatePct: workerSuccessRate,
    avgJobExecMs: workerCompletedSum > 0 ? Math.round(workerExecTotal / workerCompletedSum) : null,
    avgQueueWaitMs: workerCompletedSum > 0 ? Math.round(workerWaitTotal / workerCompletedSum) : null,
    lastCompletedAt: workersRaw.lastCompletedAt || null,
    lastCompletedQueue: workersRaw.lastCompletedQueue || null,
    lastCompletedMs: parseNullableNum(workersRaw.lastCompletedMs),
    lastFailedAt: workersRaw.lastFailedAt || null,
    lastFailedQueue: workersRaw.lastFailedQueue || null,
    lastFailedError: workersRaw.lastFailedError || null,
    concurrencies: {
      sentiment: parseNullableNum(workersRaw.sentimentConcurrency),
      analytics: parseNullableNum(workersRaw.analyticsConcurrency),
      database: parseNullableNum(workersRaw.databaseConcurrency),
    },
  };

  // 4. Platform Breakdown & Throughput Series from Postgres Collections
  const platAcc: Record<
    "x" | "reddit" | "telegram" | "youtube",
    {
      label: "X" | "Reddit" | "Telegram" | "YouTube";
      runs: number;
      ok: number;
      empty: number;
      err: number;
      events: number;
      rateLimitHits: number;
      lastErr: string | null;
    }
  > = {
    x: { label: "X", runs: 0, ok: 0, empty: 0, err: 0, events: 0, rateLimitHits: 0, lastErr: null },
    reddit: { label: "Reddit", runs: 0, ok: 0, empty: 0, err: 0, events: 0, rateLimitHits: 0, lastErr: null },
    telegram: { label: "Telegram", runs: 0, ok: 0, empty: 0, err: 0, events: 0, rateLimitHits: 0, lastErr: null },
    youtube: { label: "YouTube", runs: 0, ok: 0, empty: 0, err: 0, events: 0, rateLimitHits: 0, lastErr: null },
  };

  const throughputSeries: ThroughputPoint[] = [];

  for (let i = 0; i < collectionsRows.length; i++) {
    const row = collectionsRows[i];
    const ps = row.platform_status || {};
    const quality = row.quality || {};
    const startedIso = row.started_at ? new Date(row.started_at).toISOString() : generatedAt;
    const completedMs = row.completed_at ? new Date(row.completed_at).getTime() : 0;
    const startedMs = row.started_at ? new Date(row.started_at).getTime() : 0;
    const createdMs = row.created_at ? new Date(row.created_at).getTime() : 0;

    let rowX = 0;
    let rowRd = 0;
    let rowTg = 0;
    let rowYt = 0;

    for (const key of ["x", "reddit", "telegram", "youtube"] as const) {
      const entry = ps[key];
      if (!entry) continue;
      const bucket = platAcc[key];
      bucket.runs++;
      const statusStr = String(entry.status || "").toLowerCase();
      const recCount = parseNum(entry?.pagination?.recordsCollected);
      bucket.events += recCount;
      if (key === "x") rowX = recCount;
      if (key === "reddit") rowRd = recCount;
      if (key === "telegram") rowTg = recCount;
      if (key === "youtube") rowYt = recCount;

      if (statusStr === "success") {
        bucket.ok++;
      } else if (statusStr === "success_empty") {
        bucket.empty++;
      } else {
        bucket.err++;
      }
    }

    if (Array.isArray(quality.errors)) {
      for (const qErr of quality.errors) {
        const msg = typeof qErr === "string" ? qErr : qErr?.message || JSON.stringify(qErr);
        const plat = typeof qErr === "object" && qErr?.platform ? String(qErr.platform).toLowerCase() : "";
        const code = typeof qErr === "object" && qErr?.code ? String(qErr.code) : "QUALITY_ERROR";

        if (plat === "x" || msg.toLowerCase().includes("x collection")) {
          if (!platAcc.x.lastErr) platAcc.x.lastErr = msg;
          if (/429|rate.?limit/i.test(msg)) platAcc.x.rateLimitHits++;
        } else if (plat === "reddit" || msg.toLowerCase().includes("reddit")) {
          if (!platAcc.reddit.lastErr && !msg.includes("Invalid status 'success_empty'")) {
            platAcc.reddit.lastErr = msg;
          }
          if (/429|rate.?limit/i.test(msg)) platAcc.reddit.rateLimitHits++;
        } else if (plat === "telegram" || msg.toLowerCase().includes("telegram")) {
          if (!platAcc.telegram.lastErr) platAcc.telegram.lastErr = msg;
          if (/429|flood|rate.?limit/i.test(msg)) platAcc.telegram.rateLimitHits++;
        } else if (plat === "youtube" || msg.toLowerCase().includes("youtube")) {
          if (!platAcc.youtube.lastErr) platAcc.youtube.lastErr = msg;
          if (/429|quota|rate.?limit/i.test(msg)) platAcc.youtube.rateLimitHits++;
        }

        // Push up to recent 25 errors into live log feed (filter noisy status enum warning)
        if (logs.length < 60 && !msg.includes("Invalid status 'success_empty'")) {
          logs.push({
            ts: startedIso,
            level: "error",
            source: plat ? `scraper:${plat}` : "pipeline:quality",
            code,
            message: String(msg).slice(0, 240),
          });
        }
      }
    }

    if (i < 24) {
      throughputSeries.push({
        seq: parseNum(row.collection_sequence, collectionsRows.length - i),
        startedAt: startedIso,
        status: String(row.status || "unknown"),
        xEvents: rowX,
        redditEvents: rowRd,
        telegramEvents: rowTg,
        youtubeEvents: rowYt,
        totalEvents: parseNum(row.event_count, rowX + rowRd + rowTg + rowYt),
        scrapeDurationMs: completedMs > startedMs ? completedMs - startedMs : 0,
        persistLagMs: createdMs > completedMs && completedMs > 0 ? createdMs - completedMs : 0,
      });
    }
  }

  throughputSeries.reverse();

  const platforms: PlatformHealthMetric[] = (["x", "reddit", "telegram", "youtube"] as const).map((key) => {
    const b = platAcc[key];
    const total = Math.max(1, b.runs);
    const successRatePct = b.runs > 0 ? Math.round(((b.ok + b.empty) / total) * 100) : 0;
    const errorRatePct = b.runs > 0 ? Math.round((b.err / total) * 100) : 0;
    const rateLimitProbabilityPct =
      b.runs > 0
        ? Math.min(99, Math.round(((b.rateLimitHits * 2 + b.err * 0.65) / total) * 100))
        : 0;
    const status: HealthSeverity =
      b.runs === 0 || errorRatePct >= 60 ? "critical" : errorRatePct >= 15 ? "warning" : "healthy";

    return {
      platform: b.label,
      runsAnalyzed: b.runs,
      successCount: b.ok,
      emptyCount: b.empty,
      errorCount: b.err,
      totalEvents: b.events,
      successRatePct,
      errorRatePct,
      rateLimitProbabilityPct,
      status,
      lastError: b.lastErr,
    };
  });

  // 5. LLM & API Credit Quotas
  const groqLimitTok = parseNullableNum(groqRaw.limitTokens);
  const groqRemTok = parseNullableNum(groqRaw.remainingTokens);
  const groqLimitReq = parseNullableNum(groqRaw.limitRequests);
  const groqRemReq = parseNullableNum(groqRaw.remainingRequests);
  const groq429s = parseNum(groqRaw.errors429);
  const groqTotal = parseNum(groqRaw.totalCalls);
  const groqTokensUsed = parseNum(groqRaw.promptTokens) + parseNum(groqRaw.completionTokens);

  let groqProb = 0;
  if (groq429s > 0 && groqRaw.lastStatus === "429") {
    groqProb = 95;
  } else if (groqLimitTok && groqRemTok !== null && groqLimitTok > 0) {
    groqProb = Math.min(99, Math.max(0, Math.round((1 - groqRemTok / groqLimitTok) * 100)));
  } else if (groq429s > 0 && groqTotal > 0) {
    groqProb = Math.min(95, Math.round((groq429s / groqTotal) * 100));
  }

  const geminiTextTotal = parseNum(geminiTextRaw.totalCalls);
  const geminiText429 = parseNum(geminiTextRaw.errors429);
  const geminiTextErr = parseNum(geminiTextRaw.errorsOther);
  const configuredTextKeys = parseNum(geminiTextRaw.configuredKeys);
  const geminiTextProb =
    configuredTextKeys > 0
      ? Math.min(99, Math.round((geminiTextCoolingKeys / configuredTextKeys) * 100))
      : geminiText429 > 0 && geminiTextTotal > 0
        ? Math.min(95, Math.round((geminiText429 / geminiTextTotal) * 100))
        : 0;
  const geminiTextStatus: HealthSeverity =
    configuredTextKeys > 0 && geminiTextCoolingKeys >= configuredTextKeys
      ? "critical"
      : geminiTextCoolingKeys > 0 || (geminiTextRaw.lastStatus && geminiTextRaw.lastStatus !== "200")
        ? "warning"
        : "healthy";

  const groqIsActiveFallback =
    geminiTextTotal === 0 ||
    (groqRaw.updatedAt &&
      geminiTextRaw.updatedAt &&
      new Date(groqRaw.updatedAt).getTime() > new Date(geminiTextRaw.updatedAt).getTime());

  const groqStatus: HealthSeverity = !groqIsActiveFallback
    ? "healthy"
    : groqRaw.lastStatus === "429" || groqProb >= 80
      ? "critical"
      : groq429s > 0 || groqProb >= 45
        ? "warning"
        : "healthy";

  const geminiTotal = parseNum(decisionRaw.geminiCalls);
  const gemini429 = parseNum(decisionRaw.gemini429s);
  const configuredGeminiKeys = parseNum(decisionRaw.configuredKeys);
  const geminiProb =
    configuredGeminiKeys > 0
      ? Math.min(99, Math.round((coolingKeysActive / configuredGeminiKeys) * 100))
      : gemini429 > 0 && geminiTotal > 0
        ? Math.min(95, Math.round((gemini429 / geminiTotal) * 100))
        : 0;
  const geminiStatus: HealthSeverity =
    configuredGeminiKeys > 0 && coolingKeysActive >= configuredGeminiKeys
      ? "critical"
      : coolingKeysActive > 0 || gemini429 > 0
        ? "warning"
        : "healthy";

  const jevTotal = parseNum(decisionRaw.jevCalls);
  const jevErrors = parseNum(decisionRaw.jevErrors);

  const llmQuotas: LlmQuotaMetric[] = !checkRedisAndWorkers
    ? []
    : [
    {
      provider: "Gemini Text",
      model: geminiTextRaw.model || process.env.GEMINI_TEXT_MODEL || "gemini-4-hydrogen",
      status: geminiTextStatus,
      configured: configuredTextKeys > 0 || geminiTextTotal > 0,
      totalCalls: geminiTextTotal,
      successCalls: parseNum(geminiTextRaw.successCalls),
      errors429: geminiText429,
      errorsOther: geminiTextErr,
      tokensUsed: parseNum(geminiTextRaw.promptTokens) + parseNum(geminiTextRaw.completionTokens),
      limitTokens: null,
      remainingTokens: null,
      limitRequests: null,
      remainingRequests: null,
      resetWindow: geminiTextCoolingKeys > 0 ? "65s key cooldown" : null,
      coolingKeys: geminiTextCoolingKeys,
      configuredKeys: configuredTextKeys,
      rateLimitProbabilityPct: geminiTextProb,
      lastError: geminiTextRaw.lastError || null,
      updatedAt: geminiTextRaw.updatedAt || null,
    },
    {
      provider: "Gemini Decision",
      model: decisionRaw.model || process.env.GEMINI_DECISION_MODEL || "gemini-decision-1",
      status: geminiStatus,
      configured: configuredGeminiKeys > 0 || geminiTotal > 0,
      totalCalls: geminiTotal,
      successCalls: Math.max(0, geminiTotal - gemini429 - parseNum(decisionRaw.geminiErrors)),
      errors429: gemini429,
      errorsOther: parseNum(decisionRaw.geminiErrors),
      tokensUsed: parseNum(decisionRaw.geminiTokensIn) + parseNum(decisionRaw.geminiTokensOut),
      limitTokens: null,
      remainingTokens: null,
      limitRequests: null,
      remainingRequests: null,
      resetWindow: coolingKeysActive > 0 ? "60s key cooldown" : null,
      coolingKeys: coolingKeysActive,
      configuredKeys: configuredGeminiKeys,
      rateLimitProbabilityPct: geminiProb,
      lastError: decisionRaw.lastError || null,
      updatedAt: decisionRaw.updatedAt || null,
    },
    {
      provider: "JEV Failover",
      model: "jev-1.13.0",
      status: jevErrors > 0 ? "warning" : "healthy",
      configured: true,
      totalCalls: jevTotal,
      successCalls: Math.max(0, jevTotal - jevErrors),
      errors429: 0,
      errorsOther: jevErrors,
      tokensUsed: parseNum(decisionRaw.jevTokensIn) + parseNum(decisionRaw.jevTokensOut),
      limitTokens: null,
      remainingTokens: null,
      limitRequests: null,
      remainingRequests: null,
      resetWindow: null,
      rateLimitProbabilityPct: 0,
      lastError: null,
      updatedAt: decisionRaw.updatedAt || null,
    },
    {
      provider: "Groq Fallback",
      model: groqRaw.model || process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
      status: groqStatus,
      configured: Boolean(process.env.GROQ_API_KEY || process.env.GROQ_API_KEY_DESC || groqTotal > 0),
      totalCalls: groqTotal,
      successCalls: parseNum(groqRaw.successCalls),
      errors429: groq429s,
      errorsOther: parseNum(groqRaw.errorsOther),
      tokensUsed: groqTokensUsed,
      limitTokens: groqLimitTok,
      remainingTokens: groqRemTok,
      limitRequests: groqLimitReq,
      remainingRequests: groqRemReq,
      resetWindow: groqRaw.resetTokens || groqRaw.retryAfter || null,
      rateLimitProbabilityPct: groqIsActiveFallback ? groqProb : 0,
      lastError: groqIsActiveFallback ? (groqRaw.lastError || null) : null,
      updatedAt: groqRaw.updatedAt || null,
    },
  ];

  // 6. Core Components Summary
  const totalFailedJobs = queues.reduce((acc, q) => acc + q.failed, 0);
  const totalPendingJobs = queues.reduce((acc, q) => acc + q.totalPending, 0);
  const cacheLagSec =
    dirtyListMs > 0 && cacheListFetchedAtMs
      ? Math.max(0, Math.round((dirtyListMs - cacheListFetchedAtMs) / 1000))
      : null;

  const workerStatus: HealthSeverity = !checkRedisAndWorkers
    ? "healthy"
    : !redisProbe.ok || producerStats.status === "critical" || workerStats.status === "critical"
      ? "critical"
      : totalFailedJobs > 10 ||
          totalPendingJobs > 30 ||
          producerStats.status === "warning" ||
          workerStats.status === "warning" ||
          (databaseStats.snapshotAgeMin ?? 0) > 20
        ? "warning"
        : "healthy";

  const mem = process.memoryUsage();
  const components: ComponentStatus[] = [
    {
      id: "postgres",
      name: "Neon PostgreSQL",
      status: !pgProbe.ok ? "critical" : (pgProbe.latencyMs ?? 0) > 650 ? "warning" : "healthy",
      latencyMs: pgProbe.latencyMs,
      headline: pgProbe.ok
        ? `${databaseStats.trends} trends · ${databaseStats.events.toLocaleString()} posts`
        : pgProbe.error || "Connection failed",
      details: {
        poolTotal: pool?.totalCount ?? 0,
        poolIdle: pool?.idleCount ?? 0,
        poolWaiting: pool?.waitingCount ?? 0,
        snapshots: databaseStats.snapshots,
      },
    },
  ];
  if (checkRedisAndWorkers) {
    components.push({
      id: "redis",
      name: "Redis & v2 SWR Cache",
      status: !redisProbe.ok
        ? "critical"
        : cacheLagSec !== null && cacheLagSec > 240
          ? "warning"
          : "healthy",
      latencyMs: redisProbe.latencyMs,
      headline: redisProbe.ok
        ? `${v2KeysCount} cached keys · ${redisProbe.usedMemoryHuman || "ready"}`
        : redisProbe.error || "Redis offline",
      details: {
        clients: redisProbe.connectedClients,
        cacheLagSec,
      },
    });
  }
  if (checkScraperApi) {
    components.push({
      id: "scraper",
      name: "FastAPI Scraper (:8000)",
      status: scraperProbe.ok ? ((scraperProbe.latencyMs ?? 0) > 600 ? "warning" : "healthy") : "critical",
      latencyMs: scraperProbe.latencyMs,
      headline: scraperProbe.ok
        ? `v${scraperProbe.collectorVersion || "2.1"}${scraperProbe.xPool ? ` · X pool ${scraperProbe.xPool.healthy}/${scraperProbe.xPool.total} ok` : ""}`
        : scraperProbe.error || "Unreachable",
      details: {
        endpoint: scraperBaseUrl,
        ...(scraperProbe.xPool
          ? {
              xPoolHealthy: `${scraperProbe.xPool.healthy}/${scraperProbe.xPool.total}`,
              xPoolSuspended: scraperProbe.xPool.suspended ?? 0,
              xPoolCooling: scraperProbe.xPool.cooling ?? 0,
            }
          : {}),
      },
    });
  }
  if (checkRedisAndWorkers) {
    components.push({
      id: "workers",
      name: "Producer & BullMQ Workers",
      status: workerStatus,
      latencyMs: workerStats.avgJobExecMs,
      headline: `${workerStats.alive ? "Online" : "Idle"} · ${totalPendingJobs} pending · ${totalFailedJobs} failed`,
      details: {
        producerHbSec: producerStats.heartbeatAgeSec,
        workerHbSec: workerStats.heartbeatAgeSec,
        completedJobs: workerStats.totalCompleted,
        avgExecMs: workerStats.avgJobExecMs,
      },
    });
  }
  components.push({
    id: "web",
    name: "Next.js Web & API",
    status: "healthy",
    latencyMs: 1,
    headline: `${Math.round(mem.rss / 1024 / 1024)} MB RSS · Up ${Math.round(process.uptime() / 60)}m`,
    details: {
      heapMb: Math.round(mem.heapUsed / 1024 / 1024),
      node: process.version,
    },
  });

  // 7. Automated Diagnostic Findings
  if (checkRedisAndWorkers && producerStats.heartbeatAgeSec !== null && producerStats.heartbeatAgeSec > 120) {
    findings.push({
      id: "producer-stale",
      severity: producerStats.heartbeatAgeSec > 240 ? "critical" : "warning",
      component: "Data Ingestion Producer",
      title: `Producer heartbeat stale (${producerStats.heartbeatAgeSec}s ago)`,
      summary: "producer.js has not reported a poll heartbeat recently; Upstash stream messages may queue without dispatch.",
      recommendation: "Inspect dataIngestion/logs/producer.log or restart pnpm dev.",
    });
  }
  if (checkRedisAndWorkers && workerStats.heartbeatAgeSec !== null && workerStats.heartbeatAgeSec > 120) {
    findings.push({
      id: "worker-stale",
      severity: workerStats.heartbeatAgeSec > 240 ? "critical" : "warning",
      component: "BullMQ Workers",
      title: `Worker heartbeat stale (${workerStats.heartbeatAgeSec}s ago)`,
      summary: "worker.js has not checked in recently; queued Sentiment/Trend/Database jobs may stall.",
      recommendation: "Inspect dataIngestion/logs/worker.log or restart pnpm dev.",
    });
  }
  if (!pgProbe.ok) {
    findings.push({
      id: "pg-down",
      severity: "critical",
      component: "Neon PostgreSQL",
      title: "Database unreachable",
      summary: pgProbe.error || "Failed ping query against Neon PostgreSQL.",
      recommendation: "Verify DATABASE_URL connectivity and DNS resolution.",
    });
  }
  if (checkScraperApi && !scraperProbe.ok) {
    findings.push({
      id: "scraper-down",
      severity: "critical",
      component: "FastAPI Scraper",
      title: "Scraper API is not responding on port 8000",
      summary: scraperProbe.error || "GET /health timed out.",
      recommendation: "Check uvicorn / `pnpm dev` logs for Python crashes or port conflicts.",
    });
  }
  if ((databaseStats.snapshotAgeMin ?? 0) > 15) {
    findings.push({
      id: "sync-lag",
      severity: (databaseStats.snapshotAgeMin ?? 0) > 30 ? "critical" : "warning",
      component: "Ingestion Pipeline",
      title: `Freshness lagging (${databaseStats.snapshotAgeMin} min since last snapshot)`,
      summary: "No new snapshots persisted within the expected ~9-minute refresh cadence.",
      recommendation: "Verify `worker.js`, `producer.js`, and `daemon.py` are running cleanly.",
    });
  }
  for (const p of platforms) {
    if (p.runsAnalyzed > 0 && p.errorRatePct >= 25) {
      findings.push({
        id: `plat-${p.platform.toLowerCase()}`,
        severity: p.errorRatePct >= 65 ? "critical" : "warning",
        component: `Scraper · ${p.platform}`,
        title: `${p.platform} failing ${p.errorRatePct}% of recent scrapes`,
        summary: p.lastError || `${p.errorCount}/${p.runsAnalyzed} recent collections returned errors.`,
        recommendation:
          p.platform === "X"
            ? "Check twikit session cookies and proxy/rate-limit throttling."
            : p.platform === "Telegram"
              ? "Check Telethon `.session` auth and reconnect logs."
              : "Check Reddit / Pushshift upstream rate limiting.",
      });
    }
  }
  if (checkRedisAndWorkers && configuredTextKeys > 0 && geminiTextCoolingKeys >= configuredTextKeys) {
    findings.push({
      id: "gemini-text-cooling",
      severity: "critical",
      component: "Gemini Text",
      title: `All ${configuredTextKeys} Gemini text keys are in rate-limit cooldown`,
      summary: geminiTextRaw.lastError || "All configured Gemini keys hit 429; Groq fallback active.",
      recommendation: "Add keys from distinct Google Cloud projects in dataIngestion/.env (LLM_API_KEYS).",
    });
  } else if (checkRedisAndWorkers && groqIsActiveFallback && (groqRaw.lastStatus === "429" || groq429s > 0)) {
    findings.push({
      id: "groq-429",
      severity: groqRaw.lastStatus === "429" ? "critical" : "warning",
      component: "Groq Fallback",
      title: `Groq fallback rate limit encountered (${groq429s} HTTP 429 hits)`,
      summary: groqRaw.lastError || "Daily token budget (TPD) or RPM limit reached on Groq fallback.",
      recommendation: "Add all 5 Gemini keys into LLM_API_KEYS so Groq fallback is rarely needed.",
    });
  }
  if (checkRedisAndWorkers && (totalFailedJobs > 0 || totalPendingJobs > 25)) {
    findings.push({
      id: "queue-backlog",
      severity: totalFailedJobs > 15 ? "critical" : "warning",
      component: "BullMQ Queues",
      title: `${totalPendingJobs} queued / ${totalFailedJobs} failed jobs in Redis`,
      summary: "Jobs are waiting or stalled in BullMQ queues.",
      recommendation: "Inspect failed job stack traces and ensure `worker.js` concurrency matches load.",
    });
  }
  if (findings.length === 0) {
    findings.push({
      id: "all-healthy",
      severity: "healthy",
      component: "All Subsystems",
      title:
        deploymentMode === "vercel"
          ? "Monitored cloud database and web subsystems operating normally"
          : "All core services, queues, and ingestion feeds operating normally",
      summary:
        deploymentMode === "vercel"
          ? `Database ping ${pgProbe.latencyMs ?? "—"}ms · Local scraper & BullMQ host checks disabled on Vercel.`
          : `Database ping ${pgProbe.latencyMs ?? "—"}ms, Redis ${redisProbe.latencyMs ?? "—"}ms, Scraper ${scraperProbe.latencyMs ?? "—"}ms.`,
      recommendation: "No action required.",
    });
  }

  // Compute overall score (0-100)
  let score = 100;
  for (const c of components) {
    if (c.status === "critical") score -= 22;
    else if (c.status === "warning") score -= 8;
  }
  for (const p of platforms) {
    if (p.errorRatePct >= 65) score -= 12;
    else if (p.errorRatePct >= 25) score -= 5;
  }
  if (checkRedisAndWorkers && geminiTextCoolingKeys > 0 && configuredTextKeys > 0 && geminiTextCoolingKeys >= configuredTextKeys) {
    score -= 8;
  } else if (checkRedisAndWorkers && groqIsActiveFallback && groqRaw.lastStatus === "429") {
    score -= 8;
  }
  const overallScore = Math.max(10, Math.min(100, score));
  const overallStatus: HealthSeverity =
    overallScore < 60 || components.some((c) => c.status === "critical")
      ? "critical"
      : overallScore < 88 || findings.some((f) => f.severity === "warning")
        ? "warning"
        : "healthy";

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const executiveSummary =
    criticalCount > 0
      ? `${criticalCount} critical issue${criticalCount > 1 ? "s" : ""} and ${warningCount} warning${warningCount !== 1 ? "s" : ""} detected across ${components.length} core subsystems.`
      : warningCount > 0
        ? `Core services online with ${warningCount} degraded/lagging signal${warningCount > 1 ? "s" : ""} under monitoring.`
        : `All ${components.length} subsystems healthy. Latest snapshot synced ${databaseStats.snapshotAgeMin ?? 0}m ago.`;

  logs.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());

  const percentile95 = (nums: number[]) => {
    if (nums.length === 0) return 0;
    const sorted = [...nums].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    return Math.round(sorted[idx]);
  };
  const runsCount = throughputSeries.length;
  const totalSeriesEvents = throughputSeries.reduce((s, p) => s + p.totalEvents, 0);
  const emptyRunsCount = throughputSeries.filter((p) => p.totalEvents === 0).length;
  const scrapeDurations = throughputSeries.map((p) => p.scrapeDurationMs);
  const persistLags = throughputSeries.map((p) => p.persistLagMs);
  const spanHours = (() => {
    if (runsCount < 2) return 1;
    const firstMs = new Date(throughputSeries[0].startedAt).getTime();
    const lastMs = new Date(throughputSeries[runsCount - 1].startedAt).getTime();
    const diff = Math.abs(lastMs - firstMs) / 3_600_000;
    return Math.max(0.05, diff);
  })();

  const overallFeedUsablePct =
    platforms.length > 0
      ? Math.round(platforms.reduce((s, p) => s + p.successRatePct, 0) / platforms.length)
      : 0;
  const scrapingVerdict: "normal" | "partial" | "degraded" =
    platforms.some((p) => p.status === "critical") || overallFeedUsablePct < 60
      ? "degraded"
      : platforms.some((p) => p.status === "warning") || overallFeedUsablePct < 88
        ? "partial"
        : "normal";

  const pipelineStatsObj = {
    runsAnalyzed: runsCount,
    runsPerHour: runsCount > 0 ? Math.round(runsCount / spanHours) : 0,
    eventsPerHour: totalSeriesEvents > 0 ? Math.round(totalSeriesEvents / spanHours) : 0,
    avgEventsPerRun: runsCount > 0 ? Math.round(totalSeriesEvents / runsCount) : 0,
    emptyRunPct: runsCount > 0 ? Math.round((emptyRunsCount / runsCount) * 100) : 0,
    avgScrapeMs: runsCount > 0 ? Math.round(scrapeDurations.reduce((a, b) => a + b, 0) / runsCount) : 0,
    p95ScrapeMs: percentile95(scrapeDurations),
    avgPersistMs: runsCount > 0 ? Math.round(persistLags.reduce((a, b) => a + b, 0) / runsCount) : 0,
    p95PersistMs: percentile95(persistLags),
    scrapingVerdict,
    overallFeedUsablePct,
  };

  return {
    generatedAt,
    cached: false,
    cacheAgeSec: 0,
    deploymentMode,
    monitored: {
      postgres: true,
      redis: checkRedisAndWorkers,
      scraper: checkScraperApi,
      workers: checkRedisAndWorkers,
    },
    overallScore,
    overallStatus,
    executiveSummary,
    components,
    queues,
    platforms,
    throughputSeries,
    llmQuotas,
    findings,
    logs: logs.slice(0, 40),
    databaseStats,
    cacheStats: {
      v2Keys: v2KeysCount,
      dirtyListAt: dirtyListMs > 0 ? new Date(dirtyListMs).toISOString() : null,
      cacheListFetchedAt: cacheListFetchedAtMs ? new Date(cacheListFetchedAtMs).toISOString() : null,
      cacheLagSec,
      usedMemoryHuman: redisProbe.usedMemoryHuman,
      connectedClients: redisProbe.connectedClients,
      hitRatePct: redisProbe.hitRatePct,
      opsPerSec: redisProbe.opsPerSec,
      keyspaceHits: redisProbe.keyspaceHits,
      keyspaceMisses: redisProbe.keyspaceMisses,
      evictedKeys: redisProbe.evictedKeys,
      expiredKeys: redisProbe.expiredKeys,
      memFragRatio: redisProbe.memFragRatio,
    },
    pipelineStats: pipelineStatsObj,
    runtimeStats: {
      uptimeSec: Math.round(process.uptime()),
      rssMb: Math.round(mem.rss / 1048576),
      heapUsedMb: Math.round(mem.heapUsed / 1048576),
      heapTotalMb: Math.round(mem.heapTotal / 1048576),
      pgPoolTotal: pool?.totalCount ?? 0,
      pgPoolIdle: pool?.idleCount ?? 0,
      pgPoolWaiting: pool?.waitingCount ?? 0,
    },
    producerStats,
    workerStats,
  };
}

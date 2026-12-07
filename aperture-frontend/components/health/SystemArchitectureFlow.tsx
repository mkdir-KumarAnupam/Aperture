"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PlatformIcon } from "@/components/trends/PlatformIcon";
import type {
  DiagnosticFinding,
  HealthLogEntry,
  HealthSeverity,
  SystemHealthReport,
} from "@/lib/health-service";

type NodeLayer = "sources" | "ingestion" | "queues" | "ai" | "serving";

interface FlowNode {
  id: string;
  title: string;
  subtitle: string;
  layer: NodeLayer;
  status: HealthSeverity;
  configured?: boolean;
  primaryMetric: string;
  secondaryMetric: string;
  statusReason: string;
  iconPlatform?: "X" | "Reddit" | "Telegram" | "YouTube";
  metrics: { label: string; value: string }[];
  matchKeywords: string[];
}

interface FlowEdge {
  id: string;
  from: string;
  to: string;
  kind?: "primary" | "failover" | "fallback";
  label?: string;
}

interface EdgeGeometry {
  id: string;
  d: string;
  midX: number;
  midY: number;
  from: string;
  to: string;
  kind: "primary" | "failover" | "fallback";
  severity: HealthSeverity;
  label?: string;
}

const LAYER_META: Record<NodeLayer, { step: string; title: string; subtitle: string }> = {
  sources: { step: "01", title: "Platform Collectors", subtitle: "Live data ingestion" },
  ingestion: { step: "02", title: "Daemon & Stream Bus", subtitle: "FastAPI -> Upstash -> BullMQ" },
  queues: { step: "03", title: "Workers & Queues", subtitle: "Async BullMQ stages" },
  ai: { step: "04", title: "AI & Fallback Pools", subtitle: "Inference & failover" },
  serving: { step: "05", title: "Storage, Cache & Web", subtitle: "Persistence & App UI" },
};

const STATUS_STYLE: Record<
  HealthSeverity,
  {
    label: string;
    symbol: string;
    cardBorder: string;
    topRail: string;
    pill: string;
    dot: string;
    edgeStroke: string;
  }
> = {
  healthy: {
    label: "Nominal",
    symbol: "●",
    cardBorder: "border-[#DCE3EF] dark:border-[#232329] hover:border-[#18794E]/55 dark:hover:border-emerald-500/50",
    topRail: "bg-[#18794E]",
    pill: "bg-[#ECFDF5] dark:bg-emerald-950/55 text-[#156943] dark:text-emerald-300 border-[#A7F3D0] dark:border-emerald-500/40",
    dot: "bg-[#18794E]",
    edgeStroke: "#18794E",
  },
  warning: {
    label: "Struggling",
    symbol: "▲",
    cardBorder: "border-[#FCD34D] dark:border-amber-500/45 bg-[#FFFDF7] dark:bg-[#1E1A14] hover:border-[#D97706]",
    topRail: "bg-[#D97706]",
    pill: "bg-[#FEF3C7] dark:bg-amber-950/55 text-[#B45309] dark:text-amber-300 border-[#FDE68A] dark:border-amber-500/40",
    dot: "bg-[#D97706]",
    edgeStroke: "#D97706",
  },
  critical: {
    label: "Failing",
    symbol: "■",
    cardBorder: "border-[#FCA5A5] dark:border-rose-500/50 bg-[#FFF9F9] dark:bg-[#221418] hover:border-[#C0362C]",
    topRail: "bg-[#C0362C]",
    pill: "bg-[#FEE2E2] dark:bg-rose-950/55 text-[#B91C1C] dark:text-rose-300 border-[#FECACA] dark:border-rose-500/45",
    dot: "bg-[#C0362C]",
    edgeStroke: "#C0362C",
  },
};

function worseSeverity(a: HealthSeverity, b: HealthSeverity): HealthSeverity {
  if (a === "critical" || b === "critical") return "critical";
  if (a === "warning" || b === "warning") return "warning";
  return "healthy";
}

function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function fmtAge(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function llmSlug(provider: string): string {
  return `llm-${provider.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

function buildArchitectureModel(report: SystemHealthReport): {
  nodes: FlowNode[];
  edges: FlowEdge[];
} {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];

  const monitored = report.monitored || {
    postgres: true,
    redis: true,
    scraper: true,
    workers: true,
  };
  const pgComp = report.components.find((c) => c.id === "postgres");
  const redisComp = report.components.find((c) => c.id === "redis");
  const scraperComp = report.components.find((c) => c.id === "scraper");
  const workersComp = report.components.find((c) => c.id === "workers");
  const webComp = report.components.find((c) => c.id === "web");

  // 1. Upstream Platform Collectors
  for (const plat of report.platforms) {
    const id = `platform-${plat.platform.toLowerCase()}`;
    const reason =
      plat.status === "healthy"
        ? `${plat.successRatePct}% scrape success over ${plat.runsAnalyzed} recent runs.`
        : plat.lastError ||
          `${plat.errorCount} errors across ${plat.runsAnalyzed} runs (${plat.rateLimitProbabilityPct}% rate-limit risk).`;
    nodes.push({
      id,
      title: plat.platform,
      subtitle:
        plat.platform === "X"
          ? "TwitterAPI.io + Cookie Pool"
          : plat.platform === "Telegram"
            ? "Telethon + t.me/s/"
            : plat.platform === "YouTube"
              ? "Innertube + Comments"
              : "OAuth + Arctic Shift",
      layer: "sources",
      status: plat.status,
      primaryMetric: `${plat.successRatePct}% ok`,
      secondaryMetric: `${plat.totalEvents.toLocaleString()} ev`,
      statusReason: reason,
      iconPlatform: plat.platform,
      metrics: [
        { label: "Success Rate", value: `${plat.successRatePct}%` },
        { label: "Runs Analyzed", value: String(plat.runsAnalyzed) },
        { label: "Errors / Empty", value: `${plat.errorCount} / ${plat.emptyCount}` },
        { label: "Events Captured", value: plat.totalEvents.toLocaleString() },
        { label: "429 Risk", value: `${plat.rateLimitProbabilityPct}%` },
      ],
      matchKeywords: [plat.platform.toLowerCase(), `plat-${plat.platform.toLowerCase()}`],
    });
    const sourceTarget = monitored.scraper
      ? "scraper"
      : monitored.workers
        ? "upstash-stream"
        : "postgres";
    edges.push({ id: `${id}->${sourceTarget}`, from: id, to: sourceTarget, kind: "primary" });
  }

  // 2. Daemon & Stream Bus
  if (monitored.scraper) {
    const scraperStatus: HealthSeverity = scraperComp?.status || "warning";
    const xPoolSummary =
      scraperComp?.details?.xPoolHealthy != null
        ? `X pool ${scraperComp.details.xPoolHealthy}`
        : "Port 8000";
    nodes.push({
      id: "scraper",
      title: "FastAPI Scraper",
      subtitle: "daemon.py + :8000",
      layer: "ingestion",
      status: scraperStatus,
      primaryMetric: fmtMs(scraperComp?.latencyMs),
      secondaryMetric: xPoolSummary,
      statusReason:
        scraperStatus === "healthy"
          ? `Scraper API responding in ${fmtMs(scraperComp?.latencyMs)} · avg scrape ${fmtMs(report.pipelineStats.avgScrapeMs)}.`
          : scraperComp?.headline || "Scraper latency elevated or unreachable.",
      metrics: [
        { label: "API Latency", value: fmtMs(scraperComp?.latencyMs) },
        { label: "Avg / p95 Scrape", value: `${fmtMs(report.pipelineStats.avgScrapeMs)} / ${fmtMs(report.pipelineStats.p95ScrapeMs)}` },
        { label: "Usable Feed Ratio", value: `${report.pipelineStats.overallFeedUsablePct}%` },
        { label: "Empty Runs", value: `${report.pipelineStats.emptyRunPct}%` },
        { label: "X Pool", value: String(scraperComp?.details?.xPoolHealthy || "—") },
      ],
      matchKeywords: ["scraper", "daemon", "twikit", "telethon"],
    });
  }

  if (monitored.workers) {
    const streamLag = report.producerStats.lastStreamLagMs;
    const streamErrMs = report.producerStats.lastErrorAt
      ? new Date(report.producerStats.lastErrorAt).getTime()
      : NaN;
    const streamErrorRecent =
      Number.isFinite(streamErrMs) && Date.now() - streamErrMs <= 30 * 60 * 1000;
    const streamStatus: HealthSeverity =
      !report.producerStats.alive
        ? "critical"
        : (streamLag ?? 0) > 15_000 || streamErrorRecent
          ? "warning"
          : "healthy";
    nodes.push({
      id: "upstash-stream",
      title: "Upstash Stream",
      subtitle: "scrape:events",
      layer: "ingestion",
      status: streamStatus,
      primaryMetric: streamLag != null ? `${fmtMs(streamLag)} lag` : `${report.producerStats.totalPolls} polls`,
      secondaryMetric: `${report.producerStats.reclaimedPending} reclaimed`,
      statusReason:
        streamStatus === "healthy"
          ? `Stream delivery healthy (${report.producerStats.totalEventsDispatched.toLocaleString()} events dispatched).`
          : report.producerStats.lastError ||
            `Stream lag ${fmtMs(streamLag)}, ${report.producerStats.failedPolls} poll failures, ${report.producerStats.reclaimedPending} reclaimed.`,
      metrics: [
        { label: "Stream Lag", value: fmtMs(streamLag) },
        { label: "Polls Dispatched", value: `${report.producerStats.dispatchedPolls} / ${report.producerStats.totalPolls}` },
        { label: "Failed Polls", value: String(report.producerStats.failedPolls) },
        { label: "Reclaimed Pending", value: String(report.producerStats.reclaimedPending) },
      ],
      matchKeywords: ["upstash", "stream", "scrape:events"],
    });

    const prod = report.producerStats;
    nodes.push({
      id: "producer",
      title: "Stream Producer",
      subtitle: "producer.js -> BullMQ",
      layer: "ingestion",
      status: prod.status,
      primaryMetric: prod.alive ? `HB ${fmtAge(prod.heartbeatAgeSec)}` : "Offline",
      secondaryMetric: `${prod.totalFlowsDispatched.toLocaleString()} flows`,
      statusReason:
        prod.status === "healthy"
          ? `Producer heartbeat active (${fmtAge(prod.heartbeatAgeSec)}), ${prod.validationFailures} schema rejections.`
          : prod.lastError ||
            (!prod.alive
              ? "Producer heartbeat stale or offline."
              : `${prod.failedPolls} failed polls · ${prod.validationFailures} schema validation failures.`),
      metrics: [
        { label: "Heartbeat", value: fmtAge(prod.heartbeatAgeSec) },
        { label: "Avg Poll Time", value: fmtMs(prod.avgPollMs) },
        { label: "Flows Dispatched", value: prod.totalFlowsDispatched.toLocaleString() },
        { label: "Schema Rejects", value: String(prod.validationFailures) },
        { label: "Memory RSS", value: prod.rssMb != null ? `${prod.rssMb} MB` : "—" },
      ],
      matchKeywords: ["producer", "bullmq", "schema"],
    });

    if (monitored.scraper) {
      edges.push({ id: "scraper->stream", from: "scraper", to: "upstash-stream", kind: "primary" });
    }
    edges.push({ id: "stream->producer", from: "upstash-stream", to: "producer", kind: "primary" });

    // 3. Workers & BullMQ Queues
    const w = report.workerStats;
    const anyQueueWarning = report.queues.some((q) => q.failed > 0 || q.totalPending > 25);
    const workerNodeStatus: HealthSeverity = !w.alive
      ? "critical"
      : w.status === "critical"
        ? "critical"
        : w.status === "warning" || anyQueueWarning
          ? "warning"
          : "healthy";

    nodes.push({
      id: "workers",
      title: "Worker Pool",
      subtitle: "worker.js · BullMQ",
      layer: "queues",
      status: workerNodeStatus,
      primaryMetric: w.alive ? `${w.successRatePct ?? 100}% ok` : "Offline",
      secondaryMetric: `HB ${fmtAge(w.heartbeatAgeSec)}`,
      statusReason:
        workerNodeStatus === "healthy"
          ? `${w.totalCompleted.toLocaleString()} jobs completed · avg exec ${fmtMs(w.avgJobExecMs)}.`
          : w.lastFailedError ||
            (anyQueueWarning
              ? "One or more BullMQ queues show failed or backed-up jobs."
              : `Worker status ${w.status} (${w.totalFailed} failed, ${w.totalStalled} stalled).`),
      metrics: [
        { label: "Heartbeat", value: fmtAge(w.heartbeatAgeSec) },
        { label: "Completed / Failed", value: `${w.totalCompleted.toLocaleString()} / ${w.totalFailed}` },
        { label: "Stalled Jobs", value: String(w.totalStalled) },
        { label: "Avg Job Exec", value: fmtMs(w.avgJobExecMs) },
        { label: "Avg Queue Wait", value: fmtMs(w.avgQueueWaitMs) },
      ],
      matchKeywords: ["worker", "workers", "queue", "stalled"],
    });
    edges.push({ id: "producer->workers", from: "producer", to: "workers", kind: "primary" });

    for (const q of report.queues) {
      const qStatus: HealthSeverity =
        !w.alive || q.failed >= 5
          ? "critical"
          : q.failed > 0 || q.totalPending > 25 || (q.avgWaitMs ?? 0) > 60_000
            ? "warning"
            : "healthy";
      const id = `queue-${q.name}`;
      const queueLabel = q.name.replace(/Queue$/, "");
      nodes.push({
        id,
        title: `${queueLabel} Queue`,
        subtitle: q.name,
        layer: "queues",
        status: qStatus,
        primaryMetric: `${q.active} act · ${q.totalPending} q`,
        secondaryMetric: q.failed > 0 ? `${q.failed} fail · ${fmtMs(q.avgExecMs)}` : `avg ${fmtMs(q.avgExecMs)}`,
        statusReason:
          qStatus === "healthy"
            ? `${q.completedCount.toLocaleString()} completed · 0 failed jobs in buffer.`
            : !w.alive
              ? "Worker engine offline; queue processing halted."
              : `${q.failed} active failed · ${q.failedTotalCount} total failed · ${q.stalledCount} stalls · ${q.totalPending} pending.`,
        metrics: [
          { label: "Active / Wait", value: `${q.active} / ${q.wait}` },
          { label: "Failed / Stalled", value: `${q.failed} (${q.failedTotalCount} total) / ${q.stalledCount}` },
          { label: "Completed", value: q.completedCount.toLocaleString() },
          { label: "Avg / Max Exec", value: `${fmtMs(q.avgExecMs)} / ${fmtMs(q.maxExecMs)}` },
          { label: "Avg Wait", value: fmtMs(q.avgWaitMs) },
        ],
        matchKeywords: [q.name.toLowerCase(), queueLabel.toLowerCase()],
      });
      edges.push({ id: `workers->${id}`, from: "workers", to: id, kind: "primary" });
    }
  } else if (monitored.scraper) {
    edges.push({ id: "scraper->postgres", from: "scraper", to: "postgres", kind: "primary" });
  }

  // 4. AI Providers & Fallback Chains
  for (const llm of report.llmQuotas) {
    const id = llmSlug(llm.provider);
    const hasCooldown = (llm.coolingKeys ?? 0) > 0;
    const reason =
      llm.status === "healthy"
        ? llm.totalCalls > 0
          ? `${llm.successCalls.toLocaleString()}/${llm.totalCalls.toLocaleString()} calls succeeded · ${llm.rateLimitProbabilityPct}% 429 risk.`
          : "Standby — ready with 0 rate-limit cooldowns."
        : llm.lastError ||
          (hasCooldown
            ? `${llm.coolingKeys}/${llm.configuredKeys ?? "?"} keys in cooldown (${llm.errors429} × 429).`
            : `${llm.errors429} × 429 + ${llm.errorsOther} errors.`);

    nodes.push({
      id,
      title: llm.provider,
      subtitle: llm.model,
      layer: "ai",
      status: llm.status,
      configured: llm.configured,
      primaryMetric: `${llm.totalCalls.toLocaleString()} calls`,
      secondaryMetric: hasCooldown
        ? `${llm.coolingKeys}/${llm.configuredKeys ?? "?"} cooling`
        : `${llm.rateLimitProbabilityPct}% 429 risk`,
      statusReason: reason,
      metrics: [
        { label: "Model", value: llm.model },
        { label: "Calls (OK / Total)", value: `${llm.successCalls.toLocaleString()} / ${llm.totalCalls.toLocaleString()}` },
        { label: "429 / Other Errs", value: `${llm.errors429} / ${llm.errorsOther}` },
        {
          label: "Keys (Cool / Total)",
          value:
            llm.configuredKeys != null ? `${llm.coolingKeys ?? 0} / ${llm.configuredKeys}` : llm.configured ? "Configured" : "Not set",
        },
        { label: "Tokens Used", value: llm.tokensUsed.toLocaleString() },
      ],
      matchKeywords: [llm.provider.toLowerCase(), llm.model.toLowerCase(), "gemini", "groq", "jev"],
    });
  }

  // Queue -> AI links
  const sentimentQueueId = "queue-SentimentQueue";
  const demographicQueueId = "queue-DemographicQueue";
  const databaseQueueId = "queue-DatabaseQueue";
  const decisionId = llmSlug("Gemini Decision");
  const textId = llmSlug("Gemini Text");
  const jevId = llmSlug("JEV Failover");
  const groqId = llmSlug("Groq Fallback");

  if (nodes.some((n) => n.id === sentimentQueueId) && nodes.some((n) => n.id === decisionId)) {
    edges.push({ id: "sent->decision", from: sentimentQueueId, to: decisionId, kind: "primary" });
  }
  if (nodes.some((n) => n.id === sentimentQueueId) && nodes.some((n) => n.id === textId)) {
    edges.push({ id: "sent->text", from: sentimentQueueId, to: textId, kind: "primary" });
  }
  if (nodes.some((n) => n.id === demographicQueueId) && nodes.some((n) => n.id === textId)) {
    edges.push({ id: "demo->text", from: demographicQueueId, to: textId, kind: "primary" });
  }
  if (nodes.some((n) => n.id === decisionId) && nodes.some((n) => n.id === jevId)) {
    edges.push({ id: "decision->jev", from: decisionId, to: jevId, kind: "failover", label: "failover" });
  }
  if (nodes.some((n) => n.id === textId) && nodes.some((n) => n.id === groqId)) {
    edges.push({ id: "text->groq", from: textId, to: groqId, kind: "failover", label: "fallback" });
  }

  // 5. Storage, Cache & Web Serving
  const dbStatus: HealthSeverity = pgComp?.status || "critical";
  nodes.push({
    id: "postgres",
    title: "Neon PostgreSQL",
    subtitle: "Primary Historical DB",
    layer: "serving",
    status: dbStatus,
    primaryMetric: fmtMs(pgComp?.latencyMs),
    secondaryMetric: `${report.databaseStats.trends} trends · ${report.databaseStats.snapshots} snaps`,
    statusReason:
      dbStatus === "healthy"
        ? `Connected (${fmtMs(pgComp?.latencyMs)} RTT) · ${report.databaseStats.bufferHitPct ?? "—"}% buffer hit.`
        : pgComp?.headline ||
          `RTT latency elevated at ${fmtMs(pgComp?.latencyMs)} (threshold > 650ms).`,
    metrics: [
      { label: "Ping RTT", value: fmtMs(pgComp?.latencyMs) },
      { label: "Trends / Posts", value: `${report.databaseStats.trends} / ${report.databaseStats.events.toLocaleString()}` },
      { label: "Snapshots", value: report.databaseStats.snapshots.toLocaleString() },
      {
        label: "Last Snapshot",
        value:
          report.databaseStats.snapshotAgeMin != null
            ? `${report.databaseStats.snapshotAgeMin}m ago`
            : fmtAge(report.databaseStats.snapshotAgeSec),
      },
      { label: "Buffer Hit / Pool Wait", value: `${report.databaseStats.bufferHitPct ?? "—"}% / ${report.runtimeStats.pgPoolWaiting}` },
    ],
    matchKeywords: ["postgres", "neon", "pg", "database", "snapshot"],
  });

  if (monitored.redis) {
    const redisStatus: HealthSeverity = redisComp?.status || "critical";
    nodes.push({
      id: "redis",
      title: "Local Redis & SWR",
      subtitle: "BullMQ + Trend Cache",
      layer: "serving",
      status: redisStatus,
      primaryMetric: fmtMs(redisComp?.latencyMs),
      secondaryMetric: `${report.cacheStats.v2Keys} keys · ${report.cacheStats.hitRatePct ?? "—"}% hit`,
      statusReason:
        redisStatus === "healthy"
          ? `${report.cacheStats.hitRatePct ?? "—"}% cache hit rate · ${report.cacheStats.evictedKeys} evictions · lag ${report.cacheStats.cacheLagSec ?? 0}s.`
          : redisComp?.headline || `SWR cache lag ${report.cacheStats.cacheLagSec ?? "—"}s or connection issue.`,
      metrics: [
        { label: "Ping RTT", value: fmtMs(redisComp?.latencyMs) },
        { label: "Cached Keys", value: String(report.cacheStats.v2Keys) },
        { label: "Hit Rate", value: report.cacheStats.hitRatePct != null ? `${report.cacheStats.hitRatePct}%` : "—" },
        { label: "Cache Lag / Evict", value: `${report.cacheStats.cacheLagSec ?? 0}s / ${report.cacheStats.evictedKeys}` },
        { label: "Memory", value: report.cacheStats.usedMemoryHuman || "—" },
      ],
      matchKeywords: ["redis", "swr", "cache"],
    });
  }

  const webStatus: HealthSeverity = webComp?.status || "healthy";
  nodes.push({
    id: "web",
    title: "Next.js Web & API",
    subtitle: "/, /desk, /trends, /health",
    layer: "serving",
    status: webStatus,
    primaryMetric: `${report.runtimeStats.rssMb} MB RSS`,
    secondaryMetric: `Up ${Math.round(report.runtimeStats.uptimeSec / 60)}m`,
    statusReason:
      webStatus === "healthy"
        ? `Serving HTTP routes · ${report.runtimeStats.heapUsedMb}/${report.runtimeStats.heapTotalMb} MB V8 heap.`
        : webComp?.headline || "Web process pressure detected.",
    metrics: [
      { label: "RSS / Heap Used", value: `${report.runtimeStats.rssMb} MB / ${report.runtimeStats.heapUsedMb} MB` },
      { label: "PG Pool (Idle/Tot)", value: `${report.runtimeStats.pgPoolIdle} / ${report.runtimeStats.pgPoolTotal}` },
      { label: "Uptime", value: `${Math.round(report.runtimeStats.uptimeSec / 60)}m` },
      { label: "Snapshot Persist p95", value: fmtMs(report.pipelineStats.p95PersistMs) },
    ],
    matchKeywords: ["web", "next", "api", "frontend"],
  });

  if (nodes.some((n) => n.id === databaseQueueId)) {
    edges.push({ id: "dbqueue->postgres", from: databaseQueueId, to: "postgres", kind: "primary" });
  } else if (monitored.workers) {
    edges.push({ id: "workers->postgres", from: "workers", to: "postgres", kind: "primary" });
  }
  if (monitored.redis) {
    edges.push({ id: "postgres->redis", from: "postgres", to: "redis", kind: "primary" });
    edges.push({ id: "redis->web", from: "redis", to: "web", kind: "primary" });
    edges.push({ id: "postgres->web", from: "postgres", to: "web", kind: "fallback", label: "SQL query" });
  } else {
    edges.push({ id: "postgres->web", from: "postgres", to: "web", kind: "primary", label: "SQL query" });
  }

  return { nodes, edges };
}

export function SystemArchitectureFlow({ report }: { report: SystemHealthReport }) {
  const { nodes, edges } = useMemo(() => buildArchitectureModel(report), [report]);
  const [statusFilter, setStatusFilter] = useState<"all" | HealthSeverity>("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string>(() => {
    const firstIssue = nodes.find((n) => n.status === "critical") || nodes.find((n) => n.status === "warning");
    return firstIssue?.id || (nodes.some((n) => n.id === "workers") ? "workers" : nodes[0]?.id || "postgres");
  });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [edgePaths, setEdgePaths] = useState<EdgeGeometry[]>([]);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 1200, h: 640 });

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const activeNode = nodeMap.get(selectedNodeId) || nodes[0];

  const counts = useMemo(() => {
    let healthy = 0;
    let warning = 0;
    let critical = 0;
    for (const n of nodes) {
      if (n.status === "healthy") healthy += 1;
      else if (n.status === "warning") warning += 1;
      else critical += 1;
    }
    return { total: nodes.length, healthy, warning, critical };
  }, [nodes]);

  const computeEdges = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cRect = canvas.getBoundingClientRect();
    if (cRect.width < 10 || cRect.height < 10) return;

    const computed: EdgeGeometry[] = [];
    for (const edge of edges) {
      const fromEl = nodeRefs.current[edge.from];
      const toEl = nodeRefs.current[edge.to];
      if (!fromEl || !toEl) continue;

      const r1 = fromEl.getBoundingClientRect();
      const r2 = toEl.getBoundingClientRect();
      const fromNode = nodeMap.get(edge.from);
      const toNode = nodeMap.get(edge.to);
      if (!fromNode || !toNode) continue;

      // Same column vertical connection (adjacent straight drop vs multi-row right-gutter bypass)
      const sameColumn = Math.abs(r1.left - r2.left) < 40;
      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      let midX: number;
      let midY: number;
      let d: string;

      if (sameColumn) {
        if (edge.from === "workers" && edge.to.startsWith("queue-")) {
          // Fan down the left gutter into each BullMQ queue card
          x1 = r1.left - cRect.left + 10;
          y1 = r1.bottom - cRect.top;
          x2 = r2.left - cRect.left;
          y2 = r2.top - cRect.top + r2.height / 2;
          const elbowX = x1 - 10;
          d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${elbowX.toFixed(1)} ${y1.toFixed(1)} L ${elbowX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          midX = elbowX;
          midY = (y1 + y2) / 2;
        } else if (r2.top - r1.bottom > 36) {
          // Multi-row skip (e.g. Postgres -> Web skipping Redis, Gemini Text -> Groq skipping rows 2-3):
          // Route gracefully around the right edge so connectors never cross intermediate cards.
          x1 = r1.right - cRect.left;
          y1 = r1.top - cRect.top + r1.height / 2;
          x2 = r2.right - cRect.left;
          y2 = r2.top - cRect.top + r2.height / 2;
          const gutterOffset = fromNode.layer === "ai" ? 24 : 30;
          const bulge = Math.max(x1, x2) + gutterOffset;
          d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${bulge.toFixed(1)} ${y1.toFixed(1)}, ${bulge.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          midX = bulge - 4;
          midY = (y1 + y2) / 2;
        } else if (r2.top >= r1.top) {
          x1 = r1.left - cRect.left + r1.width / 2;
          y1 = r1.bottom - cRect.top;
          x2 = r2.left - cRect.left + r2.width / 2;
          y2 = r2.top - cRect.top;
          const cy = (y1 + y2) / 2;
          d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${cy.toFixed(1)}, ${x2.toFixed(1)} ${cy.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          midX = (x1 + x2) / 2;
          midY = cy;
        } else {
          x1 = r1.right - cRect.left;
          y1 = r1.top - cRect.top + r1.height / 2;
          x2 = r2.right - cRect.left;
          y2 = r2.top - cRect.top + r2.height / 2;
          const bulge = Math.max(x1, x2) + 26;
          d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${bulge.toFixed(1)} ${y1.toFixed(1)}, ${bulge.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
          midX = bulge - 4;
          midY = (y1 + y2) / 2;
        }
      } else {
        x1 = r1.right - cRect.left;
        y1 = r1.top - cRect.top + r1.height / 2;
        x2 = r2.left - cRect.left;
        y2 = r2.top - cRect.top + r2.height / 2;
        const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
        d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
        midX = (x1 + x2) / 2;
        midY = (y1 + y2) / 2;
      }

      const severity = worseSeverity(fromNode.status, toNode.status);
      computed.push({
        id: edge.id,
        d,
        midX,
        midY,
        from: edge.from,
        to: edge.to,
        kind: edge.kind || "primary",
        severity,
        label: edge.label,
      });
    }

    setSvgSize({ w: Math.round(cRect.width), h: Math.round(cRect.height) });
    setEdgePaths(computed);
  }, [edges, nodeMap]);

  useLayoutEffect(() => {
    computeEdges();
    const raf = window.requestAnimationFrame(() => computeEdges());
    return () => window.cancelAnimationFrame(raf);
  }, [computeEdges]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => computeEdges());
    ro.observe(canvas);
    window.addEventListener("resize", computeEdges);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", computeEdges);
    };
  }, [computeEdges]);

  const matchingFindings = useMemo<DiagnosticFinding[]>(() => {
    if (!activeNode) return [];
    const kws = activeNode.matchKeywords;
    return report.findings.filter((f) => {
      const hay = `${f.id} ${f.component} ${f.title} ${f.summary}`.toLowerCase();
      return kws.some((k) => hay.includes(k));
    });
  }, [activeNode, report.findings]);

  const matchingLogs = useMemo<HealthLogEntry[]>(() => {
    if (!activeNode) return [];
    const kws = activeNode.matchKeywords;
    return report.logs
      .filter((l) => {
        const hay = `${l.source} ${l.code} ${l.message}`.toLowerCase();
        return kws.some((k) => hay.includes(k));
      })
      .slice(0, 6);
  }, [activeNode, report.logs]);

  const layerOrder: NodeLayer[] = ["sources", "ingestion", "queues", "ai", "serving"];
  const focusNodeId = hoveredNodeId || selectedNodeId;

  return (
    <div className="space-y-6">
      {/* Main Interactive Architecture Flowchart Card */}
              <section className="bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#232329] shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E3E8F1,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)] overflow-hidden">
        {/* Header + Semantic Status Legend & Filter */}
        <div className="px-6 py-5 border-b border-[#EEF0F4] dark:border-[#212127] flex flex-wrap items-center justify-between gap-4 bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
              End-to-End Pipeline Topology
            </p>
            <h2 className="text-[18px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
              Live System Architecture Flowchart
            </h2>
            <p className="text-[12px] text-[#5B6472] dark:text-zinc-400 mt-0.5">
              Click any node to inspect telemetry, active findings, and failure chains. Hover highlights connected paths.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 tnum" role="group" aria-label="Filter flowchart by health status">
            <button
              type="button"
              onClick={() => setStatusFilter("all")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11.5px] font-semibold cursor-pointer transition-all ${
                statusFilter === "all"
                  ? "bg-[#111827] dark:bg-[#2F65D9] text-white border-[#111827] dark:border-[#4F86F7]"
                  : "bg-white dark:bg-[#16161B] text-[#475569] dark:text-zinc-300 border-[#DCE2EC] dark:border-[#27272E] hover:border-[#94A3B8] dark:hover:border-[#4B6184]"
              }`}
            >
              All ({counts.total})
            </button>
            {(["healthy", "warning", "critical"] as const).map((sev) => {
              const st = STATUS_STYLE[sev];
              const count = counts[sev];
              const active = statusFilter === sev;
              return (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setStatusFilter((prev) => (prev === sev ? "all" : sev))}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11.5px] font-semibold cursor-pointer transition-all ${
                    active ? `${st.pill} ring-2 ring-offset-1 ring-current/25 dark:ring-offset-[#121216]` : "bg-white dark:bg-[#16161B] text-[#334155] dark:text-zinc-200 border-[#DCE2EC] dark:border-[#27272E] hover:bg-[#FAFBFD] dark:hover:bg-[#1C283E]"
                  }`}
                >
                  <span
                    className={`text-[10px] leading-none ${
                      sev === "healthy" ? "text-[#18794E]" : sev === "warning" ? "text-[#D97706]" : "text-[#C0362C]"
                    }`}
                    aria-hidden="true"
                  >
                    {st.symbol}
                  </span>
                  <span>
                    {st.label} ({count})
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable 5-Stage Flowchart Canvas */}
        <div className="overflow-x-auto bg-[#F8FAFD] dark:bg-[#0D0D10]">
          <div
            ref={canvasRef}
            className="relative min-w-[1260px] p-6 sm:p-7 pr-12 sm:pr-14"
          >
            {/* Dynamic SVG Flow Connectors Layer */}
            <svg
              width={svgSize.w}
              height={svgSize.h}
              viewBox={`0 0 ${svgSize.w} ${svgSize.h}`}
              className="pointer-events-none absolute inset-0 z-0 overflow-visible"
              aria-hidden="true"
            >
              <defs>
                <marker id="arrow-healthy" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#18794E" fillOpacity="0.72" />
                </marker>
                <marker id="arrow-warning" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#D97706" />
                </marker>
                <marker id="arrow-critical" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#C0362C" />
                </marker>
              </defs>

              {edgePaths.map((edge) => {
                const isConnected = focusNodeId === edge.from || focusNodeId === edge.to;
                const matchesFilter =
                  statusFilter === "all" ||
                  nodeMap.get(edge.from)?.status === statusFilter ||
                  nodeMap.get(edge.to)?.status === statusFilter;

                const stroke = STATUS_STYLE[edge.severity].edgeStroke;
                const opacity = !matchesFilter ? 0.14 : isConnected ? 0.92 : edge.kind === "primary" ? 0.36 : 0.28;
                const strokeWidth = isConnected ? 2.2 : edge.kind === "primary" ? 1.6 : 1.3;
                const markerEnd = `url(#arrow-${edge.severity})`;

                return (
                  <g key={edge.id}>
                    {/* Base Track */}
                    <path
                      d={edge.d}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity={opacity}
                      strokeWidth={strokeWidth}
                      strokeDasharray={edge.kind !== "primary" ? "5 4" : undefined}
                      markerEnd={markerEnd}
                      className="transition-opacity duration-150"
                    />
                    {/* Animated Stream Overlay on Healthy/Warning Primary Flows */}
                    {edge.kind === "primary" && matchesFilter && edge.severity !== "critical" && (
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={edge.severity === "warning" ? "#F59E0B" : "#2F65D9"}
                        strokeOpacity={isConnected ? 0.85 : 0.45}
                        strokeWidth={isConnected ? 2 : 1.4}
                        strokeDasharray="6 14"
                        className="health-flow-edge-active"
                      />
                    )}
                    {/* Edge Label on Failover / Fallback Paths */}
                    {edge.label && (isConnected || edge.severity !== "healthy") && (
                      <g transform={`translate(${edge.midX}, ${edge.midY - 7})`}>
                        <rect
                          x="-24"
                          y="-8"
                          width="48"
                          height="15"
                          rx="7"
                          fill="var(--ap-paper)"
                          stroke="var(--ap-border)"
                          strokeWidth="1"
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize="9"
                          fontWeight="600"
                          fill="var(--ap-muted)"
                        >
                          {edge.label}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* 5 Columns Grid */}
            <div className="relative z-10 grid grid-cols-5 gap-6 items-start">
              {layerOrder.map((layer) => {
                const layerMeta = LAYER_META[layer];
                const layerNodes = nodes.filter((n) => n.layer === layer);
                return (
                  <div key={layer} className="space-y-3.5">
                    {/* Column Header */}
                    <div className="px-2.5 py-2 rounded-xl bg-white/90 dark:bg-[#16161B]/90 border border-[#E2E7F0] dark:border-[#25252C] shadow-[inset_0_1px_0_#FFFFFF] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold tracking-[0.1em] uppercase text-[#2F65D9] dark:text-[#7AA4FF] tnum">
                          Stage {layerMeta.step}
                        </span>
                        <span className="text-[10px] font-medium text-[#838C9B] dark:text-zinc-400 tnum">
                          {layerNodes.length} node{layerNodes.length === 1 ? "" : "s"}
                        </span>
                      </div>
                      <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">{layerMeta.title}</p>
                      <p className="text-[10.5px] text-[#64748B] dark:text-zinc-400">{layerMeta.subtitle}</p>
                    </div>

                    {/* Layer Nodes Stack */}
                    <div className={`space-y-3 ${layer === "queues" ? "pl-3" : ""}`}>
                      {layerNodes.map((node) => {
                        const st = STATUS_STYLE[node.status];
                        const isSelected = activeNode?.id === node.id;
                        const isDimmed = statusFilter !== "all" && node.status !== statusFilter;
                        const isQueue = node.id.startsWith("queue-");

                        return (
                          <button
                            key={node.id}
                            ref={(el) => {
                              nodeRefs.current[node.id] = el;
                            }}
                            type="button"
                            onClick={() => setSelectedNodeId(node.id)}
                            onMouseEnter={() => setHoveredNodeId(node.id)}
                            onMouseLeave={() => setHoveredNodeId(null)}
                            className={`relative w-full text-left rounded-xl border bg-white dark:bg-[#141419] overflow-hidden transition-all duration-150 cursor-pointer shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_18px_-14px_rgba(15,23,42,0.14)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_2.5px_0_#050507,0_8px_18px_-14px_rgba(0,0,0,0.55)] hover:-translate-y-0.5 ${
                              isQueue ? "px-2.5 py-2.5" : "px-3 py-3"
                            } ${st.cardBorder} ${
                              isSelected ? "ring-2 ring-[#2F65D9] dark:ring-[#4F86F7] ring-offset-2 ring-offset-[#F8FAFD] dark:ring-offset-[#0D0D10]" : ""
                            } ${isDimmed ? "opacity-35" : "opacity-100"}`}
                          >
                            {/* Left / Top Status Rail */}
                            <span
                              aria-hidden="true"
                              className={`absolute left-0 top-0 bottom-0 w-1 ${st.topRail}`}
                            />

                            <div className="pl-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {node.iconPlatform && (
                                    <PlatformIcon platform={node.iconPlatform} size="xs" shape="rounded" />
                                  )}
                                  <span className="text-[12px] font-bold text-[#111827] dark:text-zinc-100 leading-tight">
                                    {node.title}
                                  </span>
                                </div>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[9px] font-bold shrink-0 ${st.pill}`}
                                >
                                  <span aria-hidden="true" className="text-[8px] leading-none">
                                    {st.symbol}
                                  </span>
                                  {st.label}
                                </span>
                              </div>

                              <p className="text-[10.5px] text-[#64748B] dark:text-zinc-400 truncate mt-0.5">
                                {node.subtitle}
                              </p>

                              <div className="mt-2 pt-1.5 border-t border-[#F1F4F9] dark:border-[#212127] flex items-center justify-between gap-2 text-[10.5px] tnum">
                                <span className="font-bold text-[#111827] dark:text-zinc-100 truncate">
                                  {node.primaryMetric}
                                </span>
                                <span className="text-[#64748B] dark:text-zinc-400 truncate text-right">
                                  {node.secondaryMetric}
                                </span>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Live Selected Node Inspector Panel */}
      {activeNode && (
        <section
          aria-label="Selected component diagnostics"
          className="bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#232329] p-6 sm:p-7 shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E3E8F1,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#EEF0F4] dark:border-[#212127]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#2F65D9] dark:text-[#7AA4FF]">
                  Stage {LAYER_META[activeNode.layer].step} · {LAYER_META[activeNode.layer].title}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-bold ${
                    STATUS_STYLE[activeNode.status].pill
                  }`}
                >
                  <span aria-hidden="true" className="text-[9px]">
                    {STATUS_STYLE[activeNode.status].symbol}
                  </span>
                  {STATUS_STYLE[activeNode.status].label}
                </span>
              </div>
              <h3 className="text-[20px] font-bold text-[#111827] dark:text-zinc-100 mt-1 flex items-center gap-2">
                {activeNode.iconPlatform && (
                  <PlatformIcon platform={activeNode.iconPlatform} size="sm" shape="rounded" />
                )}
                <span>{activeNode.title}</span>
                <span className="text-[13px] font-medium text-[#64748B] dark:text-zinc-400">({activeNode.subtitle})</span>
              </h3>
              <p className="text-[13px] text-[#334155] dark:text-zinc-300 mt-1.5 leading-relaxed max-w-3xl">
                {activeNode.statusReason}
              </p>
            </div>

            <div className="flex flex-wrap gap-2 tnum">
              {activeNode.metrics.map((m) => (
                <div
                  key={m.label}
                  className="rounded-xl border border-[#E2E7F0] dark:border-[#24242B] bg-[#FAFBFD] dark:bg-[#16161B] px-3.5 py-2 min-w-[115px]"
                >
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-[#838C9B] dark:text-zinc-400">
                    {m.label}
                  </p>
                  <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">{m.value}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-5 grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Related Findings */}
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400 mb-2.5">
                Component Findings ({matchingFindings.length})
              </p>
              {matchingFindings.length === 0 ? (
                <div className="rounded-xl border border-[#E6EBF3] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#141419] px-4 py-3 text-[12.5px] text-[#5B6472] dark:text-zinc-400">
                  No active diagnostic alerts matched for {activeNode.title}.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {matchingFindings.map((f) => {
                    const fStyle = STATUS_STYLE[f.severity];
                    return (
                      <div
                        key={f.id}
                        className="rounded-xl border border-[#E2E7F0] dark:border-[#24242B] bg-[#FAFBFD] dark:bg-[#141419] p-3.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-bold text-[#111827] dark:text-zinc-100">{f.title}</span>
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${fStyle.pill}`}>
                            {fStyle.label}
                          </span>
                        </div>
                        <p className="text-[12px] text-[#475569] dark:text-zinc-300">{f.summary}</p>
                        <p className="text-[11px] text-[#2F65D9] dark:text-[#7AA4FF] font-medium pt-0.5">
                          Action: {f.recommendation}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Related Recent Logs */}
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400 mb-2.5">
                Related Recent Events ({matchingLogs.length})
              </p>
              {matchingLogs.length === 0 ? (
                <div className="rounded-xl border border-[#E6EBF3] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#141419] px-4 py-3 text-[12.5px] text-[#5B6472] dark:text-zinc-400">
                  No recent error/warning logs recorded for {activeNode.title}.
                </div>
              ) : (
                <div className="space-y-2">
                  {matchingLogs.map((log, i) => (
                    <div
                      key={`${log.ts}-${i}`}
                      className="rounded-xl border border-[#E2E7F0] dark:border-[#24242B] bg-[#FAFBFD] dark:bg-[#141419] px-3.5 py-2.5 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-2 text-[#64748B] dark:text-zinc-400 tnum">
                        <span className="font-mono font-semibold text-[#111827] dark:text-zinc-100">{log.code}</span>
                        <span>{log.source}</span>
                      </div>
                      <p className="text-[#334155] dark:text-zinc-300 mt-1 line-clamp-2">{log.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

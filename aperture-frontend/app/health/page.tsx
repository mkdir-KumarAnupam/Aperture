"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { InteractiveDotGrid } from "@/components/InteractiveDotGrid";
import { NavBar } from "@/components/NavBar";
import { PlatformIcon } from "@/components/trends/PlatformIcon";
import { SlantedSignalBadge } from "@/components/ui/SlantedSignalBadge";
import { seamlessWavePath } from "@/lib/core-data";

const SystemArchitectureFlow = dynamic(
  () => import("@/components/health/SystemArchitectureFlow").then((m) => m.SystemArchitectureFlow),
  {
    ssr: false,
    loading: () => (
      <div className="bg-white rounded-2xl border border-[#DFE4EE] p-10 text-center text-[13px] text-[#5B6472]">
        Loading architecture diagram...
      </div>
    ),
  }
);
import type {
  HealthLogEntry,
  HealthSeverity,
  SystemHealthReport,
  ThroughputPoint,
} from "@/lib/health-service";

const WAVE_PRIMARY = [52, 28, 60, 24, 48, 32, 56, 26, 52];
const POLL_INTERVAL_SEC = 60;

// Subtle, strictly non-glow physical 3D surfaces
const SLAB_3D =
  "bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#232329] shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E3E8F1,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)]";

const TILE_3D =
  "rounded-xl border border-[#E2E7F0] dark:border-[#232329] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E5EAF3,0_8px_16px_-12px_rgba(15,23,42,0.10)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2.5px_0_#050507,0_8px_16px_-12px_rgba(0,0,0,0.55)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6] dark:hover:border-[#364866] hover:shadow-[inset_0_1px_0_#FFFFFF,0_4px_0_#DCE3EE,0_12px_20px_-12px_rgba(15,23,42,0.12)] dark:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_4px_0_#050507,0_12px_20px_-12px_rgba(0,0,0,0.65)]";

type AttentionLevel = "none" | "warning" | "critical";

function maxAttention(a: AttentionLevel, b: AttentionLevel): AttentionLevel {
  if (a === "critical" || b === "critical") return "critical";
  if (a === "warning" || b === "warning") return "warning";
  return "none";
}

function slabSurface(attn: AttentionLevel = "none"): string {
  if (attn === "critical") {
    return "bg-white dark:bg-[#121216] rounded-2xl border border-[#B8CEF5] dark:border-[#4167B0] shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E0E6F2,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)]";
  }
  if (attn === "warning") {
    return "bg-white dark:bg-[#121216] rounded-2xl border border-[#CFDDF5] dark:border-[#31497E] shadow-[inset_0_1.5px_0_#FFFFFF,0_3px_0_#E2E8F2,0_16px_30px_-18px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_30px_-18px_rgba(0,0,0,0.6)]";
  }
  return SLAB_3D;
}

function tileSurface(attn: AttentionLevel = "none"): string {
  if (attn === "critical") {
    return "rounded-xl border border-[#B8CEF5] dark:border-[#4167B0] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E2E8F3,0_8px_16px_-12px_rgba(15,23,42,0.10)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2.5px_0_#050507,0_8px_16px_-12px_rgba(0,0,0,0.55)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#9DBDF3] dark:hover:border-[#4F86F7]";
  }
  if (attn === "warning") {
    return "rounded-xl border border-[#CFDDF5] dark:border-[#31497E] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E4E9F3,0_8px_16px_-12px_rgba(15,23,42,0.10)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2.5px_0_#050507,0_8px_16px_-12px_rgba(0,0,0,0.55)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#B8CEF5] dark:hover:border-[#4F86F7]";
  }
  return TILE_3D;
}

const ATTN_PILL: Record<Exclude<AttentionLevel, "none">, string> = {
  warning: "bg-[#F5F7FA] dark:bg-[#1A1A20] text-[#3B5998] dark:text-[#7AA4FF] border-[#D4E0F4] dark:border-[#31497E]",
  critical: "bg-[#F2F6FC] dark:bg-[#1B253B] text-[#2F65D9] dark:text-[#90B4FF] border-[#BFD3F5] dark:border-[#4167B0]",
};

interface MetricDoc {
  title: string;
  what: string;
  matters: string;
  idealRange: string;
  elevatedRange: string;
}

const METRIC_DOCS: Record<string, MetricDoc> = {
  score: {
    title: "Pipeline Health Score",
    what: "Weighted 0–100 composite score across PostgreSQL, Redis, scraper feeds, BullMQ queues, and LLM quota headroom.",
    matters: "Drops quickly whenever a core database, cache, or platform scraper stops delivering fresh data.",
    idealRange: "90 – 100",
    elevatedRange: "70 – 89 elevated · < 70 critical",
  },
  syncStrip: {
    title: "Live Sync & Probe Timings",
    what: "Shows age of the newest persisted snapshot, estimated next 9-minute cycle countdown, Redis SWR lag, and last probe time.",
    matters: "Reveals immediately whether end-users are seeing fresh trends or cached older state.",
    idealRange: "Snap ≤ 12m · SWR lag ≤ 120s",
    elevatedRange: "Snap 12 – 25m or lag > 120s · > 25m critical",
  },
  throughput: {
    title: "Ingestion Throughput",
    what: "Events ingested per hour across X, Reddit, and Telegram plus average events collected per pipeline run.",
    matters: "A sharp drop signals collector failures, upstream blocks, or stalled worker queues before trends go stale.",
    idealRange: "> 0 ev/hr · < 15% empty runs",
    elevatedRange: "15 – 39% empty · 0 ev/hr or ≥ 40% critical",
  },
  scrapeP95: {
    title: "Scrape p95 Latency",
    what: "95th-percentile time spent collecting raw posts across social feeds per cycle, alongside average scrape time.",
    matters: "Rising scrape p95 points to rate-limit backoffs, Playwright stalls, or slow upstream APIs eating cycle budget.",
    idealRange: "< 30s per cycle",
    elevatedRange: "30s – 59s elevated · ≥ 60s critical",
  },
  persistP95: {
    title: "Persist p95 Latency",
    what: "95th-percentile lag between scrape completion and Neon PostgreSQL snapshot commit.",
    matters: "High persist lag means LLM classification, clustering, or DB writes are queuing behind schedule.",
    idealRange: "< 10s end-to-end",
    elevatedRange: "10s – 19s elevated · ≥ 20s critical",
  },
  redisKpi: {
    title: "Redis Cache Hit Ratio",
    what: "Percentage of Redis keyspace lookups served from memory without missing, plus live commands per second.",
    matters: "Low hit ratio forces repeat Neon DB queries and slows API responses; evictions show memory pressure.",
    idealRange: "Hit ≥ 70% · 0 evictions",
    elevatedRange: "Hit < 70% or 1–50 evict · > 50 evict critical",
  },
  neonRtt: {
    title: "Neon PostgreSQL RTT",
    what: "Direct round-trip ping latency to Neon PostgreSQL and idle/total connections in the Next.js pg pool.",
    matters: "High RTT slows every page render; zero idle connections risks request timeouts during traffic spikes.",
    idealRange: "< 350ms · 0 pool waiting",
    elevatedRange: "350 – 799ms or pool wait · ≥ 800ms critical",
  },
  runtimeHeap: {
    title: "Next.js Runtime Heap",
    what: "Active Node.js V8 heap used, total process RSS memory, and web server uptime.",
    matters: "Sustained heap growth near limits or frequent restarts point to memory leaks or OOM pressure.",
    idealRange: "RSS < 1000 MB · Heap < 92%",
    elevatedRange: "RSS 1000 – 1399 MB · ≥ 1400 MB critical",
  },
  neonHealth: {
    title: "Neon PostgreSQL & Table Volume",
    what: "Row counts across core Neon tables alongside shared buffer hit ratio, DB size, commit rate, dead tuples, and deadlocks.",
    matters: "Sub-95% buffer hit causes cold disk reads; rising deadlocks or dead tuples indicate write contention or bloat.",
    idealRange: "Buffer ≥ 95% · Commit ≥ 95% · 0 locks · Dead ≤ 10k",
    elevatedRange: "Buffer 85–94% or locks > 0 · Buffer < 85% / Dead > 50k critical",
  },
  redisHealth: {
    title: "Redis Cache & Footprint",
    what: "Keyspace hits vs misses, evicted and expired key counts, active keys, SWR lag, memory used, and fragmentation ratio.",
    matters: "Any non-zero eviction means hot cache entries are dropped; high fragmentation wastes container RAM.",
    idealRange: "Hit ≥ 70% · 0 evict · Frag ≤ 1.8x",
    elevatedRange: "Hit < 70% or 1–50 evict or Frag > 1.8x · > 50 evict critical",
  },
  chartPane: {
    title: "Ingestion, Scrapings & Sync Health",
    what: "Historical collection runs plotting platform events, latency, and volume plus overall usable feed %, empty runs, and sync cadence.",
    matters: "Shows immediately whether throughput dips stem from one feed, slow scrapes, or delayed DB persistence.",
    idealRange: "≥ 88% usable feeds · Snap ≤ 11m",
    elevatedRange: "60 – 87% usable or Snap 11–20m · < 60% / > 20m critical",
  },
  platformX: {
    title: "X (Twitter) Collector",
    what: "Recent run success rate, total events captured, failure count, and estimated 429 rate-limit probability for X.",
    matters: "X cookie expiry or GraphQL rate limits fail silently without trend impact alerts unless tracked here.",
    idealRange: "≥ 85% ok · Risk < 30%",
    elevatedRange: "50 – 84% ok or Risk 30–69% · < 50% ok critical",
  },
  platformReddit: {
    title: "Reddit Collector",
    what: "Recent run success rate, post volume, errors, and rate-limit risk across monitored Indian subreddits.",
    matters: "Reddit supplies dense discussion threads and early signals; HTTP 429s or JSON blocks cut coverage quickly.",
    idealRange: "≥ 85% ok · Risk < 30%",
    elevatedRange: "50 – 84% ok or Risk 30–69% · < 50% ok critical",
  },
  platformTelegram: {
    title: "Telegram Collector",
    what: "Recent channel polling success rate, message throughput, errors, and flood-wait risk across tracked Telegram channels.",
    matters: "Telegram surfaces breaking hyper-local chatter before mainstream feeds pick it up.",
    idealRange: "≥ 85% ok · Risk < 30%",
    elevatedRange: "50 – 84% ok or Risk 30–69% · < 50% ok critical",
  },
  platformYoutube: {
    title: "YouTube Comments Collector",
    what: "Video search and comment thread extraction success rate, throughput, and quota health across Indian YouTube videos.",
    matters: "Captures vernacular, creator, and mainstream audience discussions on topics where X is throttled.",
    idealRange: "≥ 85% ok · Risk < 30%",
    elevatedRange: "50 – 84% ok or Risk 30–69% · < 50% ok critical",
  },
  topologyPane: {
    title: "Subsystem Nodes & BullMQ Queues",
    what: "Live probe status/latency of core services (Nodes tab) and active, waiting, or failed job counts with execution timings (Queues tab).",
    matters: "Backing-up waiting jobs or failed queue items show exactly which stage in the async pipeline is jammed.",
    idealRange: "All nodes healthy · Wait ≤ 25 · 0 failed",
    elevatedRange: "Node warning or Wait > 25 · Node down / Failed > 0 critical",
  },
  aiQuotas: {
    title: "AI Quotas & Key Rotation",
    what: "Call count, token consumption, active vs cooling API keys, and 429 rate-limit probability per LLM provider pool.",
    matters: "If primary Gemini keys all cool simultaneously, classification degrades onto slower fallback models or drops summaries.",
    idealRange: "0 cooling keys · Risk < 30%",
    elevatedRange: "1+ cooling key or Risk 30–69% · Pool exhausted critical",
  },
  diagnosticsPane: {
    title: "Logs & Automated Findings",
    what: "Deduplicated incident log stream (`Grouped` / `Stream`) paired with automated rule-based health findings (`Findings` tab).",
    matters: "Collapses noisy repeated cooldowns while surfacing active root causes and concrete next steps.",
    idealRange: "0 active findings · 0 error events",
    elevatedRange: "Warning finding or error logs · Critical finding action required",
  },
  producerEngine: {
    title: "Stream Producer (producer.js)",
    what: "Polls the Upstash Redis stream (`scrape:events`), validates canonical v1.0.0 payloads, and dispatches BullMQ flow trees.",
    matters: "Measures stream-to-BullMQ handoff lag, poll latency, reclaims, and schema rejections before workers ever see jobs.",
    idealRange: "HB ≤ 60s · 0 poll/schema errs · Lag < 5s",
    elevatedRange: "HB 61 – 180s or failed polls · HB > 180s critical",
  },
  workerEngine: {
    title: "BullMQ Workers (worker.js)",
    what: "Processes queued Sentiment, Demographic, Trend, Network, and Database jobs with per-queue concurrency and heartbeats.",
    matters: "Reveals queue bottlenecks, job execution/wait latency, stalls, and failure rates across all 5 ingestion stages.",
    idealRange: "HB ≤ 65s · ≥ 90% ok · 0 stalls",
    elevatedRange: "HB 66 – 180s or stalls > 0 · HB > 180s critical",
  },
};

const InfoPopoverContext = createContext<{
  openId: string | null;
  setOpenId: React.Dispatch<React.SetStateAction<string | null>>;
}>({
  openId: null,
  setOpenId: () => {},
});

function EngravedInfo({
  id,
  doc,
  align = "left",
  attention = "none",
  attentionNote,
}: {
  id: string;
  doc: MetricDoc;
  align?: "left" | "right";
  attention?: AttentionLevel;
  attentionNote?: string | null;
}) {
  const { openId, setOpenId } = useContext(InfoPopoverContext);
  const isOpen = openId === id;

  const buttonTone = isOpen
    ? "bg-[#E6EEFC] border-[#9BB5E8] text-[#2F65D9]"
    : attention !== "none"
      ? "bg-[#EEF2F7] dark:bg-[#1A1A20] border-[#C5D5F0] dark:border-[#3A5A9E] text-[#4E6B9E] dark:text-[#7AA4FF] hover:text-[#2F65D9] hover:border-[#ABC2EC] hover:bg-[#E7EEF9] dark:hover:bg-[#1E2E4A]"
      : "bg-[#EEF2F7] dark:bg-[#19191F] border-[#D3DCE8] dark:border-[#2C2C34] text-[#64748B] dark:text-zinc-400 hover:text-[#1E3A8A] dark:hover:text-[#7AA4FF] hover:border-[#B6C5DF] dark:hover:border-[#4B6184] hover:bg-[#E7EEF9] dark:hover:bg-[#1E2B42]";

  return (
    <span
      data-info-popover-root
      className={`relative inline-flex items-center align-middle ${isOpen ? "z-50" : ""}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={`About ${doc.title}`}
        aria-expanded={isOpen}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpenId((prev) => (prev === id ? null : id));
        }}
        className={`w-[15px] h-[15px] rounded-full border inline-flex items-center justify-center font-serif italic font-bold text-[9.5px] leading-none select-none cursor-pointer transition-colors shadow-[inset_0_1px_1.5px_rgba(15,23,42,0.11),0_1px_0_#FFFFFF] dark:shadow-[inset_0_1px_1.5px_rgba(0,0,0,0.45),0_1px_0_rgba(255,255,255,0.06)] ${buttonTone}`}
      >
        i
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label={doc.title}
          className={`absolute top-full mt-2 w-64 sm:w-72 rounded-xl border border-[#CFD8E6] dark:border-[#282830] bg-white dark:bg-[#141419] p-3.5 text-left z-50 shadow-[inset_0_1px_0_#FFFFFF,0_4px_0_#DCE3F0,0_18px_36px_-12px_rgba(15,23,42,0.22)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_4px_0_#050507,0_18px_36px_-12px_rgba(0,0,0,0.75)] normal-case tracking-normal font-normal ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          <div className="flex items-start justify-between gap-2 mb-1.5">
            <p className="text-[12.5px] font-bold text-[#111827] dark:text-zinc-100 leading-snug">{doc.title}</p>
            {attention !== "none" && (
              <span className={`px-1.5 py-0.5 rounded-full border text-[9.5px] font-semibold shrink-0 ${ATTN_PILL[attention]}`}>
                {attention === "critical" ? "Action" : "Watch"}
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-[#334155] dark:text-zinc-300 leading-relaxed">{doc.what}</p>
          <p className="mt-1.5 pt-1.5 border-t border-[#F0F3F8] dark:border-[#212127] text-[11px] text-[#64748B] dark:text-zinc-400 leading-relaxed">
            <strong className="font-semibold text-[#111827] dark:text-zinc-100">Why it matters:</strong> {doc.matters}
          </p>
          <div className="mt-2 rounded-lg border border-[#EAEFF6] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#0E0E12] px-2.5 py-1.5 space-y-0.5 text-[10.5px] tnum">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-[#18794E] dark:text-emerald-400 shrink-0">Ideal</span>
              <span className="text-[#111827] dark:text-zinc-100 font-medium text-right">{doc.idealRange}</span>
            </div>
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-[#64748B] dark:text-zinc-400 shrink-0">Elevated / Crit</span>
              <span className="text-[#475569] dark:text-zinc-300 text-right">{doc.elevatedRange}</span>
            </div>
          </div>
          {attention !== "none" && attentionNote && (
            <p className="mt-2 rounded-lg border border-[#CADAF7] dark:border-[#3A5A9E] bg-[#F5F8FF] dark:bg-[#1B253B] px-2.5 py-1.5 text-[11px] font-medium leading-snug text-[#1E40AF] dark:text-[#90B4FF]">
              {attentionNote}
            </p>
          )}
        </div>
      )}
    </span>
  );
}

const PILL_BADGE: Record<HealthSeverity, string> = {
  healthy: "bg-[#ECFDF5] dark:bg-emerald-950/55 text-[#18794E] dark:text-emerald-300 border-[#BBF7D0] dark:border-emerald-500/40",
  warning: "bg-[#F4F6F9] dark:bg-[#1A1A20] text-[#334155] dark:text-zinc-300 border-[#DCE2EC] dark:border-[#282830]",
  critical: "bg-[#FEF2F2] dark:bg-rose-950/55 text-[#C0362C] dark:text-rose-300 border-[#FECACA] dark:border-rose-500/45",
};

const STATUS_DOT: Record<HealthSeverity, string> = {
  healthy: "bg-[#2F65D9]",
  warning: "bg-[#64748B]",
  critical: "bg-[#C0362C]",
};

const STATUS_LABEL: Record<HealthSeverity, string> = {
  healthy: "Nominal",
  warning: "Degraded",
  critical: "Attention",
};

const PLATFORM_COLOR: Record<string, string> = {
  X: "var(--chart-x-stroke)",
  Reddit: "#FF4500",
  Telegram: "#0088CC",
  YouTube: "#FF0000",
};

type ChartMode = "throughput" | "latency" | "volume";
type PlatformFilter = "all" | "X" | "Reddit" | "Telegram" | "YouTube";

function riskColor(pct: number): string {
  if (pct >= 70) return "#C0362C";
  if (pct >= 30) return "#475569";
  return "#2F65D9";
}

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function fmtDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return n.toLocaleString();
}

function cleanErrorSummary(raw: string): string {
  let trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const msg = parsed?.error?.message || parsed?.message;
      if (typeof msg === "string" && msg.trim()) {
        trimmed = msg.replace(/\s+/g, " ").trim();
      }
    } catch {
      // fall through
    }
  }
  return trimmed
    .replace(/Connection[eE]rror/g, "Connection error")
    .replace(/Timeout[eE]rror/g, "Timeout error")
    .replace(/Reached the max retries per request limit \(which is \d+\)\.\s*Refer to "maxRetriesPerRequest" option for details\.?/i, "Upstash Redis transient connection retry limit reached");
}

interface HumanizedLog {
  headline: string;
  tag: string;
  groupKey: string;
  rawText: string;
}

function humanizeLog(entry: HealthLogEntry): HumanizedLog {
  const cleaned = cleanErrorSummary(entry.message);
  const jsonStart = cleaned.indexOf("{");
  let extractedJsonMsg: string | null = null;
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart));
      const msg = parsed?.error?.message || parsed?.message || parsed?.detail;
      if (typeof msg === "string" && msg.trim()) {
        extractedJsonMsg = msg.replace(/\s+/g, " ").trim();
      }
    } catch {
      // ignore partial JSON
    }
  }

  let headline = extractedJsonMsg || cleaned;

  if (/Status\s*429/i.test(cleaned) || entry.code.includes("429")) {
    const providerHint = /decision/i.test(entry.code)
      ? "Gemini Decision"
      : /groq/i.test(cleaned)
        ? "Groq"
        : /gemini/i.test(cleaned) || /text/i.test(entry.code)
          ? "Gemini Text"
          : entry.source;
    const retryMatch = cleaned.match(/retry(?:\s*after|in)?[:\s]+([\d.]+\s*[smh]?)/i);
    if (extractedJsonMsg) {
      headline = `${providerHint} rate limited (429) — ${extractedJsonMsg}`;
    } else if (retryMatch) {
      headline = `${providerHint} hit upstream HTTP 429 quota limit (cooldown ~${retryMatch[1]})`;
    } else {
      headline = `${providerHint} hit upstream HTTP 429 rate limit — key shifted to cooldown`;
    }
  } else if (/^429 API error occurred/i.test(cleaned)) {
    headline = `${entry.source} upstream rate limit (HTTP 429) — automatic key cooldown active`;
  }

  // Format crisp short tag from code (e.g. DECISION_429_COOLDOWN -> Decision 429)
  const rawTagCode = entry.code
    .replace(/_COOLDOWN$/i, "")
    .replace(/CONNECTIONERROR/i, "CONNECTION_ERROR")
    .replace(/TIMEOUTERROR/i, "TIMEOUT_ERROR");
  const tag = rawTagCode
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());

  const normalized = headline.toLowerCase().replace(/\d+([smh]|ms)?/g, "#").slice(0, 100);
  return {
    headline,
    tag,
    groupKey: `${entry.level}::${entry.code}::${entry.source}::${normalized}`,
    rawText: cleaned,
  };
}

interface GroupedLogEntry {
  key: string;
  latest: HealthLogEntry;
  human: HumanizedLog;
  count: number;
  firstTs: string;
  lastTs: string;
  entries: HealthLogEntry[];
}

function useAnimatedNumber(target: number | null, durationMs = 650): number {
  const [val, setVal] = useState<number>(target ?? 0);
  const prevRef = useRef<number>(target ?? 0);

  useEffect(() => {
    if (target === null) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced) {
      prevRef.current = target;
      setVal(target);
      return;
    }
    const startVal = prevRef.current;
    const diff = target - startVal;
    if (diff === 0) return;

    const startAt = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - startAt) / durationMs);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(startVal + diff * eased));
      if (p < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  return val;
}

function buildSmoothSpline(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  let d = `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const midX = (p0.x + p1.x) / 2;
    d += ` C${midX.toFixed(1)},${p0.y.toFixed(1)} ${midX.toFixed(1)},${p1.y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  }
  return d;
}

function MiniRiskArc({ pct, color }: { pct: number; color: string }) {
  const c = 31.4;
  const offset = Number((c * (1 - Math.max(0, Math.min(100, pct)) / 100)).toFixed(2));
  return (
    <svg className="w-3.5 h-3.5 -rotate-90 shrink-0" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5" fill="none" stroke="var(--donut-track)" strokeWidth="2" />
      <circle
        cx="7"
        cy="7"
        r="5"
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        className="transition-all duration-700 ease-out"
      />
    </svg>
  );
}

function KeyPoolLeds({ total, cooling }: { total: number; cooling: number }) {
  const count = Math.min(8, Math.max(0, total));
  const active = Math.max(0, count - cooling);
  if (count <= 1) return null;
  return (
    <div
      className="inline-flex items-center gap-1"
      title={`${active} active / ${cooling} cooling`}
      aria-label={`${active} of ${count} keys active`}
    >
      {Array.from({ length: count }).map((_, i) => {
        const isActive = i < active;
        return (
          <span
            key={i}
            className={`w-2.5 h-1.5 rounded-full transition-colors duration-300 ${
              isActive
                ? "bg-[#2F65D9] dark:bg-[#4F86F7] shadow-[inset_0_0.5px_0_rgba(255,255,255,0.45),0_1px_0_#1D48A8]"
                : "bg-[#CBD5E1] dark:bg-zinc-700"
            }`}
          />
        );
      })}
    </div>
  );
}

function PlatformMiniSpark({ values, color }: { values: number[]; color: string }) {
  const slice = values.slice(-14);
  if (slice.length === 0) return <div className="h-8 rounded-md bg-[#F5F7FA] dark:bg-[#141419]" />;
  const maxVal = Math.max(1, ...slice);
  const w = 180;
  const h = 32;
  const step = w / slice.length;
  const barW = Math.max(4, step * 0.6);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-8 overflow-visible" aria-hidden="true">
      {slice.map((val, idx) => {
        const bh = val > 0 ? Math.max(4, (val / maxVal) * (h - 3)) : 2.5;
        const x = idx * step + (step - barW) / 2;
        return (
          <rect
            key={idx}
            x={x.toFixed(1)}
            y={(h - bh).toFixed(1)}
            width={barW.toFixed(1)}
            height={bh.toFixed(1)}
            rx="1.5"
            fill={val > 0 ? color : "var(--donut-track)"}
            opacity={val > 0 ? 0.88 : 0.7}
          />
        );
      })}
    </svg>
  );
}

function MultiModeTelemetryChart({
  points,
  mode,
  platformFilter,
  p95ScrapeMs,
  p95PersistMs,
}: {
  points: ThroughputPoint[];
  mode: ChartMode;
  platformFilter: PlatformFilter;
  p95ScrapeMs: number;
  p95PersistMs: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!points || points.length === 0) {
    return (
      <div className="h-56 flex items-center justify-center text-[13px] text-[#838C9B]">
        No recent runs recorded yet.
      </div>
    );
  }

  const w = 640;
  const h = 216;
  const padL = 34;
  const padR = 14;
  const padT = 18;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const barStep = plotW / points.length;
  const barW = Math.max(7, Math.min(16, barStep * 0.56));
  const step = points.length > 1 ? plotW / (points.length - 1) : plotW;

  const activeIdx = hoverIdx !== null && points[hoverIdx] ? hoverIdx : points.length - 1;
  const activePt = points[activeIdx];

  const getFilteredEvents = (pt: ThroughputPoint) => {
    if (platformFilter === "X") return pt.xEvents;
    if (platformFilter === "Reddit") return pt.redditEvents;
    if (platformFilter === "Telegram") return pt.telegramEvents;
    if (platformFilter === "YouTube") return pt.youtubeEvents;
    return pt.totalEvents;
  };

  if (mode === "latency") {
    const maxMs = Math.max(
      1000,
      p95ScrapeMs,
      p95PersistMs,
      ...points.map((p) => Math.max(p.scrapeDurationMs, p.persistLagMs))
    );
    const scrapeCoords = points.map((pt, idx) => ({
      x: padL + idx * step,
      y: padT + plotH - (pt.scrapeDurationMs / maxMs) * plotH,
    }));
    const persistCoords = points.map((pt, idx) => ({
      x: padL + idx * step,
      y: padT + plotH - (pt.persistLagMs / maxMs) * plotH,
    }));
    const scrapeD = buildSmoothSpline(scrapeCoords);
    const persistD = buildSmoothSpline(persistCoords);
    const baseY = padT + plotH;
    const persistAreaD = `${persistD} L${persistCoords[persistCoords.length - 1].x.toFixed(1)},${baseY} L${persistCoords[0].x.toFixed(1)},${baseY} Z`;
    const p95Y = padT + plotH - (Math.max(p95ScrapeMs, p95PersistMs) / maxMs) * plotH;
    const sx = scrapeCoords[activeIdx];
    const px = persistCoords[activeIdx];

    return (
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5B6472] dark:text-zinc-400 tnum">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 rounded-full bg-[#111827] dark:bg-zinc-200" />
              Scrape <strong className="font-semibold text-[#111827] dark:text-zinc-100">{(activePt.scrapeDurationMs / 1000).toFixed(1)}s</strong>
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#2F65D9] dark:text-[#7AA4FF]">
              <span className="w-3 h-0.5 rounded-full bg-[#2F65D9] dark:bg-[#4F86F7]" />
              Persist <strong className="font-semibold">{(activePt.persistLagMs / 1000).toFixed(1)}s</strong>
            </span>
            <span className="text-[#838C9B] dark:text-zinc-400">
              p95 {(Math.max(p95ScrapeMs, p95PersistMs) / 1000).toFixed(1)}s
            </span>
          </div>
          <span className="px-2.5 py-0.5 rounded-full bg-[#F5F7FA] dark:bg-[#141419] border border-[#E2E7F0] dark:border-[#25252C] font-semibold text-[#111827] dark:text-zinc-100">
            #{activePt.seq} · {fmtTime(activePt.startedAt)}
          </span>
        </div>

        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-54 overflow-visible" onMouseLeave={() => setHoverIdx(null)}>
          <defs>
            <linearGradient id="latencyPersistFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.12" />
              <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * (1 - frac);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--chart-grid)" strokeDasharray={frac === 0 ? undefined : "3 4"} />
                <text x={padL - 6} y={y + 3.5} textAnchor="end" className="fill-[#94A3B8] dark:fill-zinc-400 text-[10px] tnum">
                  {((maxMs * frac) / 1000).toFixed(0)}s
                </text>
              </g>
            );
          })}
          <line x1={padL} y1={p95Y} x2={w - padR} y2={p95Y} stroke="#94A3B8" strokeDasharray="4 4" strokeWidth="1" />
          <path d={persistAreaD} fill="url(#latencyPersistFill)" />
          <path d={scrapeD} fill="none" stroke="var(--chart-x-stroke)" strokeWidth="2" strokeLinecap="round" />
          <path d={persistD} fill="none" stroke="var(--ap-brand)" strokeWidth="2.2" strokeLinecap="round" />
          {points.map((_, idx) => {
            const hitW = Math.max(10, plotW / points.length);
            return (
              <rect
                key={idx}
                x={padL + idx * step - hitW / 2}
                y={padT}
                width={hitW}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoverIdx(idx)}
              />
            );
          })}
          {hoverIdx !== null && px && (
            <line x1={px.x} y1={padT} x2={px.x} y2={padT + plotH} stroke="var(--chart-grid)" strokeDasharray="3 3" />
          )}
          {sx && <circle cx={sx.x} cy={sx.y} r="3.5" fill="var(--chart-dot-ring)" stroke="var(--chart-x-stroke)" strokeWidth="2" />}
          {px && <circle cx={px.x} cy={px.y} r="3.8" fill="var(--chart-dot-ring)" stroke="var(--ap-brand)" strokeWidth="2.2" />}
        </svg>
      </div>
    );
  }

  if (mode === "volume") {
    const maxVol = Math.max(10, ...points.map(getFilteredEvents));
    const coords = points.map((pt, idx) => ({
      x: padL + idx * step,
      y: padT + plotH - (getFilteredEvents(pt) / maxVol) * plotH,
    }));
    const lineD = buildSmoothSpline(coords);
    const baseY = padT + plotH;
    const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${baseY} L${coords[0].x.toFixed(1)},${baseY} Z`;
    const ptColor = platformFilter === "all" ? "#2F65D9" : PLATFORM_COLOR[platformFilter] || "#2F65D9";
    const activeCoord = coords[activeIdx];

    return (
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5B6472] dark:text-zinc-400 tnum">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#111827] dark:text-zinc-100">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: ptColor }} />
              {platformFilter === "all" ? "Total Events" : `${platformFilter} Events`}:{" "}
              <strong>{getFilteredEvents(activePt)}</strong>
            </span>
            <span className="text-[#838C9B] dark:text-zinc-400">
              {activePt.totalEvents === 0 ? "Empty run" : `${(activePt.scrapeDurationMs / 1000).toFixed(1)}s scrape`}
            </span>
          </div>
          <span className="px-2.5 py-0.5 rounded-full bg-[#F5F7FA] dark:bg-[#141419] border border-[#E2E7F0] dark:border-[#25252C] font-semibold text-[#111827] dark:text-zinc-100">
            #{activePt.seq} · {fmtTime(activePt.startedAt)}
          </span>
        </div>

        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-54 overflow-visible" onMouseLeave={() => setHoverIdx(null)}>
          <defs>
            <linearGradient id="volAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ptColor} stopOpacity="0.14" />
              <stop offset="100%" stopColor={ptColor} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * (1 - frac);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--chart-grid)" strokeDasharray={frac === 0 ? undefined : "3 4"} />
                <text x={padL - 6} y={y + 3.5} textAnchor="end" className="fill-[#94A3B8] dark:fill-zinc-400 text-[10px] tnum">
                  {Math.round(maxVol * frac)}
                </text>
              </g>
            );
          })}
          <path d={areaD} fill="url(#volAreaGrad)" />
          <path d={lineD} fill="none" stroke={ptColor} strokeWidth="2.2" strokeLinecap="round" />
          {coords.map((c, idx) => (
            <g key={idx}>
              <rect
                x={c.x - Math.max(8, step / 2)}
                y={padT}
                width={Math.max(16, step)}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoverIdx(idx)}
              />
              {points[idx].totalEvents === 0 && (
                <circle cx={c.x} cy={baseY - 2} r="2.2" fill="#94A3B8" />
              )}
            </g>
          ))}
          {hoverIdx !== null && activeCoord && (
            <line x1={activeCoord.x} y1={padT} x2={activeCoord.x} y2={baseY} stroke="var(--chart-grid)" strokeDasharray="3 3" />
          )}
          {activeCoord && (
            <circle cx={activeCoord.x} cy={activeCoord.y} r="4" fill="var(--chart-dot-ring)" stroke={ptColor} strokeWidth="2.2" />
          )}
        </svg>
      </div>
    );
  }

  // Default: "throughput" stacked bars + DB lag spline (zero glow)
  const maxEvents = Math.max(10, ...points.map(getFilteredEvents));
  const maxLagMs = Math.max(500, ...points.map((p) => p.persistLagMs));
  const lagCoords = points.map((pt, idx) => ({
    x: padL + idx * barStep + barStep / 2,
    y: padT + plotH - (pt.persistLagMs / maxLagMs) * plotH,
  }));
  const lagLineD = buildSmoothSpline(lagCoords);
  const baseBottomY = padT + plotH;
  const lagAreaD = `${lagLineD} L${lagCoords[lagCoords.length - 1].x.toFixed(1)},${baseBottomY} L${lagCoords[0].x.toFixed(1)},${baseBottomY} Z`;
  const activeCoord = lagCoords[activeIdx];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5B6472] dark:text-zinc-400 tnum">
        <div className="flex flex-wrap items-center gap-3.5">
          {(platformFilter === "all" || platformFilter === "X") && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-xs bg-[#111827] dark:bg-zinc-200" />
              X <strong className="font-semibold text-[#111827] dark:text-zinc-100">{activePt.xEvents}</strong>
            </span>
          )}
          {(platformFilter === "all" || platformFilter === "Reddit") && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-xs bg-[#FF4500]" />
              Reddit <strong className="font-semibold text-[#111827] dark:text-zinc-100">{activePt.redditEvents}</strong>
            </span>
          )}
          {(platformFilter === "all" || platformFilter === "Telegram") && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-xs bg-[#0088CC]" />
              TG <strong className="font-semibold text-[#111827] dark:text-zinc-100">{activePt.telegramEvents}</strong>
            </span>
          )}
          {(platformFilter === "all" || platformFilter === "YouTube") && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-xs bg-[#FF0000]" />
              YT <strong className="font-semibold text-[#111827] dark:text-zinc-100">{activePt.youtubeEvents ?? 0}</strong>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 text-[#2F65D9] dark:text-[#7AA4FF] font-medium">
            <span className="w-3 h-0.5 rounded-full bg-[#2F65D9] dark:bg-[#4F86F7]" />
            {(activePt.persistLagMs / 1000).toFixed(1)}s lag
          </span>
        </div>
        <span className="px-2.5 py-0.5 rounded-full bg-[#F5F7FA] dark:bg-[#141419] border border-[#E2E7F0] dark:border-[#25252C] font-semibold text-[#111827] dark:text-zinc-100">
          #{activePt.seq} · {fmtTime(activePt.startedAt)}
        </span>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-54 overflow-visible" onMouseLeave={() => setHoverIdx(null)}>
        <defs>
          <linearGradient id="lagAreaClean" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.11" />
            <stop offset="100%" stopColor="#2F65D9" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((frac) => {
          const y = padT + plotH * (1 - frac);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--chart-grid)" strokeDasharray={frac === 0 ? undefined : "3 4"} />
              <text x={padL - 6} y={y + 3.5} textAnchor="end" className="fill-[#94A3B8] dark:fill-zinc-400 text-[10px] tnum">
                {Math.round(maxEvents * frac)}
              </text>
            </g>
          );
        })}

        <path d={lagAreaD} fill="url(#lagAreaClean)" />

        {hoverIdx !== null && activeCoord && (
          <line x1={activeCoord.x} y1={padT} x2={activeCoord.x} y2={baseBottomY} stroke="var(--chart-grid)" strokeDasharray="3 3" />
        )}

        {points.map((pt, idx) => {
          const cx = padL + idx * barStep + (barStep - barW) / 2;
          const xVal = platformFilter === "all" || platformFilter === "X" ? pt.xEvents : 0;
          const rdVal = platformFilter === "all" || platformFilter === "Reddit" ? pt.redditEvents : 0;
          const tgVal = platformFilter === "all" || platformFilter === "Telegram" ? pt.telegramEvents : 0;
          const ytVal = platformFilter === "all" || platformFilter === "YouTube" ? (pt.youtubeEvents ?? 0) : 0;
          const sumVal = xVal + rdVal + tgVal + ytVal;
          const totalH = (sumVal / maxEvents) * plotH;
          const xH = sumVal > 0 ? (xVal / sumVal) * totalH : 0;
          const rdH = sumVal > 0 ? (rdVal / sumVal) * totalH : 0;
          const tgH = sumVal > 0 ? (tgVal / sumVal) * totalH : 0;
          const ytH = Math.max(0, totalH - xH - rdH - tgH);
          const isActive = hoverIdx === idx;

          return (
            <g
              key={`${pt.seq}-${idx}`}
              onMouseEnter={() => setHoverIdx(idx)}
              style={{ animationDelay: `${idx * 10}ms` }}
              className="health-bar-rise cursor-pointer"
            >
              <rect
                x={padL + idx * barStep}
                y={padT}
                width={barStep}
                height={plotH}
                fill={isActive ? "rgba(15, 23, 42, 0.035)" : "transparent"}
                rx="4"
              />
              {ytH > 0 && <rect x={cx} y={baseBottomY - ytH} width={barW} height={ytH} fill="#FF0000" opacity={isActive ? 0.95 : 0.78} rx="2" />}
              {tgH > 0 && <rect x={cx} y={baseBottomY - ytH - tgH} width={barW} height={tgH} fill="#0088CC" opacity={isActive ? 0.95 : 0.78} rx="2" />}
              {rdH > 0 && <rect x={cx} y={baseBottomY - ytH - tgH - rdH} width={barW} height={rdH} fill="#FF4500" opacity={isActive ? 0.95 : 0.8} rx="2" />}
              {xH > 0 && <rect x={cx} y={baseBottomY - ytH - tgH - rdH - xH} width={barW} height={xH} fill="var(--chart-x-stroke)" opacity={isActive ? 0.95 : 0.86} rx="2" />}
              {(idx === 0 || idx === points.length - 1 || idx === Math.floor(points.length / 2)) && (
                <text x={cx + barW / 2} y={h - 6} textAnchor="middle" className="fill-[#94A3B8] dark:fill-zinc-400 text-[9.5px] tnum">
                  #{pt.seq}
                </text>
              )}
            </g>
          );
        })}

        <path d={lagLineD} fill="none" stroke="var(--ap-brand)" strokeWidth="2.1" strokeLinecap="round" />
        {activeCoord && (
          <circle cx={activeCoord.x} cy={activeCoord.y} r="3.8" fill="var(--chart-dot-ring)" stroke="var(--ap-brand)" strokeWidth="2.2" />
        )}
      </svg>
    </div>
  );
}

export default function HealthReportPage() {
  const [report, setReport] = useState<SystemHealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [countdown, setCountdown] = useState(POLL_INTERVAL_SEC);

  // Interactive controls
  const [healthView, setHealthView] = useState<"telemetry" | "flowchart">("telemetry");
  const [chartMode, setChartMode] = useState<ChartMode>("throughput");
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [spotlightTab, setSpotlightTab] = useState<"nodes" | "queues">("nodes");
  const [execTab, setExecTab] = useState<"workers" | "producer">("workers");
  const [storageTab, setStorageTab] = useState<"neon" | "redis">("neon");
  const [diagTab, setDiagTab] = useState<"logs" | "findings">("logs");
  const [llmFilter, setLlmFilter] = useState<"all" | "gemini" | "fallback">("all");
  const [logFilter, setLogFilter] = useState<"all" | "error" | "warning">("all");
  const [logViewMode, setLogViewMode] = useState<"grouped" | "stream">("grouped");
  const [logQuery, setLogQuery] = useState("");
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [expandedLogKey, setExpandedLogKey] = useState<string | null>(null);
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(null);
  const [expandedErrorKey, setExpandedErrorKey] = useState<string | null>(null);
  const [selectedCompId, setSelectedCompId] = useState<string | null>("postgres");
  const [openInfoId, setOpenInfoId] = useState<string | null>(null);

  const [leftTilt, setLeftTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const leftCardRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.("[data-info-popover-root]")) {
        setOpenInfoId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenInfoId(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const waveD = useMemo(() => seamlessWavePath(WAVE_PRIMARY), []);
  const animatedScore = useAnimatedNumber(report?.overallScore ?? null, 650);

  const loadHealth = useCallback((force = false) => {
    if (force) setRefreshing(true);
    return fetch(force ? "/api/health?force=1" : "/api/health", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as SystemHealthReport;
        setReport(data);
        setFetchError(null);
        setCountdown(POLL_INTERVAL_SEC);
      })
      .catch((err: any) => {
        setFetchError(String(err?.message || "Failed to fetch /api/health"));
      })
      .finally(() => {
        setLoading(false);
        setRefreshing(false);
      });
  }, []);

  useEffect(() => {
    loadHealth(false);
  }, [loadHealth]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      setCountdown((prev) => {
        if (prev <= 1) {
          void loadHealth(false);
          return POLL_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [autoRefresh, loadHealth]);

  const updateTilt = (
    el: HTMLElement | null,
    e: React.PointerEvent<HTMLElement>,
    setter: (v: { rx: number; ry: number }) => void
  ) => {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setter({ rx: Number((-ny * 1.1).toFixed(2)), ry: Number((nx * 1.1).toFixed(2)) });
  };

  const visibleFindings = useMemo(() => {
    if (!report) return [];
    if (showAllFindings) return report.findings;
    const alerts = report.findings.filter((f) => f.severity !== "healthy");
    return alerts.length > 0 ? alerts : report.findings;
  }, [report, showAllFindings]);

  const filteredLlm = useMemo(() => {
    if (!report) return [];
    if (llmFilter === "all") return report.llmQuotas;
    if (llmFilter === "gemini") return report.llmQuotas.filter((q) => q.provider.startsWith("Gemini"));
    return report.llmQuotas.filter((q) => !q.provider.startsWith("Gemini"));
  }, [report, llmFilter]);

  const filteredLogs = useMemo(() => {
    if (!report) return [];
    const q = logQuery.trim().toLowerCase();
    return report.logs.filter((l) => {
      if (logFilter !== "all" && l.level !== logFilter) return false;
      if (!q) return true;
      return (
        l.code.toLowerCase().includes(q) ||
        l.source.toLowerCase().includes(q) ||
        l.message.toLowerCase().includes(q)
      );
    });
  }, [report, logFilter, logQuery]);

  const groupedLogs = useMemo<GroupedLogEntry[]>(() => {
    const map = new Map<string, GroupedLogEntry>();
    for (const entry of filteredLogs) {
      const human = humanizeLog(entry);
      const existing = map.get(human.groupKey);
      if (!existing) {
        map.set(human.groupKey, {
          key: human.groupKey,
          latest: entry,
          human,
          count: 1,
          firstTs: entry.ts,
          lastTs: entry.ts,
          entries: [entry],
        });
      } else {
        existing.count += 1;
        existing.entries.push(entry);
        if (entry.ts < existing.firstTs) existing.firstTs = entry.ts;
        if (entry.ts > existing.lastTs) {
          existing.lastTs = entry.ts;
          existing.latest = entry;
          existing.human = human;
        }
      }
    }
    return Array.from(map.values());
  }, [filteredLogs]);

  const displayedLogs = showAllLogs ? filteredLogs : filteredLogs.slice(0, 6);
  const displayedGroupedLogs = showAllLogs ? groupedLogs : groupedLogs.slice(0, 5);

  const pollCircumference = 37.7;
  const pollOffset = Number((pollCircumference * (1 - countdown / POLL_INTERVAL_SEC)).toFixed(2));
  const activeAlertsCount = report
    ? report.findings.filter((f) => f.severity !== "healthy").length
    : 0;

  const maxQueueCount = Math.max(
    1,
    ...(report?.queues.map((q) => Math.max(q.totalPending, q.failed, q.active)) || [1])
  );

  const totalPlatformEvents = useMemo(
    () => (report?.platforms || []).reduce((acc, p) => acc + p.totalEvents, 0),
    [report]
  );

  const pgLatencyMs = report?.components.find((c) => c.id === "postgres")?.latencyMs ?? null;

  const dbTableRows = useMemo(() => {
    if (!report) return [];
    const list = [
      { label: "Events", value: report.databaseStats.events, color: "#111827" },
      { label: "Authors", value: report.databaseStats.authors, color: "#475569" },
      { label: "Collections", value: report.databaseStats.collections, color: "#64748B" },
      { label: "Snapshots", value: report.databaseStats.snapshots, color: "#2F65D9" },
      { label: "Trends", value: report.databaseStats.trends, color: "#60A5FA" },
    ];
    return list;
  }, [report]);

  const maxDbTableVal = Math.max(1, ...dbTableRows.map((r) => r.value));

  const attn = useMemo(() => {
    const none = { level: "none" as AttentionLevel, note: null as string | null };
    if (!report) {
      return {
        score: none,
        syncStrip: none,
        throughput: none,
        scrapeP95: none,
        persistP95: none,
        redisKpi: none,
        neonRtt: none,
        runtimeHeap: none,
        lastSync: none,
        scrapings: none,
        neonHealth: none,
        redisHealth: none,
        bufferHit: none,
        deadTuples: none,
        commitRate: none,
        chartPane: none,
        topologyPane: none,
        aiQuotas: none,
        footprintPane: none,
        findingsPane: none,
        logsPane: none,
        producerEngine: none,
        workerEngine: none,
        executionPane: none,
        storagePane: none,
        diagnosticsPane: none,
      };
    }

    const db = report.databaseStats;
    const cache = report.cacheStats;
    const pipe = report.pipelineStats;
    const rt = report.runtimeStats;

    const redisComp = report.components.find((c) => c.id === "redis");
    const pgComp = report.components.find((c) => c.id === "postgres");

    const scoreLevel: AttentionLevel =
      report.overallScore < 70 || report.overallStatus === "critical"
        ? "critical"
        : report.overallScore < 90 || activeAlertsCount > 0
          ? "warning"
          : "none";
    const score = {
      level: scoreLevel,
      note:
        scoreLevel !== "none"
          ? `Score ${report.overallScore}/100 with ${activeAlertsCount} active alert${activeAlertsCount === 1 ? "" : "s"}.`
          : null,
    };

    const syncLagHigh = (cache.cacheLagSec ?? 0) > 120 || (db.snapshotAgeMin ?? 0) > 12;
    const syncStrip = {
      level: ((db.snapshotAgeMin ?? 0) > 25 ? "critical" : syncLagHigh ? "warning" : "none") as AttentionLevel,
      note: syncLagHigh
        ? `Snapshot age ${db.snapshotAgeMin ?? 0}m · Redis SWR lag ${cache.cacheLagSec ?? 0}s.`
        : null,
    };

    const throughputLevel: AttentionLevel =
      pipe.eventsPerHour === 0 || pipe.emptyRunPct >= 40
        ? "critical"
        : pipe.emptyRunPct >= 15
          ? "warning"
          : "none";
    const throughput = {
      level: throughputLevel,
      note:
        throughputLevel !== "none"
          ? `${pipe.eventsPerHour} events/hr and ${pipe.emptyRunPct}% empty runs across analyzed scrapes.`
          : null,
    };

    const scrapeP95Level: AttentionLevel =
      pipe.p95ScrapeMs >= 60_000 ? "critical" : pipe.p95ScrapeMs >= 30_000 ? "warning" : "none";
    const scrapeP95 = {
      level: scrapeP95Level,
      note:
        scrapeP95Level !== "none"
          ? `Scrape p95 is ${(pipe.p95ScrapeMs / 1000).toFixed(1)}s — collectors are spending longer waiting on upstream responses.`
          : null,
    };

    const persistP95Level: AttentionLevel =
      pipe.p95PersistMs >= 20_000 ? "critical" : pipe.p95PersistMs >= 10_000 ? "warning" : "none";
    const persistP95 = {
      level: persistP95Level,
      note:
        persistP95Level !== "none"
          ? `Persist p95 is ${(pipe.p95PersistMs / 1000).toFixed(1)}s between collection end and snapshot commit.`
          : null,
    };

    const redisMonitored = report.monitored?.redis ?? true;
    const workersMonitored = report.monitored?.workers ?? true;
    const redisReasons: string[] = [];
    let redisLevel: AttentionLevel = "none";
    if (redisMonitored) {
      if (redisComp?.status === "critical") {
        redisLevel = "critical";
        redisReasons.push("Redis health probe failed");
      } else if (redisComp?.status === "warning") {
        redisLevel = "warning";
        redisReasons.push("Redis probe reported degradation");
      }
      if (cache.evictedKeys > 50) {
        redisLevel = "critical";
        redisReasons.push(`${cache.evictedKeys} evicted keys`);
      } else if (cache.evictedKeys > 0) {
        redisLevel = maxAttention(redisLevel, "warning");
        redisReasons.push(`${cache.evictedKeys} key evictions`);
      }
      if (cache.hitRatePct != null && cache.hitRatePct < 35) {
        redisLevel = maxAttention(redisLevel, "warning");
        redisReasons.push(`low hit rate (${cache.hitRatePct}%)`);
      } else if (cache.hitRatePct != null && cache.hitRatePct < 70) {
        redisLevel = maxAttention(redisLevel, "warning");
        redisReasons.push(`hit rate ${cache.hitRatePct}% (target >=70%)`);
      }
      if (cache.memFragRatio != null && cache.memFragRatio > 1.8) {
        redisLevel = maxAttention(redisLevel, "warning");
        redisReasons.push(`fragmentation ${cache.memFragRatio}x`);
      }
    }
    const redisHealth = {
      level: redisLevel,
      note: redisReasons.length > 0 ? `Attention: ${redisReasons.join(" · ")}.` : null,
    };

    const rttLevel: AttentionLevel =
      pgComp?.status === "critical" || (pgLatencyMs ?? 0) >= 800
        ? "critical"
        : pgComp?.status === "warning" || (pgLatencyMs ?? 0) >= 350 || (rt.pgPoolTotal > 0 && rt.pgPoolWaiting > 0)
          ? "warning"
          : "none";
    const neonRtt = {
      level: rttLevel,
      note:
        rttLevel !== "none"
          ? `RTT ${pgLatencyMs ?? "—"}ms · pool waiting ${rt.pgPoolWaiting}.`
          : null,
    };

    const heapPct = rt.heapTotalMb > 0 ? rt.heapUsedMb / rt.heapTotalMb : 0;
    const heapLevel: AttentionLevel =
      rt.rssMb >= 1400 || heapPct >= 0.92 ? "critical" : rt.rssMb >= 1000 ? "warning" : "none";
    const runtimeHeap = {
      level: heapLevel,
      note: heapLevel !== "none" ? `RSS ${rt.rssMb}MB · heap ${(heapPct * 100).toFixed(0)}% used.` : null,
    };

    const lastSyncLevel: AttentionLevel =
      (db.snapshotAgeSec ?? 0) > 1200 ? "critical" : (db.snapshotAgeSec ?? 0) > 660 ? "warning" : "none";
    const lastSync = {
      level: lastSyncLevel,
      note:
        lastSyncLevel !== "none"
          ? `Latest snapshot is ${fmtDuration(db.snapshotAgeSec)} old (expected cadence ~9m / 540s).`
          : null,
    };

    const scrapingsLevel: AttentionLevel =
      pipe.scrapingVerdict === "degraded"
        ? "critical"
        : pipe.scrapingVerdict === "partial"
          ? "warning"
          : "none";
    const scrapings = {
      level: scrapingsLevel,
      note:
        scrapingsLevel !== "none"
          ? `Usable feed coverage is ${pipe.overallFeedUsablePct}% with ${pipe.emptyRunPct}% empty runs.`
          : null,
    };

    const bufferHitLevel: AttentionLevel =
      db.bufferHitPct != null && db.bufferHitPct < 85
        ? "critical"
        : db.bufferHitPct != null && db.bufferHitPct < 95
          ? "warning"
          : "none";
    const bufferHit = {
      level: bufferHitLevel,
      note:
        bufferHitLevel !== "none"
          ? `Shared buffer hit ratio dropped to ${db.bufferHitPct}% (target >=95%).`
          : null,
    };

    const deadTuplesLevel: AttentionLevel =
      db.deadTuples > 50_000 ? "critical" : db.deadTuples > 10_000 ? "warning" : "none";
    const deadTuples = {
      level: deadTuplesLevel,
      note:
        deadTuplesLevel !== "none"
          ? `${db.deadTuples.toLocaleString()} dead tuples awaiting autovacuum.`
          : null,
    };

    const commitRateLevel: AttentionLevel =
      db.commitRatePct != null && db.commitRatePct < 90
        ? "critical"
        : db.commitRatePct != null && db.commitRatePct < 95
          ? "warning"
          : "none";
    const commitRate = {
      level: commitRateLevel,
      note:
        commitRateLevel !== "none"
          ? `Transaction commit rate ${db.commitRatePct}% indicates elevated rollbacks.`
          : null,
    };

    const neonReasons: string[] = [];
    let neonLevel = maxAttention(rttLevel, maxAttention(bufferHitLevel, maxAttention(deadTuplesLevel, commitRateLevel)));
    if (db.deadlocks > 0) {
      neonLevel = maxAttention(neonLevel, "warning");
      neonReasons.push(`${db.deadlocks} deadlock${db.deadlocks === 1 ? "" : "s"} recorded`);
    }
    if (bufferHit.note) neonReasons.push(bufferHit.note);
    if (deadTuples.note) neonReasons.push(deadTuples.note);
    if (commitRate.note) neonReasons.push(commitRate.note);
    if (rttLevel !== "none") neonReasons.push(`RTT ${pgLatencyMs}ms`);
    const neonHealth = {
      level: neonLevel,
      note: neonReasons.length > 0 ? neonReasons.join(" · ") : null,
    };

    const badPlat = report.platforms.find((p) => p.status === "critical")
      ? "critical"
      : report.platforms.some((p) => p.status !== "healthy")
        ? "warning"
        : "none";
    const chartPane = {
      level: maxAttention(badPlat, maxAttention(throughputLevel, scrapeP95Level)),
      note:
        badPlat !== "none" || throughputLevel !== "none"
          ? "One or more collectors or latency thresholds need review."
          : null,
    };

    const badComp = report.components.some((c) => c.status === "critical")
      ? "critical"
      : report.components.some((c) => c.status !== "healthy")
        ? "warning"
        : "none";
    const badQueue = report.queues.some((q) => q.failed > 0)
      ? "critical"
      : report.queues.some((q) => q.wait > 25)
        ? "warning"
        : "none";
    const topologyPane = {
      level: maxAttention(badComp, badQueue),
      note:
        maxAttention(badComp, badQueue) !== "none"
          ? "At least one subsystem node or BullMQ queue has warnings or failed jobs."
          : null,
    };

    const badLlmCritical = report.llmQuotas.some((l) => l.status === "critical");
    const badLlmWarn = report.llmQuotas.some((l) => l.status !== "healthy" || (l.coolingKeys ?? 0) > 0);
    const aiQuotasLevel: AttentionLevel = badLlmCritical ? "critical" : badLlmWarn ? "warning" : "none";
    const aiQuotas = {
      level: aiQuotasLevel,
      note:
        aiQuotasLevel !== "none"
          ? "Key cooldowns or elevated 429 rate-limit pressure detected in an LLM pool."
          : null,
    };

    const footprintLevel = maxAttention(bufferHitLevel, maxAttention(deadTuplesLevel, commitRateLevel));
    const footprintPane = {
      level: footprintLevel,
      note: footprintLevel !== "none" ? neonHealth.note : null,
    };

    const hasCritFinding = report.findings.some((f) => f.severity === "critical");
    const findingsLevel: AttentionLevel = hasCritFinding
      ? "critical"
      : activeAlertsCount > 0
        ? "warning"
        : "none";
    const findingsPane = {
      level: findingsLevel,
      note:
        findingsLevel !== "none"
          ? `${activeAlertsCount} active diagnostic finding${activeAlertsCount === 1 ? "" : "s"} require review.`
          : null,
    };

    const errLogs = report.logs.filter((l) => l.level === "error").length;
    const logsLevel: AttentionLevel = errLogs > 0 ? "warning" : "none";
    const logsPane = {
      level: logsLevel,
      note: errLogs > 0 ? `${errLogs} recent error event${errLogs === 1 ? "" : "s"} logged.` : null,
    };

    const prod = report.producerStats;
    const prodAttnLevel: AttentionLevel = !workersMonitored
      ? "none"
      : prod.status === "critical"
        ? "critical"
        : prod.status === "warning"
          ? "warning"
          : "none";
    const prodReasons: string[] = [];
    if (workersMonitored) {
      if (prod.heartbeatAgeSec !== null && prod.heartbeatAgeSec > 60) {
        prodReasons.push(`last heartbeat ${prod.heartbeatAgeSec}s ago`);
      }
      if (prod.validationFailures > 0) prodReasons.push(`${prod.validationFailures} schema rejections`);
      if (prod.status !== "healthy" && prod.lastError) prodReasons.push(cleanErrorSummary(prod.lastError));
    }
    const producerEngine = {
      level: prodAttnLevel,
      note: prodReasons.length > 0 ? prodReasons.join(" · ") : null,
    };

    const work = report.workerStats;
    const workAttnLevel: AttentionLevel = !workersMonitored
      ? "none"
      : work.status === "critical"
        ? "critical"
        : work.status === "warning"
          ? "warning"
          : "none";
    const workReasons: string[] = [];
    if (workersMonitored) {
      if (work.heartbeatAgeSec !== null && work.heartbeatAgeSec > 65) {
        workReasons.push(`last heartbeat ${work.heartbeatAgeSec}s ago`);
      }
      if (work.totalStalled > 0) workReasons.push(`${work.totalStalled} stalled job(s)`);
      if (work.totalFailed > 0) workReasons.push(`${work.totalFailed} failed job(s)`);
      if (work.lastFailedError) workReasons.push(cleanErrorSummary(work.lastFailedError));
    }
    const workerEngine = {
      level: workAttnLevel,
      note: workReasons.length > 0 ? workReasons.join(" · ") : null,
    };

    const executionPane = {
      level: maxAttention(workAttnLevel, prodAttnLevel),
      note: [work.lastFailedError ? `Worker: ${workReasons[0] || "Check"}` : workReasons.join(" · "), prodReasons.join(" · ")]
        .filter(Boolean)
        .join(" | ") || null,
    };

    const storageLevel = maxAttention(neonLevel, redisLevel);
    const storagePane = {
      level: storageLevel,
      note: [neonHealth.note, redisHealth.note].filter(Boolean).join(" | ") || null,
    };

    const diagnosticsPane = {
      level: maxAttention(findingsLevel, logsLevel),
      note: [findingsPane.note, logsPane.note].filter(Boolean).join(" | ") || null,
    };

    return {
      score,
      syncStrip,
      throughput,
      scrapeP95,
      persistP95,
      redisKpi: redisHealth,
      neonRtt,
      runtimeHeap,
      lastSync,
      scrapings,
      neonHealth,
      redisHealth,
      bufferHit,
      deadTuples,
      commitRate,
      chartPane,
      topologyPane,
      aiQuotas,
      footprintPane,
      findingsPane,
      logsPane,
      producerEngine,
      workerEngine,
      executionPane,
      storagePane,
      diagnosticsPane,
    };
  }, [report, activeAlertsCount, pgLatencyMs]);

  return (
    <InfoPopoverContext.Provider value={{ openId: openInfoId, setOpenId: setOpenInfoId }}>
      <div className="min-h-dvh flex flex-col bg-[#F4F6FA] dark:bg-[#0A0A0D] text-[#111827] dark:text-zinc-100 research-desk-bg overflow-x-clip">
      <InteractiveDotGrid />

      <NavBar
        activeTab="Health"
        variant="research"
        rightSlot={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              title={autoRefresh ? "Pause 60s probe" : "Resume 60s probe"}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[12px] font-semibold transition-all duration-150 cursor-pointer tnum ${
                autoRefresh
                  ? "bg-white dark:bg-[#16161B] border-[#C7D6F3] dark:border-[#3A5A9E] text-[#2F65D9] dark:text-[#7AA4FF] shadow-[inset_0_1px_0_#fff,0_2px_0_#DCE3F0] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2px_0_#050507]"
                  : "bg-white dark:bg-[#16161B] border-[#DCE2EC] dark:border-[#27272E] text-[#5B6472] dark:text-zinc-400 shadow-[inset_0_1px_0_#fff,0_2px_0_#E3E8F1] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_2px_0_#050507]"
              }`}
            >
              <svg className="w-3.5 h-3.5 -rotate-90 shrink-0" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="6" fill="none" stroke="var(--donut-track)" strokeWidth="2" />
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  fill="none"
                  stroke={autoRefresh ? "#2F65D9" : "#94A3B8"}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={pollCircumference}
                  strokeDashoffset={autoRefresh ? pollOffset : pollCircumference}
                  className="transition-all duration-700"
                />
              </svg>
              <span>{autoRefresh ? `${countdown}s` : "Paused"}</span>
            </button>

            <button
              type="button"
              onClick={() => loadHealth(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 bg-[#2F65D9] hover:bg-[#2554BA] disabled:opacity-75 px-3.5 py-1.5 rounded-lg font-semibold text-white text-[12px] transition-all duration-150 hover:-translate-y-px active:translate-y-px cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_0_#1D48A8]"
            >
              {refreshing ? "Probing..." : "Refresh Probe"}
            </button>
          </div>
        }
      />

      <main className="relative flex-grow w-full overflow-x-clip">
        {/* Clean low-contrast wave line only (zero glow wash, zero blurred tracer) */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-x-0 top-[24px] h-[165px] z-0 overflow-hidden"
        >
          <div className="wave-flow-primary w-[200%] h-full">
            <svg viewBox="0 0 2000 400" preserveAspectRatio="none" className="w-full h-full">
              <path d={`${waveD} L2000,400 L0,400 Z`} fill="#2F65D9" fillOpacity="0.025" />
              <path d={waveD} fill="none" stroke="#2F65D9" strokeWidth="1.4" strokeOpacity="0.14" />
            </svg>
          </div>
        </div>

        <div className="relative z-10 mx-auto w-full max-w-[1320px] px-5 sm:px-8 pt-7 pb-14 space-y-6">
          {/* Open Hero Strip */}
          <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-5 pb-1">
            <div>
              <div className="flex flex-wrap items-center gap-2.5 mb-2">
                {report?.deploymentMode === "vercel" && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#EEF3FC] dark:bg-[#1B253B] border border-[#CFDCF2] dark:border-[#3A5A9E] text-[#2453B8] dark:text-[#7AA4FF]">
                    Cloud Telemetry · Local host probes skipped on Vercel
                  </span>
                )}
              </div>

              <h1 className="font-bold text-[30px] sm:text-[34px] text-[#111827] dark:text-zinc-100 leading-[1.2] tracking-[-0.025em]">
                Pipeline{" "}
                <button
                  type="button"
                  onClick={() => loadHealth(true)}
                  title="Force fresh health probe"
                  className="inline-block bg-gradient-to-b from-white to-[#F4F7FC] dark:from-[#1A2133] dark:to-[#121A2B] border border-[#CFD8E6] dark:border-[#2F436E] hover:border-[#2F65D9] dark:hover:border-[#4F86F7] text-[#2F65D9] dark:text-[#7AA4FF] px-2.5 py-0.5 rounded-lg shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#DCE3F0] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2.5px_0_#050507] transition-all duration-150 hover:-translate-y-0.5 active:translate-y-px cursor-pointer"
                >
                  Health
                </button>{" "}
                &amp; Capacity Monitor
              </h1>
              <div
                role="tablist"
                aria-label="Health monitor view"
                className="mt-3.5 inline-flex items-center bg-[#E9EEF6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-xl p-1 text-[12.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]"
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") {
                    e.preventDefault();
                    setHealthView((prev) => (prev === "telemetry" ? "flowchart" : "telemetry"));
                  }
                }}
              >
                <button
                  id="health-tab-telemetry"
                  type="button"
                  role="tab"
                  aria-selected={healthView === "telemetry"}
                  tabIndex={healthView === "telemetry" ? 0 : -1}
                  onClick={() => setHealthView("telemetry")}
                  className={`relative px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition-all ${
                    healthView === "telemetry"
                      ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] after:content-[''] after:absolute after:inset-x-3 after:bottom-0 after:border-b-2 after:border-[#2F65D9] dark:after:border-[#4F86F7]"
                      : "text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                  }`}
                >
                  Telemetry &amp; Metrics
                </button>
                <button
                  id="health-tab-flowchart"
                  type="button"
                  role="tab"
                  aria-selected={healthView === "flowchart"}
                  tabIndex={healthView === "flowchart" ? 0 : -1}
                  onClick={() => setHealthView("flowchart")}
                  className={`relative inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer transition-all ${
                    healthView === "flowchart"
                      ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] after:content-[''] after:absolute after:inset-x-3 after:bottom-0 after:border-b-2 after:border-[#2F65D9] dark:after:border-[#4F86F7]"
                      : "text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                  }`}
                >
                  <span>System Flowchart</span>
                  {report && report.overallStatus !== "healthy" && (
                    <SlantedSignalBadge
                      label={report.overallStatus === "critical" ? "Alert" : "Warn"}
                      variant={report.overallStatus === "critical" ? "negative" : "mixed"}
                      size="xs"
                    />
                  )}
                </button>
              </div>
              {fetchError && (
                <p className="mt-2 text-[13px] font-medium text-[#C0362C] dark:text-rose-400">
                  Probe error: {fetchError}
                </p>
              )}
            </div>

            {/* Clean Non-Glow 3D Score & Live Bar */}
            <div className="relative z-30 flex flex-wrap items-center gap-3 tnum">
              <div className={`${tileSurface(attn.score.level)} px-4 py-2.5 flex items-center gap-3`}>
                <div className="relative w-10 h-10 flex items-center justify-center">
                  <svg className="w-full h-full -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
                    <circle cx="18" cy="18" r="15" fill="none" stroke="var(--donut-track)" strokeWidth="3.5" />
                    <circle
                      cx="18"
                      cy="18"
                      r="15"
                      fill="none"
                      stroke={report?.overallStatus === "critical" ? "#C0362C" : "#2F65D9"}
                      strokeWidth="3.5"
                      strokeLinecap="round"
                      strokeDasharray="94.25"
                      strokeDashoffset={report ? Number((94.25 * (1 - report.overallScore / 100)).toFixed(2)) : 94.25}
                      className="transition-all duration-700 ease-out"
                    />
                  </svg>
                  <span className="absolute text-[12px] font-bold text-[#111827] dark:text-zinc-100">
                    {report ? animatedScore : "—"}
                  </span>
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#838C9B] dark:text-zinc-400">Score</p>
                    <EngravedInfo
                      id="score"
                      doc={METRIC_DOCS.score}
                      align="right"
                      attention={attn.score.level}
                      attentionNote={attn.score.note}
                    />
                  </div>
                  <p className="text-[13px] font-bold text-[#111827] dark:text-zinc-100">
                    {report ? `${activeAlertsCount} Alert${activeAlertsCount === 1 ? "" : "s"}` : "Scanning"}
                  </p>
                </div>
              </div>

              <div className={`${tileSurface(attn.syncStrip.level)} px-4 py-2.5 flex items-center gap-4 text-[12px]`}>
                <div>
                  <p className="text-[10.5px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Last Sync</p>
                  <p className="font-bold text-[#111827] dark:text-zinc-100">
                    {report?.databaseStats.snapshotAgeSec != null
                      ? `${fmtDuration(report.databaseStats.snapshotAgeSec)} ago`
                      : "—"}
                    {report?.databaseStats.nextExpectedSyncSec != null && (
                      <span className="text-[#838C9B] dark:text-zinc-400 font-normal"> · next ~{fmtDuration(report.databaseStats.nextExpectedSyncSec)}</span>
                    )}
                  </p>
                </div>
                <div className="h-6 w-px bg-[#E5E9F2] dark:bg-[#212127]" />
                <div>
                  <p className="text-[10.5px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Cache Lag</p>
                  <p className="font-bold text-[#111827] dark:text-zinc-100">
                    {report?.cacheStats.cacheLagSec != null ? `${report.cacheStats.cacheLagSec}s` : "0s"}
                  </p>
                </div>
                <div className="h-6 w-px bg-[#E5E9F2] dark:bg-[#212127]" />
                <div className="flex items-start gap-2">
                  <div>
                    <p className="text-[10.5px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Probed</p>
                    <p className="font-bold text-[#111827] dark:text-zinc-100">
                      {report ? fmtTime(report.generatedAt) : "—"}
                    </p>
                  </div>
                  <EngravedInfo
                    id="syncStrip"
                    doc={METRIC_DOCS.syncStrip}
                    align="right"
                    attention={attn.syncStrip.level}
                    attentionNote={attn.syncStrip.note}
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Architecture Flowchart View Panel */}
          <div
            role="tabpanel"
            aria-labelledby="health-tab-flowchart"
            hidden={healthView !== "flowchart"}
          >
            {healthView === "flowchart" && (
              report ? (
                <SystemArchitectureFlow report={report} />
              ) : (
                <div className="bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#232329] p-10 text-center text-[13px] text-[#5B6472] dark:text-zinc-400">
                  Scanning pipeline telemetry for system architecture map...
                </div>
              )
            )}
          </div>

          {/* Telemetry & Metrics View Panel */}
          <div
            role="tabpanel"
            aria-labelledby="health-tab-telemetry"
            hidden={healthView !== "telemetry"}
          >
            <div className="space-y-6">
          {/* Row 1: 6 Interactive KPI Strip Tiles */}
          <section aria-label="Key performance metrics" className="relative z-[25] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5 tnum">
            <div
              role="button"
              tabIndex={0}
              onClick={() => setChartMode("volume")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setChartMode("volume");
                }
              }}
              className={`${tileSurface(attn.throughput.level)} p-4 text-left cursor-pointer ${chartMode === "volume" && attn.throughput.level === "none" ? "border-[#2F65D9] dark:border-[#4F86F7]" : ""}`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Throughput</p>
                <EngravedInfo id="kpi-throughput" doc={METRIC_DOCS.throughput} attention={attn.throughput.level} attentionNote={attn.throughput.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {report ? `${fmtCompact(report.pipelineStats.eventsPerHour)}/hr` : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report ? `${report.pipelineStats.avgEventsPerRun} ev/run · ${report.pipelineStats.runsPerHour} r/hr` : "—"}
              </p>
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => setChartMode("latency")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setChartMode("latency");
                }
              }}
              className={`${tileSurface(attn.scrapeP95.level)} p-4 text-left cursor-pointer ${chartMode === "latency" && attn.scrapeP95.level === "none" ? "border-[#2F65D9] dark:border-[#4F86F7]" : ""}`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Scrape p95</p>
                <EngravedInfo id="kpi-scrapeP95" doc={METRIC_DOCS.scrapeP95} attention={attn.scrapeP95.level} attentionNote={attn.scrapeP95.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {report ? `${(report.pipelineStats.p95ScrapeMs / 1000).toFixed(1)}s` : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report ? `Avg ${(report.pipelineStats.avgScrapeMs / 1000).toFixed(1)}s` : "—"}
              </p>
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => setChartMode("latency")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setChartMode("latency");
                }
              }}
              className={`${tileSurface(attn.persistP95.level)} p-4 text-left cursor-pointer`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Persist p95</p>
                <EngravedInfo id="kpi-persistP95" doc={METRIC_DOCS.persistP95} attention={attn.persistP95.level} attentionNote={attn.persistP95.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {report ? `${(report.pipelineStats.p95PersistMs / 1000).toFixed(1)}s` : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report ? `Avg ${(report.pipelineStats.avgPersistMs / 1000).toFixed(1)}s lag` : "—"}
              </p>
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                setStorageTab("redis");
                setSpotlightTab("nodes");
                setSelectedCompId("redis");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setStorageTab("redis");
                  setSpotlightTab("nodes");
                  setSelectedCompId("redis");
                }
              }}
              className={`${tileSurface(attn.redisKpi.level)} p-4 text-left cursor-pointer`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Redis Cache</p>
                <EngravedInfo id="kpi-redis" doc={METRIC_DOCS.redisKpi} align="right" attention={attn.redisKpi.level} attentionNote={attn.redisKpi.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {report?.monitored?.redis === false
                  ? "Cloud N/A"
                  : report?.cacheStats.hitRatePct != null
                    ? `${report.cacheStats.hitRatePct}%`
                    : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report?.monitored?.redis === false
                  ? "Skipped on Vercel"
                  : report?.cacheStats.opsPerSec != null
                    ? `${report.cacheStats.opsPerSec} ops/s · hit`
                    : `${report?.cacheStats.v2Keys ?? 0} keys`}
              </p>
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                setStorageTab("neon");
                setSpotlightTab("nodes");
                setSelectedCompId("postgres");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setStorageTab("neon");
                  setSpotlightTab("nodes");
                  setSelectedCompId("postgres");
                }
              }}
              className={`${tileSurface(attn.neonRtt.level)} p-4 text-left cursor-pointer`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Neon DB RTT</p>
                <EngravedInfo id="kpi-neonRtt" doc={METRIC_DOCS.neonRtt} align="right" attention={attn.neonRtt.level} attentionNote={attn.neonRtt.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {pgLatencyMs != null ? `${pgLatencyMs} ms` : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report ? `Pool ${report.runtimeStats.pgPoolIdle}/${report.runtimeStats.pgPoolTotal} idle` : "—"}
              </p>
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                setSpotlightTab("nodes");
                setSelectedCompId("web");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSpotlightTab("nodes");
                  setSelectedCompId("web");
                }
              }}
              className={`${tileSurface(attn.runtimeHeap.level)} p-4 text-left cursor-pointer`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Runtime Heap</p>
                <EngravedInfo id="kpi-runtimeHeap" doc={METRIC_DOCS.runtimeHeap} align="right" attention={attn.runtimeHeap.level} attentionNote={attn.runtimeHeap.note} />
              </div>
              <p className="mt-1.5 text-[20px] font-bold text-[#111827] dark:text-zinc-100">
                {report ? `${report.runtimeStats.heapUsedMb} MB` : "—"}
              </p>
              <p className="mt-1 text-[11px] text-[#838C9B] dark:text-zinc-400">
                {report ? `RSS ${report.runtimeStats.rssMb}MB · Up ${fmtDuration(report.runtimeStats.uptimeSec)}` : "—"}
              </p>
            </div>
          </section>

          {/* Row 2: Main 12-Col Architectural Stage (8-Col Interactive Charts + 4-Col Spotlight) */}
          <div className="relative z-[15] grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch" style={{ perspective: "1500px" }}>
            {/* Left 8 Cols: Multi-Mode Telemetry Chart + Platform Sparklines */}
            <section
              ref={leftCardRef}
              onPointerMove={(e) => updateTilt(leftCardRef.current, e, setLeftTilt)}
              onPointerLeave={() => setLeftTilt({ rx: 0, ry: 0 })}
              className={`${slabSurface(attn.chartPane.level)} lg:col-span-8 flex flex-col justify-between transition-transform duration-300 ease-out will-change-transform`}
              style={{
                transform: `rotateX(${leftTilt.rx}deg) rotateY(${leftTilt.ry}deg)`,
                transformStyle: "preserve-3d",
              }}
            >
              <div className="p-6 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                        Ingestion Performance
                      </p>
                      <EngravedInfo
                        id="chartPane"
                        doc={METRIC_DOCS.chartPane}
                        attention={attn.chartPane.level}
                        attentionNote={attn.chartPane.note}
                      />
                    </div>
                    <h2 className="text-[18px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                      {chartMode === "throughput"
                        ? "Event Throughput & DB Lag"
                        : chartMode === "latency"
                          ? "Scrape vs Persist Latency"
                          : "Collection Volume Curve"}
                    </h2>
                  </div>

                  {/* Interactive Chart Mode & Platform Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                      {(
                        [
                          ["throughput", "Throughput"],
                          ["latency", "Latency"],
                          ["volume", "Volume"],
                        ] as const
                      ).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setChartMode(m)}
                          className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-all ${
                            chartMode === m
                              ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                              : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {chartMode !== "latency" && (
                      <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                        {(["all", "X", "Reddit", "Telegram", "YouTube"] as const).map((pf) => (
                          <button
                            key={pf}
                            type="button"
                            onClick={() => setPlatformFilter(pf)}
                            className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-all ${
                              platformFilter === pf
                                ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                                : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                            }`}
                          >
                            {pf === "all" ? "All" : pf}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <MultiModeTelemetryChart
                  points={report?.throughputSeries || []}
                  mode={chartMode}
                  platformFilter={platformFilter}
                  p95ScrapeMs={report?.pipelineStats.p95ScrapeMs ?? 0}
                  p95PersistMs={report?.pipelineStats.p95PersistMs ?? 0}
                />
              </div>

              {/* Feed Mix, Scraping Verdict & Sync Cadence Bar */}
              {report && (
                <div className="px-6 sm:px-7 py-3 bg-[#FAFBFD] dark:bg-[#0E0E12] border-y border-[#EEF0F4] dark:border-[#212127] flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
                  <div className="flex flex-wrap items-center gap-3.5">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10.5px] font-semibold capitalize ${
                        PILL_BADGE[
                          report.pipelineStats.scrapingVerdict === "normal"
                            ? "healthy"
                            : report.pipelineStats.scrapingVerdict === "partial"
                              ? "warning"
                              : "critical"
                        ]
                      }`}
                    >
                      Scrapings: {report.pipelineStats.scrapingVerdict} ({report.pipelineStats.overallFeedUsablePct}%)
                    </span>
                    <div className="flex items-center gap-3 tnum">
                      {report.platforms.map((plat) => (
                        <span key={plat.platform} className="inline-flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-xs" style={{ backgroundColor: PLATFORM_COLOR[plat.platform] }} />
                          <span className="text-[#6B7280] dark:text-zinc-400">{plat.platform}</span>
                          <span className="font-semibold text-[#111827] dark:text-zinc-100">{plat.successRatePct}%</span>
                        </span>
                      ))}
                    </div>
                    <div className="w-20 h-1.5 rounded bg-[#E4E7EC] dark:bg-[#1C1C23] overflow-hidden flex" aria-hidden="true">
                      {report.platforms.map((plat) => (
                        <div
                          key={plat.platform}
                          className="h-full transition-all duration-500"
                          style={{
                            width: `${totalPlatformEvents > 0 ? Math.max(4, (plat.totalEvents / totalPlatformEvents) * 100) : 33.3}%`,
                            backgroundColor: PLATFORM_COLOR[plat.platform],
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <span className="text-[#6B7280] dark:text-zinc-400 tnum font-medium">
                    {totalPlatformEvents.toLocaleString()} events · {report.pipelineStats.emptyRunPct}% empty · Sync {fmtTime(report.databaseStats.newestSnapshotAt)}
                  </span>
                </div>
              )}

              {/* Interactive Platform Sparkline Cards */}
              <div className="p-6 sm:p-7 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                {(report?.platforms || []).map((plat) => {
                  const color = PLATFORM_COLOR[plat.platform] || "#2F65D9";
                  const seriesVals = (report?.throughputSeries || []).map((pt) =>
                    plat.platform === "X"
                      ? pt.xEvents
                      : plat.platform === "Reddit"
                        ? pt.redditEvents
                        : plat.platform === "YouTube"
                          ? (pt.youtubeEvents ?? 0)
                          : pt.telegramEvents
                  );
                  const isFiltered = platformFilter === plat.platform;
                  const platAttn: AttentionLevel =
                    plat.status === "critical" ? "critical" : plat.status === "warning" ? "warning" : "none";
                  const platDoc =
                    plat.platform === "X"
                      ? METRIC_DOCS.platformX
                      : plat.platform === "Reddit"
                        ? METRIC_DOCS.platformReddit
                        : plat.platform === "YouTube"
                          ? METRIC_DOCS.platformYoutube
                          : METRIC_DOCS.platformTelegram;
                  const platAttnNote =
                    platAttn !== "none"
                      ? `${plat.platform} success ${plat.successRatePct}% (${plat.errorCount} errors · 429 risk ${plat.rateLimitProbabilityPct}%).${plat.lastError ? ` ${cleanErrorSummary(plat.lastError)}` : ""}`
                      : null;

                  return (
                    <div
                      key={plat.platform}
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        setPlatformFilter((prev) => (prev === plat.platform ? "all" : plat.platform))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setPlatformFilter((prev) => (prev === plat.platform ? "all" : plat.platform));
                        }
                      }}
                      title="Click to filter chart by platform"
                      className={`${tileSurface(platAttn)} p-4 text-left flex flex-col justify-between cursor-pointer ${
                        isFiltered && platAttn === "none" ? "border-[#2F65D9] dark:border-[#4F86F7] ring-1 ring-[#2F65D9]/25 dark:ring-[#4F86F7]/30" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2.5 w-full">
                        <div className="inline-flex items-center gap-1.5">
                          <PlatformIcon platform={plat.platform} size="xs" shape="rounded" customBg={plat.platform === "X" ? undefined : color} />
                          <span className="text-[13.5px] font-bold text-[#111827] dark:text-zinc-100">{plat.platform}</span>
                          <EngravedInfo
                            id={`plat-${plat.platform}`}
                            doc={platDoc}
                            attention={platAttn}
                            attentionNote={platAttnNote}
                          />
                        </div>
                        <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold tnum ${PILL_BADGE[plat.status]}`}>
                          {plat.successRatePct}%
                        </span>
                      </div>

                      <PlatformMiniSpark values={seriesVals} color={color} />

                      <div className="mt-2.5 pt-2 border-t border-[#F0F2F5] dark:border-[#212127] flex items-center justify-between text-[11px] text-[#5B6472] dark:text-zinc-400 tnum w-full">
                        <span>
                          {plat.successCount} ok · {plat.errorCount} err
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-[#111827] dark:text-zinc-100">
                          <MiniRiskArc pct={plat.rateLimitProbabilityPct} color={riskColor(plat.rateLimitProbabilityPct)} />
                          {fmtCompact(plat.totalEvents)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Right 4 Cols: Spotlight Subsystem & Queue Inspector */}
            <aside className={`${slabSurface(attn.topologyPane.level)} lg:col-span-4 flex flex-col justify-between`}>
              <div>
                <div className="px-6 py-5 border-b border-[#EEF0F4] dark:border-[#212127] flex items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                        Topology
                      </p>
                      <EngravedInfo
                        id="topologyPane"
                        doc={METRIC_DOCS.topologyPane}
                        align="right"
                        attention={attn.topologyPane.level}
                        attentionNote={attn.topologyPane.note}
                      />
                    </div>
                    <h2 className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                      {spotlightTab === "nodes" ? `Subsystems (${report?.components.length ?? 5})` : `BullMQ Queues (${report?.queues.length ?? 5})`}
                    </h2>
                  </div>

                  {(!report?.monitored || report.monitored.workers) && (
                    <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                      {(["nodes", "queues"] as const).map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => setSpotlightTab(tab)}
                          className={`px-2.5 py-1 rounded-md font-medium capitalize cursor-pointer transition-all ${
                            spotlightTab === tab
                              ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                              : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                          }`}
                        >
                          {tab}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {spotlightTab === "nodes" ? (
                  <div className="divide-y divide-[#F0F2F5] dark:divide-[#202027]">
                    {(report?.components || []).map((comp, idx) => {
                      const active = selectedCompId === comp.id;
                      const latBar = comp.latencyMs !== null ? Math.min(100, Math.max(8, (comp.latencyMs / 800) * 100)) : 28;
                      return (
                        <div
                          key={comp.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedCompId((prev) => (prev === comp.id ? null : comp.id))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedCompId((prev) => (prev === comp.id ? null : comp.id));
                            }
                          }}
                          className={`px-6 py-4 transition-colors cursor-pointer ${
                            active
                              ? "bg-[#F5F8FF] dark:bg-[#192133] border-l-[3px] border-l-[#2F65D9]"
                              : comp.status !== "healthy"
                                ? "border-l-[2px] border-l-[#B8CEF5] dark:border-l-[#3A5A9E] hover:bg-[#FAFBFD] dark:hover:bg-[#18181D]"
                                : "hover:bg-[#FAFBFD] dark:hover:bg-[#18181D] border-l-[3px] border-l-transparent"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <span className="text-[12px] font-semibold text-[#838C9B] dark:text-zinc-400 tnum mt-0.5">
                                {idx + 1}
                              </span>
                              <div className="min-w-0">
                                <p className={`text-[14px] font-bold truncate ${active ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#111827] dark:text-zinc-100"}`}>
                                  {comp.name}
                                </p>
                                <p className="text-[12px] text-[#5B6472] dark:text-zinc-400 truncate mt-0.5 tnum">
                                  {comp.headline}
                                </p>
                              </div>
                            </div>

                            <div className="text-right shrink-0 tnum">
                              <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-[#111827] dark:text-zinc-100">
                                {comp.status !== "healthy" && (
                                  <SlantedSignalBadge
                                    label={comp.status === "critical" ? "Down" : "Warn"}
                                    variant={comp.status === "critical" ? "negative" : "mixed"}
                                    size="xs"
                                  />
                                )}
                                {comp.latencyMs !== null ? `${comp.latencyMs}ms` : "Async"}
                              </span>
                              <div className="mt-1.5 w-14 h-1 rounded-full bg-[#E9EDF5] dark:bg-[#1C1C23] overflow-hidden ml-auto">
                                <div
                                  className={`h-full rounded-full ${
                                    comp.status === "critical" ? "bg-[#C0362C]" : "bg-[#2F65D9]"
                                  }`}
                                  style={{ width: `${latBar}%` }}
                                />
                              </div>
                            </div>
                          </div>

                          <div className="health-accordion" data-open={active}>
                            <div>
                              <div className="mt-3 pl-5 flex flex-wrap gap-1.5 text-[10.5px] tnum">
                                {Object.entries(comp.details).map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="px-2 py-0.5 rounded bg-white dark:bg-[#16161B] border border-[#E2E7F0] dark:border-[#25252C] text-[#334155] dark:text-zinc-300"
                                  >
                                    {k}: {v === null ? "—" : String(v)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-6 space-y-4">
                    {(report?.queues || []).map((q) => {
                      const activeW = ((q.active + q.wait + q.delayed + q.prioritized) / maxQueueCount) * 100;
                      const failedW = (q.failed / maxQueueCount) * 100;
                      const parts: string[] = [];
                      if (q.active > 0) parts.push(`${q.active} active`);
                      if (q.wait > 0) parts.push(`${q.wait} wait`);
                      if (q.failed > 0) parts.push(`${q.failed} failed`);
                      return (
                        <div
                          key={q.name}
                          className={`space-y-1.5 ${
                            q.failed > 0
                              ? "rounded-lg border border-[#B8CEF5] dark:border-[#3A5A9E] p-2.5"
                              : q.wait > 25
                                ? "rounded-lg border border-[#CFDDF5] dark:border-[#2E4678] p-2.5"
                                : ""
                          }`}
                        >
                          <div className="flex items-center justify-between text-[12.5px] tnum">
                            <span className="font-semibold text-[#111827] dark:text-zinc-100">{q.name}</span>
                            <span className="text-[#5B6472] dark:text-zinc-400">
                              {parts.length > 0 ? parts.join(" · ") : "Idle"}
                            </span>
                          </div>
                          <div className="h-2 w-full rounded-full bg-[#EEF1F6] dark:bg-[#1C1C23] overflow-hidden flex">
                            <div
                              className={`h-full rounded-full transition-all duration-700 ${
                                q.active > 0 ? "health-active-shimmer" : "bg-[#2F65D9]"
                              }`}
                              style={{ width: `${activeW}%` }}
                            />
                            <div className="h-full bg-[#C0362C] rounded-full" style={{ width: `${failedW}%` }} />
                          </div>
                          {(q.completedCount > 0 || q.failedTotalCount > 0) && (
                            <div className="flex items-center justify-between text-[10.5px] text-[#838C9B] dark:text-zinc-400 tnum">
                              <span>
                                {q.completedCount} done{q.stalledCount > 0 ? ` · ${q.stalledCount} stalled` : ""}
                              </span>
                              <span>
                                {q.avgExecMs !== null ? `avg ${(q.avgExecMs / 1000).toFixed(1)}s` : "—"}
                                {q.avgWaitMs !== null ? ` · wait ${q.avgWaitMs}ms` : ""}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="px-6 py-4 bg-[#FAFBFD] dark:bg-[#0E0E12] border-t border-[#EEF0F4] dark:border-[#212127] rounded-b-2xl flex items-center justify-between text-[11.5px] text-[#5B6472] dark:text-zinc-400 tnum">
                <span>
                  Redis: <strong className="text-[#111827] dark:text-zinc-100">{report?.cacheStats.usedMemoryHuman || "—"}</strong>
                  {report?.cacheStats.connectedClients != null && ` · ${report.cacheStats.connectedClients} clients`}
                </span>
                <button
                  type="button"
                  onClick={() => setSpotlightTab((t) => (t === "nodes" ? "queues" : "nodes"))}
                  className="font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:underline cursor-pointer"
                >
                  {spotlightTab === "nodes" ? "Queues →" : "Nodes →"}
                </button>
              </div>
            </aside>
          </div>

          {/* Row 3: Unified Pipeline Execution (Workers | Producer) + Data & Cache Engines (Neon DB | Redis Cache) */}
          {report && (
            <div className="relative z-[10] grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
              {/* Left 6 Cols: Pipeline Execution (Workers | Producer) */}
              <section className={`${slabSurface(attn.executionPane.level)} p-6 sm:p-7 flex flex-col justify-between`}>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                          Runtime &amp; Dispatch
                        </p>
                        <EngravedInfo
                          id="executionPane"
                          doc={execTab === "workers" ? METRIC_DOCS.workerEngine : METRIC_DOCS.producerEngine}
                          attention={attn.executionPane.level}
                          attentionNote={attn.executionPane.note}
                        />
                      </div>
                      <h2 className="text-[17px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                        {execTab === "workers" ? "BullMQ Worker Execution" : "Stream Producer Dispatch"}
                      </h2>
                    </div>

                    {(!report.monitored || report.monitored.workers) && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[10.5px] font-semibold px-2.5 py-0.5 rounded-full border tnum ${
                            (execTab === "workers" ? report.workerStats.alive : report.producerStats.alive)
                              ? PILL_BADGE.healthy
                              : PILL_BADGE[execTab === "workers" ? report.workerStats.status : report.producerStats.status]
                          }`}
                        >
                          {execTab === "workers"
                            ? report.workerStats.alive
                              ? `HB ${report.workerStats.heartbeatAgeSec ?? 0}s`
                              : report.workerStats.lastHeartbeatAt
                                ? `${fmtDuration(report.workerStats.heartbeatAgeSec)} ago`
                                : "Warming"
                            : report.producerStats.alive
                              ? `HB ${report.producerStats.heartbeatAgeSec ?? 0}s`
                              : report.producerStats.lastHeartbeatAt
                                ? `${fmtDuration(report.producerStats.heartbeatAgeSec)} ago`
                                : "Warming"}
                        </span>

                        <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                          {(["workers", "producer"] as const).map((tab) => (
                            <button
                              key={tab}
                              type="button"
                              onClick={() => setExecTab(tab)}
                              className={`px-2.5 py-1 rounded-md font-medium capitalize cursor-pointer transition-all ${
                                execTab === tab
                                  ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                                  : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                              }`}
                            >
                              {tab}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {report.monitored?.workers === false ? (
                    <div className="py-10 px-4 text-center rounded-xl border border-dashed border-[#DCE3EE] dark:border-[#27272E] bg-[#F8FAFD] dark:bg-[#0E0E12] text-[12.5px] text-[#64748B] dark:text-zinc-400">
                      BullMQ workers and stream producer run on the local ingestion host and are not probed from Vercel cloud deployments.
                    </div>
                  ) : execTab === "workers" ? (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tnum">
                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Completed</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {fmtCompact(report.workerStats.totalCompleted)}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            {report.workerStats.successRatePct != null ? `${report.workerStats.successRatePct}% ok` : "No jobs yet"}
                          </p>
                        </div>

                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Avg Exec</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {report.workerStats.avgJobExecMs != null
                              ? report.workerStats.avgJobExecMs >= 1000
                                ? `${(report.workerStats.avgJobExecMs / 1000).toFixed(1)}s`
                                : `${report.workerStats.avgJobExecMs} ms`
                              : "—"}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            Wait {report.workerStats.avgQueueWaitMs != null ? `${report.workerStats.avgQueueWaitMs}ms` : "—"}
                          </p>
                        </div>

                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Last Job</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {report.workerStats.lastCompletedMs != null
                              ? report.workerStats.lastCompletedMs >= 1000
                                ? `${(report.workerStats.lastCompletedMs / 1000).toFixed(1)}s`
                                : `${report.workerStats.lastCompletedMs} ms`
                              : "—"}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5 truncate">
                            {report.workerStats.lastCompletedQueue ? report.workerStats.lastCompletedQueue.replace(/Queue$/, "") : "Idle"}
                          </p>
                        </div>

                        <div className={`${tileSurface(report.workerStats.totalFailed > 0 || report.workerStats.totalStalled > 0 ? "warning" : "none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Fail / Stall</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {report.workerStats.totalFailed} / {report.workerStats.totalStalled}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            {report.workerStats.rssMb != null ? `${report.workerStats.rssMb} MB RSS` : "—"}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 pt-3.5 border-t border-[#EEF0F4] dark:border-[#212127] grid grid-cols-5 gap-2 text-center tnum">
                        {report.queues.map((q) => {
                          const shortName = q.name.replace(/Queue$/, "");
                          return (
                            <button
                              key={q.name}
                              type="button"
                              onClick={() => setSpotlightTab("queues")}
                              className="rounded-lg bg-[#F7F9FC] dark:bg-[#141419] border border-[#EAEFF6] dark:border-[#232329] hover:border-[#C5D5F0] dark:hover:border-[#3A5A9E] px-1.5 py-2 transition-colors cursor-pointer"
                              title={`Inspect ${q.name} in Topology`}
                            >
                              <p className="text-[10px] font-semibold text-[#5B6472] dark:text-zinc-400 truncate">{shortName}</p>
                              <p className="text-[12px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                                {q.avgExecMs != null
                                  ? q.avgExecMs >= 1000
                                    ? `${(q.avgExecMs / 1000).toFixed(1)}s`
                                    : `${q.avgExecMs}ms`
                                  : q.active > 0
                                    ? "Run"
                                    : "—"}
                              </p>
                              <p className="text-[9.5px] text-[#838C9B] dark:text-zinc-400 mt-0.5">{q.completedCount} ok</p>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tnum">
                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Flows Sent</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {fmtCompact(report.producerStats.totalFlowsDispatched)}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            {fmtCompact(report.producerStats.totalEventsDispatched)} ev total
                          </p>
                        </div>

                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Poll Speed</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {report.producerStats.avgPollMs != null ? `${report.producerStats.avgPollMs} ms` : "—"}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            Last {report.producerStats.lastPollDurationMs != null ? `${report.producerStats.lastPollDurationMs}ms` : "—"}
                          </p>
                        </div>

                        <div className={`${tileSurface("none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Stream Lag</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {report.producerStats.lastStreamLagMs != null
                              ? report.producerStats.lastStreamLagMs >= 1000
                                ? `${(report.producerStats.lastStreamLagMs / 1000).toFixed(1)}s`
                                : `${report.producerStats.lastStreamLagMs} ms`
                              : "—"}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            {report.producerStats.lastDispatchFlows > 0
                              ? `Batch ${report.producerStats.lastDispatchFlows} flows`
                              : `Poll ${Math.round(report.producerStats.pollIntervalMs / 1000)}s`}
                          </p>
                        </div>

                        <div className={`${tileSurface(report.producerStats.status !== "healthy" || report.producerStats.validationFailures > 0 ? "warning" : "none")} p-3`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Polls / Reclaim</p>
                          <p className="text-[16px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                            {fmtCompact(report.producerStats.totalPolls)}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280] dark:text-zinc-400 mt-0.5">
                            {report.producerStats.reclaimedPending} recl · {report.producerStats.failedPolls} err
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 pt-3.5 border-t border-[#EEF0F4] dark:border-[#212127] grid grid-cols-3 gap-2.5 text-[11px] tnum">
                        <div className="rounded-lg bg-[#F7F9FC] dark:bg-[#141419] border border-[#EAEFF6] dark:border-[#232329] px-3 py-2">
                          <span className="text-[#838C9B] dark:text-zinc-400">Dispatched Polls</span>
                          <p className="font-semibold text-[#111827] dark:text-zinc-100 mt-0.5">{report.producerStats.dispatchedPolls} active / {report.producerStats.emptyPolls} empty</p>
                        </div>
                        <div className="rounded-lg bg-[#F7F9FC] dark:bg-[#141419] border border-[#EAEFF6] dark:border-[#232329] px-3 py-2">
                          <span className="text-[#838C9B] dark:text-zinc-400">Schema Rejects</span>
                          <p className="font-semibold text-[#111827] dark:text-zinc-100 mt-0.5">{report.producerStats.validationFailures} invalid</p>
                        </div>
                        <div className="rounded-lg bg-[#F7F9FC] dark:bg-[#141419] border border-[#EAEFF6] dark:border-[#232329] px-3 py-2">
                          <span className="text-[#838C9B] dark:text-zinc-400">Batch Cap</span>
                          <p className="font-semibold text-[#111827] dark:text-zinc-100 mt-0.5">≤{report.producerStats.batchLimit} / poll</p>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {(!report.monitored || report.monitored.workers) && (
                  <div className="mt-4 pt-3 border-t border-[#EEF0F4] dark:border-[#212127] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B7280] dark:text-zinc-400 tnum">
                    {execTab === "workers" ? (
                      <>
                        <span>
                          Last job at <strong className="text-[#111827] dark:text-zinc-100">{fmtTime(report.workerStats.lastCompletedAt)}</strong>
                        </span>
                        <span>
                          Concurrency: S={report.workerStats.concurrencies.sentiment ?? "—"} · A={report.workerStats.concurrencies.analytics ?? "—"} · DB={report.workerStats.concurrencies.database ?? "—"}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          Last dispatch: <strong className="text-[#111827] dark:text-zinc-100">{fmtTime(report.producerStats.lastDispatchAt)}</strong>
                        </span>
                        <span>
                          Producer RSS: {report.producerStats.rssMb != null ? `${report.producerStats.rssMb} MB` : "—"} · {report.producerStats.lastDispatchEvents} ev last
                        </span>
                      </>
                    )}
                  </div>
                )}
              </section>

              {/* Right 6 Cols: Unified Data & Cache Engines (Neon DB | Redis Cache) */}
              <section className={`${slabSurface(attn.storagePane.level)} p-6 sm:p-7 flex flex-col justify-between`}>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                          Storage &amp; Memory
                        </p>
                        <EngravedInfo
                          id="storagePane"
                          doc={storageTab === "neon" ? METRIC_DOCS.neonHealth : METRIC_DOCS.redisHealth}
                          align="right"
                          attention={attn.storagePane.level}
                          attentionNote={attn.storagePane.note}
                        />
                      </div>
                      <h2 className="text-[17px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                        {storageTab === "neon" ? "Neon PostgreSQL & Tables" : "Redis Cache Internals"}
                      </h2>
                    </div>

                    {(!report.monitored || report.monitored.redis) && (
                      <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                        {(
                          [
                            ["neon", "Neon DB"],
                            ["redis", "Redis Cache"],
                          ] as const
                        ).map(([t, label]) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setStorageTab(t)}
                            className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-all ${
                              storageTab === t
                                ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                                : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {storageTab === "neon" ? (
                    <>
                      <div className="space-y-2.5 tnum">
                        {dbTableRows.map((row) => (
                          <div key={row.label} className="space-y-1">
                            <div className="flex items-center justify-between text-[11.5px]">
                              <span className="font-semibold text-[#111827] dark:text-zinc-100">{row.label}</span>
                              <span className="font-semibold text-[#334155] dark:text-zinc-300">{row.value.toLocaleString()} rows</span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-[#EEF1F6] dark:bg-[#1C1C23] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-700 ease-out"
                                style={{
                                  width: `${Math.max(2, (row.value / maxDbTableVal) * 100)}%`,
                                  backgroundColor: row.color,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="mt-4 pt-3.5 border-t border-[#EEF0F4] dark:border-[#212127] grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center tnum">
                        <div className={`${tileSurface("none")} py-2 px-2`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">DB Size</p>
                          <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                            {report.databaseStats.dbSizeMb != null ? `${report.databaseStats.dbSizeMb} MB` : "—"}
                          </p>
                        </div>
                        <div className={`${tileSurface(attn.bufferHit.level)} py-2 px-2`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Buffer Hit</p>
                          <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                            {report.databaseStats.bufferHitPct != null ? `${report.databaseStats.bufferHitPct}%` : "—"}
                          </p>
                        </div>
                        <div className={`${tileSurface(report.databaseStats.deadlocks > 0 || attn.deadTuples.level !== "none" ? "warning" : "none")} py-2 px-2`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Dead / Locks</p>
                          <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                            {fmtCompact(report.databaseStats.deadTuples)} / {report.databaseStats.deadlocks}
                          </p>
                        </div>
                        <div className={`${tileSurface(attn.commitRate.level)} py-2 px-2`}>
                          <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Commit Rate</p>
                          <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                            {report.databaseStats.commitRatePct != null ? `${report.databaseStats.commitRatePct}%` : "—"}
                          </p>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      {(() => {
                        const hits = report.cacheStats.keyspaceHits;
                        const misses = report.cacheStats.keyspaceMisses;
                        const totalLookups = Math.max(1, hits + misses);
                        const hitBarW = Math.round((hits / totalLookups) * 100);
                        return (
                          <div className="space-y-4 tnum">
                            <div className="rounded-xl bg-[#FAFBFD] dark:bg-[#141419] border border-[#E6EBF3] dark:border-[#232329] p-4 space-y-2">
                              <div className="flex items-center justify-between text-[12px]">
                                <span className="font-semibold text-[#111827] dark:text-zinc-100">Keyspace Hit Ratio</span>
                                <span className="font-bold text-[#111827] dark:text-zinc-100">
                                  {report.cacheStats.hitRatePct != null ? `${report.cacheStats.hitRatePct}%` : "—"}
                                </span>
                              </div>
                              <div className="h-2.5 w-full rounded-full bg-[#E5EAF2] dark:bg-[#1C1C23] overflow-hidden flex">
                                <div
                                  className="h-full bg-[#2F65D9] dark:bg-[#4F86F7] transition-all duration-700"
                                  style={{ width: `${hitBarW}%` }}
                                />
                              </div>
                              <div className="flex items-center justify-between text-[11px] text-[#6B7280] dark:text-zinc-400">
                                <span>{hits.toLocaleString()} hits</span>
                                <span>{misses.toLocaleString()} misses</span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                              <div className={`${tileSurface(attn.redisHealth.level)} py-2.5 px-2`}>
                                <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Memory</p>
                                <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                                  {report.cacheStats.usedMemoryHuman || "—"}
                                </p>
                              </div>
                              <div className={`${tileSurface(report.cacheStats.evictedKeys > 0 ? "warning" : "none")} py-2.5 px-2`}>
                                <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Evictions</p>
                                <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                                  {report.cacheStats.evictedKeys}
                                </p>
                              </div>
                              <div className={`${tileSurface("none")} py-2.5 px-2`}>
                                <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Expired</p>
                                <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                                  {fmtCompact(report.cacheStats.expiredKeys)}
                                </p>
                              </div>
                              <div className={`${tileSurface((report.cacheStats.memFragRatio ?? 1) > 1.8 ? "warning" : "none")} py-2.5 px-2`}>
                                <p className="text-[10px] uppercase tracking-wider text-[#838C9B] dark:text-zinc-400 font-semibold">Frag Ratio</p>
                                <p className="text-[14px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                                  {report.cacheStats.memFragRatio != null ? `${report.cacheStats.memFragRatio}x` : "—"}
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>

                <div className="mt-4 pt-3 border-t border-[#EEF0F4] dark:border-[#212127] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B7280] dark:text-zinc-400 tnum">
                  {storageTab === "neon" ? (
                    <>
                      <span>
                        RTT {pgLatencyMs != null ? `${pgLatencyMs}ms` : "—"} · {report.databaseStats.activeBackends ?? "—"} active backends
                      </span>
                      <span>
                        Pool {report.runtimeStats.pgPoolIdle}/{report.runtimeStats.pgPoolTotal} idle · {report.cacheStats.v2Keys} Redis keys
                      </span>
                    </>
                  ) : (
                    <>
                      <span>
                        {report.cacheStats.opsPerSec != null ? `${report.cacheStats.opsPerSec} ops/sec` : "0 ops/sec"} · {report.cacheStats.connectedClients ?? 0} clients
                      </span>
                      <span>
                        {report.cacheStats.v2Keys} keys · SWR lag {report.cacheStats.cacheLagSec ?? 0}s
                      </span>
                    </>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* Row 4: AI Quotas & Key Pools (5 cols) + Unified Diagnostics: Logs | Findings (7 cols) */}
          <div className="relative z-[5] grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* AI Quotas */}
            <section className={`${slabSurface(attn.aiQuotas.level)} lg:col-span-5 flex flex-col justify-between`}>
              <div>
                <div className="px-6 sm:px-7 pt-6 pb-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                        Credits &amp; Rotation
                      </p>
                      <EngravedInfo
                        id="aiQuotas"
                        doc={METRIC_DOCS.aiQuotas}
                        attention={attn.aiQuotas.level}
                        attentionNote={attn.aiQuotas.note}
                      />
                    </div>
                    <h2 className="text-[17px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                      AI Quotas &amp; Key Pools
                    </h2>
                  </div>

                  <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                    {(["all", "gemini", "fallback"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setLlmFilter(f)}
                        className={`px-2.5 py-1 rounded-md font-medium capitalize cursor-pointer transition-all ${
                          llmFilter === f
                            ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                            : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Call Mix Strip */}
                {report && report.llmQuotas.length > 0 && (() => {
                  const total = Math.max(1, report.llmQuotas.reduce((s, l) => s + l.totalCalls, 0));
                  const barColors = ["#2F65D9", "#60A5FA", "#64748B", "#CBD5E1"];
                  return (
                    <div className="px-6 sm:px-7 py-2.5 bg-[#FAFBFD] dark:bg-[#0E0E12] border-y border-[#EEF0F4] dark:border-[#212127] flex items-center justify-between gap-3">
                      <div className="flex-1 h-1.5 rounded-full bg-[#E9EDF5] dark:bg-[#1C1C23] overflow-hidden flex">
                        {report.llmQuotas.map((llm, idx) => (
                          <div
                            key={llm.provider}
                            title={`${llm.provider}: ${llm.totalCalls} calls`}
                            className="h-full transition-all duration-700"
                            style={{
                              width: `${Math.max(2, (llm.totalCalls / total) * 100)}%`,
                              backgroundColor: barColors[idx % barColors.length],
                            }}
                          />
                        ))}
                      </div>
                      <span className="text-[11px] font-semibold text-[#5B6472] dark:text-zinc-400 tnum shrink-0">
                        {fmtCompact(total)} calls total
                      </span>
                    </div>
                  );
                })()}

                <div className="divide-y divide-[#EEF0F4] dark:divide-[#202027] px-6 sm:px-7">
                  {report?.monitored?.redis === false && filteredLlm.length === 0 ? (
                    <div className="py-8 text-center text-[12.5px] text-[#64748B] dark:text-zinc-400">
                      LLM quota &amp; key cooldown telemetry is tracked on the local ingestion host and skipped in Vercel deployment mode.
                    </div>
                  ) : null}
                  {filteredLlm.map((llm) => {
                    const riskCol = riskColor(llm.rateLimitProbabilityPct);
                    const keysTotal = llm.configuredKeys ?? 0;
                    const keysCooling = llm.coolingKeys ?? 0;
                    const errKey = `llm:${llm.provider}`;
                    const errExpanded = expandedErrorKey === errKey;
                    const showLastErr = Boolean(llm.lastError && llm.status !== "healthy");
                    const avgTok = llm.totalCalls > 0 ? Math.round(llm.tokensUsed / llm.totalCalls) : 0;
                    const successPct =
                      llm.totalCalls > 0 ? Math.round((llm.successCalls / llm.totalCalls) * 100) : 100;

                    const llmNeedsAttn = llm.status !== "healthy" || keysCooling > 0;

                    return (
                      <div
                        key={llm.provider}
                        className={`py-3.5 ${
                          llmNeedsAttn
                            ? "-mx-6 sm:-mx-7 px-6 sm:px-7 border-l-2 border-l-[#C5D6F4] dark:border-l-[#3A5A9E]"
                            : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <SlantedSignalBadge
                              label={llm.status === "critical" ? "Down" : llm.status === "warning" ? "Cooling" : "Live"}
                              variant={llm.status === "critical" ? "negative" : llm.status === "warning" ? "mixed" : "positive"}
                              size="xs"
                            />
                            <span className="font-bold text-[13.5px] text-[#111827] dark:text-zinc-100 truncate">{llm.provider}</span>
                            <span className="text-[11px] font-medium text-[#838C9B] dark:text-zinc-400 truncate">{llm.model}</span>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <KeyPoolLeds total={keysTotal} cooling={keysCooling} />
                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#111827] dark:text-zinc-100 tnum">
                              <MiniRiskArc pct={llm.rateLimitProbabilityPct} color={riskCol} />
                              {llm.rateLimitProbabilityPct}%
                            </span>
                          </div>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#6B7280] dark:text-zinc-400 tnum">
                          <span>
                            {llm.totalCalls} calls · {fmtCompact(llm.tokensUsed)} tok · ~{fmtCompact(avgTok)}/call · {successPct}% ok
                            {llm.errors429 > 0 && llm.status !== "healthy" && (
                              <span className="text-[#C0362C] dark:text-rose-400 font-medium"> · {llm.errors429}× 429</span>
                            )}
                          </span>

                          <div className="flex items-center gap-2.5 shrink-0">
                            {showLastErr && (
                              <button
                                type="button"
                                onClick={() => setExpandedErrorKey((p) => (p === errKey ? null : errKey))}
                                className="text-[11px] font-medium text-[#C0362C] dark:text-rose-400 hover:underline cursor-pointer"
                              >
                                {errExpanded ? "Hide ▾" : "Error ▸"}
                              </button>
                            )}
                            <span className="text-[#838C9B] dark:text-zinc-400">
                              {keysTotal > 0 ? `${Math.max(0, keysTotal - keysCooling)}/${keysTotal} active` : "Standby"}
                            </span>
                          </div>
                        </div>

                        {showLastErr && (
                          <div className="health-accordion" data-open={errExpanded}>
                            <div>
                              <p className="mt-2 text-[11px] font-mono text-[#334155] dark:text-zinc-300 bg-[#F8FAFD] dark:bg-[#0E0E12] border border-[#E5EAF2] dark:border-[#232329] rounded-lg p-2 break-words">
                                {cleanErrorSummary(llm.lastError || "")}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Unified Diagnostics & Logs (Logs | Findings) */}
            <section className={`${slabSurface(attn.diagnosticsPane.level)} lg:col-span-7 p-6 sm:p-7`}>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                        Diagnostics &amp; Events
                      </p>
                      <EngravedInfo
                        id="diagnosticsPane"
                        doc={METRIC_DOCS.diagnosticsPane}
                        attention={attn.diagnosticsPane.level}
                        attentionNote={attn.diagnosticsPane.note}
                      />
                    </div>
                    <h2 className="text-[17px] font-bold text-[#111827] dark:text-zinc-100 mt-0.5">
                      {diagTab === "logs" ? "Incidents & Logs" : "Automated Findings"}
                    </h2>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                    <button
                      type="button"
                      onClick={() => setDiagTab("logs")}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-all tnum ${
                        diagTab === "logs"
                          ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                          : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                      }`}
                    >
                      Logs ({logViewMode === "grouped" ? groupedLogs.length : filteredLogs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiagTab("findings")}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-all tnum ${
                        diagTab === "findings"
                          ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                          : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                      }`}
                    >
                      Findings ({activeAlertsCount > 0 ? `${activeAlertsCount} active` : report?.findings.length ?? 0})
                    </button>
                  </div>

                  {diagTab === "findings" ? (
                    report && report.findings.length > activeAlertsCount && (
                      <button
                        type="button"
                        onClick={() => setShowAllFindings((v) => !v)}
                        className="text-[12px] font-medium text-[#2F65D9] dark:text-[#7AA4FF] hover:underline cursor-pointer"
                      >
                        {showAllFindings ? "Alerts only" : `All (${report.findings.length})`}
                      </button>
                    )
                  ) : (
                    <>
                      <input
                        type="search"
                        value={logQuery}
                        onChange={(e) => setLogQuery(e.target.value)}
                        placeholder="Filter logs..."
                        aria-label="Filter telemetry logs"
                        className="w-32 sm:w-36 px-2.5 py-1 rounded-lg bg-[#F8FAFD] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] focus:border-[#2F65D9] dark:focus:border-[#4F86F7] outline-none text-[12px] text-[#111827] dark:text-zinc-100 placeholder:text-[#94A3B8] dark:placeholder:text-zinc-500"
                      />

                      <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                        {(["grouped", "stream"] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setLogViewMode(mode)}
                            className={`px-2 py-1 rounded-md font-medium capitalize cursor-pointer transition-all ${
                              logViewMode === mode
                                ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                                : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>

                      <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]">
                        {(["all", "error", "warning"] as const).map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setLogFilter(lvl)}
                            className={`px-2 py-1 rounded-md font-medium capitalize cursor-pointer transition-all ${
                              logFilter === lvl
                                ? "bg-white dark:bg-[#1A1A20] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507]"
                                : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-100"
                            }`}
                          >
                            {lvl}
                          </button>
                        ))}
                      </div>

                      {(logViewMode === "grouped" ? groupedLogs.length > 5 : filteredLogs.length > 6) && (
                        <button
                          type="button"
                          onClick={() => setShowAllLogs((v) => !v)}
                          className="text-[12px] font-medium text-[#2F65D9] dark:text-[#7AA4FF] hover:underline cursor-pointer"
                        >
                          {showAllLogs
                            ? "Collapse"
                            : `All (${logViewMode === "grouped" ? groupedLogs.length : filteredLogs.length})`}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {diagTab === "findings" ? (
                <div className="divide-y divide-[#EEF0F4] dark:divide-[#202027]">
                  {visibleFindings.map((item) => {
                    const isOpen = expandedFindingId === item.id;
                    return (
                      <div key={item.id} className="py-3 first:pt-1 last:pb-1">
                        <button
                          type="button"
                          onClick={() => setExpandedFindingId((p) => (p === item.id ? null : item.id))}
                          className="w-full flex items-center justify-between gap-2.5 text-left group cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <SlantedSignalBadge
                              label={item.severity === "critical" ? "Alert" : item.severity === "warning" ? "Warn" : "OK"}
                              variant={item.severity === "critical" ? "negative" : item.severity === "warning" ? "mixed" : "positive"}
                              size="xs"
                            />
                            <div className="min-w-0">
                              <p className="text-[13px] font-semibold text-[#111827] dark:text-zinc-100 group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] truncate">
                                {item.title}
                              </p>
                              <p className="text-[11px] text-[#838C9B] dark:text-zinc-400">{item.component}</p>
                            </div>
                          </div>
                          <span className="text-[11px] text-[#838C9B] dark:text-zinc-400 shrink-0">{isOpen ? "▾" : "▸"}</span>
                        </button>
                        <div className="health-accordion" data-open={isOpen}>
                          <div>
                            <div className="mt-2.5 pl-4.5 space-y-1.5">
                              <p className="text-[12.5px] text-[#5B6472] dark:text-zinc-300 leading-relaxed">
                                {cleanErrorSummary(item.summary)}
                              </p>
                              <p className="text-[12px] text-[#2F65D9] dark:text-[#7AA4FF] font-medium">
                                Next: {item.recommendation}
                              </p>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>

              {filteredLogs.length === 0 ? (
                <div className="rounded-xl border border-[#E5EAF2] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#0E0E12] px-4 py-5 text-center">
                  <p className="text-[13px] font-medium text-[#334155] dark:text-zinc-200">No incidents or matching logs</p>
                  <p className="text-[11.5px] text-[#838C9B] dark:text-zinc-400 mt-0.5">All subsystems operating without matching warnings or errors.</p>
                </div>
              ) : logViewMode === "grouped" ? (
                <div className={`${showAllLogs ? "max-h-[420px] overflow-y-auto overscroll-contain pr-1" : ""} space-y-2.5`}>
                  {displayedGroupedLogs.map((grp) => {
                    const isOpen = expandedLogKey === grp.key;
                    const accentBar =
                      grp.latest.level === "error"
                        ? "bg-[#C0362C]"
                        : grp.latest.level === "warning"
                          ? "bg-[#64748B]"
                          : "bg-[#2F65D9]";
                    const tagColors =
                      grp.latest.level === "error"
                        ? "bg-[#FEF2F2] dark:bg-rose-950/55 text-[#C0362C] dark:text-rose-300 border-[#FECACA] dark:border-rose-500/40"
                        : "bg-[#F1F5F9] dark:bg-[#1A1A20] text-[#334155] dark:text-zinc-300 border-[#DCE2EC] dark:border-[#27272E]";
                    const timeWindow =
                      grp.count > 1 && grp.firstTs !== grp.lastTs
                        ? `${fmtTime(grp.firstTs)} → ${fmtTime(grp.lastTs)}`
                        : fmtTime(grp.lastTs);

                    return (
                      <div
                        key={grp.key}
                        className="relative overflow-hidden rounded-xl border border-[#E2E7F0] dark:border-[#232329] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] shadow-[inset_0_1px_0_#FFFFFF,0_2px_0_#E6EBF3] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_2px_0_#050507] transition-colors hover:border-[#CFD8E6] dark:hover:border-[#364866]"
                      >
                        <span className={`absolute left-0 top-0 bottom-0 w-1 ${accentBar}`} aria-hidden="true" />
                        <button
                          type="button"
                          onClick={() => setExpandedLogKey((prev) => (prev === grp.key ? null : grp.key))}
                          className="w-full text-left pl-4 pr-3.5 py-3 cursor-pointer group"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className={`px-2 py-0.5 rounded-md border text-[10.5px] font-semibold tracking-wide ${tagColors}`}>
                                {grp.human.tag}
                              </span>
                              <span className="text-[11px] font-medium text-[#64748B] dark:text-zinc-400">
                                {grp.latest.source}
                              </span>
                              {grp.count > 1 && (
                                <span className="px-2 py-0.5 rounded-full bg-[#111827] dark:bg-[#2F65D9] text-white text-[10.5px] font-bold tnum">
                                  ×{grp.count}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0 text-[11px] text-[#838C9B] dark:text-zinc-400 tnum">
                              <span className="font-medium">{timeWindow}</span>
                              <span className="text-[#64748B] dark:text-zinc-400 group-hover:text-[#111827] dark:group-hover:text-zinc-100">{isOpen ? "▾" : "▸"}</span>
                            </div>
                          </div>

                          <p className="mt-1.5 text-[12.5px] font-medium text-[#111827] dark:text-zinc-100 leading-snug group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] transition-colors">
                            {grp.human.headline}
                          </p>
                        </button>

                        <div className="health-accordion" data-open={isOpen}>
                          <div>
                            <div className="pl-4 pr-3.5 pb-3.5 pt-1 border-t border-[#F0F3F8] dark:border-[#212127] space-y-2 text-[11.5px]">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[#64748B] dark:text-zinc-400 tnum">
                                <span className="font-mono text-[11px]">Code: {grp.latest.code}</span>
                                <span>
                                  {grp.count} event{grp.count === 1 ? "" : "s"} · Latest {fmtTime(grp.lastTs)}
                                </span>
                              </div>
                              <pre className="rounded-lg bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#E5EAF2] dark:border-[#232329] p-2.5 text-[11px] font-mono text-[#334155] dark:text-zinc-300 whitespace-pre-wrap break-words leading-relaxed">
                                {grp.human.rawText}
                              </pre>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className={`${showAllLogs ? "max-h-[420px] overflow-y-auto overscroll-contain pr-1" : ""} space-y-2`}>
                  {displayedLogs.map((entry, idx) => {
                    const human = humanizeLog(entry);
                    const rowKey = `stream-${entry.ts}-${idx}`;
                    const isOpen = expandedLogKey === rowKey;
                    const accentBar =
                      entry.level === "error"
                        ? "bg-[#C0362C]"
                        : entry.level === "warning"
                          ? "bg-[#64748B]"
                          : "bg-[#2F65D9]";

                    return (
                      <div
                        key={rowKey}
                        className="relative overflow-hidden rounded-xl border border-[#E2E7F0] dark:border-[#232329] bg-[#FAFBFD] dark:bg-[#141419] hover:border-[#CFD8E6] dark:hover:border-[#364866] transition-colors"
                      >
                        <span className={`absolute left-0 top-0 bottom-0 w-1 ${accentBar}`} aria-hidden="true" />
                        <button
                          type="button"
                          onClick={() => setExpandedLogKey((prev) => (prev === rowKey ? null : rowKey))}
                          className="w-full text-left pl-4 pr-3.5 py-2.5 cursor-pointer group"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] tnum">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-[#838C9B] dark:text-zinc-400">{fmtTime(entry.ts)}</span>
                              <span className="px-1.5 py-0.5 rounded bg-white dark:bg-[#1A1A20] border border-[#E5EAF2] dark:border-[#27272E] text-[10.5px] font-semibold text-[#334155] dark:text-zinc-200">
                                {human.tag}
                              </span>
                              <span className="text-[#64748B] dark:text-zinc-400 truncate">{entry.source}</span>
                            </div>
                            <span className="text-[#838C9B] dark:text-zinc-400">{isOpen ? "▾" : "▸"}</span>
                          </div>
                          <p className="mt-1 text-[12px] text-[#111827] dark:text-zinc-100 leading-snug group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF]">
                            {human.headline}
                          </p>
                        </button>
                        <div className="health-accordion" data-open={isOpen}>
                          <div>
                            <div className="pl-4 pr-3.5 pb-3 pt-1 border-t border-[#F0F3F8] dark:border-[#212127]">
                              <pre className="rounded-lg bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#E5EAF2] dark:border-[#232329] p-2.5 text-[11px] font-mono text-[#334155] dark:text-zinc-300 whitespace-pre-wrap break-words">
                                {human.rawText}
                              </pre>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
                </>
              )}
            </section>
          </div>
            </div>
          </div>
        </div>
      </main>
    </div>
    </InfoPopoverContext.Provider>
  );
}

"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { REGIONS, fmt } from "@/lib/data";
import { PlatformIcon } from "@/components/trends/PlatformIcon";
import { TrendMap } from "@/components/trends/TrendMap";
import {
  PrintDossierAppendix,
  PrintDossierHeader,
} from "@/components/trends/PrintDossierAppendix";
import { narrativeClusterToReportTopic } from "@/lib/narrative-report";
import { StickyReportBanner } from "@/components/StickyReportBanner";
import { NarrativeSignals } from "./NarrativeSignals";
import type {
  NarrativeClusterDetail,
  NarrativeGrowthPoint,
} from "@/lib/narratives-service";

function useCountUp(target: number, durationMs = 520): number {
  const [val, setVal] = useState(target);
  const currentRef = useRef(target);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !Number.isFinite(target)) {
      currentRef.current = target;
      setVal(target);
      return;
    }
    const startVal = Number.isFinite(currentRef.current) ? currentRef.current : 0;
    if (startVal === target) {
      setVal(target);
      return;
    }
    const startTime = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(startVal + (target - startVal) * eased);
      currentRef.current = next;
      setVal(next);
      if (t < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);
  return val;
}

function formatDateLabel(iso: string | null | undefined): string {
  if (!iso) return "Recent";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Recent";
  return d.toLocaleString("en-IN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function friendlyTone(s: string | null | undefined): string {
  switch (String(s || "").toLowerCase()) {
    case "positive":
      return "Positive";
    case "negative":
      return "Critical";
    case "mixed":
      return "Mixed";
    default:
      return "Neutral";
  }
}

function friendlyStance(s: string | null | undefined): string {
  switch (String(s || "").toLowerCase()) {
    case "support":
      return "Supportive";
    case "oppose":
      return "Opposing";
    case "discussing":
      return "Debating";
    default:
      return "Neutral";
  }
}

function moodColorHex(s: string | null | undefined): string {
  switch (String(s || "").toLowerCase()) {
    case "positive":
      return "#34a853";
    case "negative":
      return "#ea4335";
    case "mixed":
      return "#fbbc04";
    default:
      return "#64748b";
  }
}

function relativeTimeAgo(iso: string | null | undefined): string {
  if (!iso) return "recent";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "recent";
  const diffMin = Math.max(1, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function tonePillClass(s: string | null | undefined): string {
  switch (String(s || "").toLowerCase()) {
    case "positive":
      return "bg-[#E6F7ED] text-[#027A48] border-[#B7EAC9]";
    case "negative":
      return "bg-[#FEE4E2] text-[#D92D20] border-[#FECDCA]";
    case "mixed":
      return "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]";
    default:
      return "bg-[#F2F4F7] text-[#475569] border-[#E2E8F0]";
  }
}

function stancePillClass(s: string | null | undefined): string {
  switch (String(s || "").toLowerCase()) {
    case "support":
      return "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]";
    case "oppose":
      return "bg-[#FFF1F2] text-[#BE123C] border-[#FECDD3]";
    case "discussing":
      return "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]";
    default:
      return "bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]";
  }
}

function SlideKicker({ label }: { label: string }) {
  return (
    <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
      <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">
        Story Brief
      </span>
      <span className="text-gray-900 font-bold tracking-tight text-xs line-clamp-1">
        {label}
      </span>
      <span className="text-gray-300">|</span>
      <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">
        Executive Research Briefing
      </span>
    </div>
  );
}

function InteractiveVelocityChart({ points }: { points: NarrativeGrowthPoint[] }) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!points || points.length < 2) {
    const latest = points?.[0];
    return (
      <div className="trends-plate-3d rounded-2xl p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#5B6472]">Latest Snapshot</p>
          <p className="text-2xl font-bold text-[#0F172A] tnum mt-1">
            {fmt(latest?.relevantEventCount || 0)} posts tracked
          </p>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#EDF2FC] border border-[#C8D8F5] text-xs font-semibold text-[#2F65D9]">
          <span className="w-2 h-2 rounded-full bg-[#2F65D9] pulse-dot" aria-hidden="true" />
          <span>{latest ? formatDateLabel(latest.capturedAt) : "Live monitoring"}</span>
        </div>
      </div>
    );
  }

  const width = 720;
  const height = 210;
  const padX = 36;
  const padY = 20;
  const vals = points.map((p) => p.relevantEventCount);
  const maxVal = Math.max(...vals, 1);
  const minVal = Math.min(...vals, 0);
  const span = maxVal - minVal || 1;

  const coords = points.map((p, idx) => ({
    ...p,
    x: padX + (idx / (points.length - 1)) * (width - padX * 2),
    y: height - padY - ((p.relevantEventCount - minVal) / span) * (height - padY * 2),
  }));

  let line = `M ${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const c = coords[i];
    const n = coords[i + 1];
    const cx = (c.x + n.x) / 2;
    line += ` C ${cx.toFixed(1)},${c.y.toFixed(1)} ${cx.toFixed(1)},${n.y.toFixed(1)} ${n.x.toFixed(1)},${n.y.toFixed(1)}`;
  }
  const area = `${line} L ${coords[coords.length - 1].x.toFixed(1)},${height - padY} L ${coords[0].x.toFixed(1)},${height - padY} Z`;
  const activePt = hoverIdx !== null ? coords[hoverIdx] : coords[coords.length - 1];

  return (
    <div className="trends-plate-3d rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#334155]">
          <span className="w-2 h-2 rounded-full bg-[#2F65D9] pulse-dot" aria-hidden="true" />
          <span>{formatDateLabel(activePt.capturedAt)}</span>
        </div>
        <div className="px-2.5 py-1 rounded-lg bg-[#EDF2FC] border border-[#C8D8F5] text-xs font-bold text-[#2F65D9] tnum">
          {fmt(activePt.relevantEventCount)} posts
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 overflow-visible select-none cursor-crosshair"
        role="img"
        aria-label="Conversation activity over time"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * width;
          let nearest = 0;
          let bestDist = Infinity;
          for (let i = 0; i < coords.length; i++) {
            const d = Math.abs(coords[i].x - relX);
            if (d < bestDist) {
              bestDist = d;
              nearest = i;
            }
          }
          setHoverIdx(nearest);
        }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.26" />
            <stop offset="70%" stopColor="#2F65D9" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#2F65D9" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {[0, 0.5, 1].map((frac) => {
          const y = padY + frac * (height - padY * 2);
          const v = Math.round(maxVal - frac * span);
          return (
            <g key={frac}>
              <line x1={padX} y1={y} x2={width - padX} y2={y} stroke="#E4EAF3" strokeDasharray="3 3" />
              <text x={padX - 8} y={y + 3} textAnchor="end" className="fill-[#64748B] text-[10px] tnum">
                {fmt(v)}
              </text>
            </g>
          );
        })}

        <path d={area} fill={`url(#${gradId})`} />
        <path
          d={line}
          fill="none"
          stroke="#2F65D9"
          strokeWidth="2.6"
          strokeLinecap="round"
          className="animate-draw"
        />

        {hoverIdx !== null && (
          <line
            x1={activePt.x}
            y1={padY}
            x2={activePt.x}
            y2={height - padY}
            stroke="#2F65D9"
            strokeOpacity="0.35"
            strokeDasharray="3 3"
          />
        )}

        {coords.map((pt, i) => {
          const isFocus = hoverIdx === i || (hoverIdx === null && i === coords.length - 1);
          return (
            <g key={i}>
              {isFocus && (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="8"
                  fill="#2F65D9"
                  fillOpacity="0.18"
                  className="pulse-dot"
                />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isFocus ? "4.5" : "2.8"}
                fill="#FFFFFF"
                stroke="#2F65D9"
                strokeWidth={isFocus ? "2.4" : "1.8"}
              />
            </g>
          );
        })}
      </svg>

      <div className="flex items-center justify-between text-[11px] text-[#64748B] font-medium pt-1">
        <span>{formatDateLabel(points[0].capturedAt)}</span>
        <span>Peak: {fmt(maxVal)} posts</span>
        <span>{formatDateLabel(points[points.length - 1].capturedAt)}</span>
      </div>
    </div>
  );
}

export function NarrativeArticle({
  cluster,
  range,
  region,
  setRegion,
  selectedState,
  setSelectedState,
  onSelectCluster,
  onTagClick,
}: {
  cluster: NarrativeClusterDetail;
  range: string;
  region: string;
  setRegion: (r: string) => void;
  selectedState: string | null;
  setSelectedState: (s: string | null) => void;
  onSelectCluster: (id: string) => void;
  onTagClick?: (tag: string) => void;
}) {
  const [platformFilter, setPlatformFilter] = useState<"all" | "x" | "reddit" | "telegram" | "youtube">("all");
  const [feedSort, setFeedSort] = useState<"recent" | "top">("recent");
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [trendsLimit, setTrendsLimit] = useState(6);
  const [anglesLimit, setAnglesLimit] = useState(4);
  const [relatedLimit, setRelatedLimit] = useState(4);
  const [statesLimit, setStatesLimit] = useState(8);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const animatedPosts = useCountUp(cluster.totalEvents, 520);
  const animatedTrends = useCountUp(cluster.trendCount, 460);
  const animatedAngles = useCountUp(cluster.narrativeCount, 460);
  const animatedEngagement = useCountUp(cluster.totalEngagement || 0, 500);

  const reportTopic = useMemo(
    () => narrativeClusterToReportTopic(cluster, range),
    [cluster, range]
  );

  useEffect(() => {
    setPlatformFilter("all");
    setFeedSort("recent");
    setExpandedPostId(null);
    setTrendsLimit(6);
    setAnglesLimit(4);
    setRelatedLimit(4);
    setStatesLimit(8);
  }, [cluster.id]);

  const visibleVoices = useMemo(() => {
    const filtered =
      platformFilter === "all"
        ? cluster.evidencePosts
        : cluster.evidencePosts.filter((p) =>
            p.platform.toLowerCase().includes(platformFilter)
          );
    if (feedSort === "top") {
      return [...filtered].sort(
        (a, b) =>
          (Number(b.likes || 0) + Number(b.reposts || 0) * 2 + Number(b.replies || 0) * 1.5) -
          (Number(a.likes || 0) + Number(a.reposts || 0) * 2 + Number(a.replies || 0) * 1.5)
      );
    }
    return filtered;
  }, [cluster.evidencePosts, platformFilter, feedSort]);

  return (
    <div key={cluster.id} className="research-paper-stack flex-1 min-w-0 order-1 lg:order-2 dossier-print-enter">
      <div aria-hidden="true" className="research-paper-underlay-2 no-print" />
      <div aria-hidden="true" className="research-paper-underlay-1 no-print" />

      <article className="relative z-10 w-full timeline research-paper-sheet">
        <PrintDossierHeader
          topic={reportTopic}
          range={range}
          region={region}
          selectedState={selectedState}
        />
        <StickyReportBanner
          targetRef={titleRef}
          prefixLabel=""
          title={cluster.label}
        />

        {/* Editorial Masthead */}
        <header className="dossier-cover-masthead mb-10 pb-8 border-b border-[#E3E8F1] relative">
          <div className="mb-4">
            <h1 ref={titleRef} className="trends-title-slanted text-[1.5rem] sm:text-[2.05rem] leading-[1.18] font-bold text-white tracking-[-0.02em]">
              {cluster.label}
            </h1>
          </div>

          <p className="text-[0.9375rem] sm:text-base text-[#475569] leading-[1.6] text-pretty max-w-3xl mb-5">
            {cluster.description}
          </p>

          {cluster.keywords.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-7">
              {cluster.keywords.slice(0, 8).map((kw) => (
                <button
                  key={kw}
                  type="button"
                  onClick={() => onTagClick?.(kw)}
                  className="ui-chip-interactive px-2.5 py-1 rounded-lg bg-[#F4F6FA] hover:bg-[#EDF2FC] border border-[#DCE2EC] hover:border-[#BFD3F5] text-xs font-medium text-[#334155] hover:text-[#2F65D9] cursor-pointer transition-colors"
                >
                  #{kw}
                </button>
              ))}
            </div>
          )}

          {/* 4-Card Tactile 3D KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
            <div
              style={{ animationDelay: "40ms" }}
              className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5"
            >
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">Posts</p>
              <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1">{fmt(animatedPosts)}</p>
            </div>
            <div
              style={{ animationDelay: "90ms" }}
              className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5"
            >
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">Trends</p>
              <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#2F65D9] tnum mt-1">{fmt(animatedTrends)}</p>
            </div>
            <div
              style={{ animationDelay: "140ms" }}
              className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5"
            >
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">Story Angles</p>
              <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1">{fmt(animatedAngles)}</p>
            </div>
            <div
              style={{ animationDelay: "190ms" }}
              className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5"
            >
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
                {cluster.totalEngagement > 0 ? "Engagement" : "Stance"}
              </p>
              <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1 truncate">
                {cluster.totalEngagement > 0
                  ? fmt(animatedEngagement)
                  : friendlyStance(cluster.dominantStance)}
              </p>
            </div>
          </div>
        </header>

        {/* Slide 0 — Presentation Cover */}
        <section className="present-cover slide-panel">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50/90 border border-blue-100 text-blue-700 text-xs font-semibold uppercase tracking-wider mb-5">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
            <span>{cluster.trendCount > 1 ? "Cross-Trend Story" : "Story Focus"}</span>
            <span className="text-blue-300">|</span>
            <span>{range === "all" ? "All Recorded" : `Window ${range}`}</span>
          </div>
          <div className="mb-6">
            <h1 className="trends-title-slanted text-3xl sm:text-4xl lg:text-5xl font-bold text-white leading-tight tracking-tight">
              {cluster.label}
            </h1>
          </div>
          <p className="text-base sm:text-lg lg:text-xl text-gray-500 max-w-2xl mb-10 leading-relaxed font-normal">
            {cluster.description}
          </p>

          <div className="grid grid-cols-3 gap-6 lg:gap-8 bg-white border border-gray-200/80 p-8 lg:p-10 rounded-2xl shadow-sm w-full max-w-3xl">
            <div>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Posts Tracked</p>
              <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(cluster.totalEvents)}</p>
            </div>
            <div className="border-l border-gray-100 pl-6 lg:pl-8">
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Connected Trends</p>
              <p className="text-3xl lg:text-4xl font-extrabold text-[#2F65D9] tnum">{fmt(cluster.trendCount)}</p>
            </div>
            <div className="border-l border-gray-100 pl-6 lg:pl-8">
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Story Angles</p>
              <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(cluster.narrativeCount)}</p>
            </div>
          </div>
        </section>

        {/* §1 Momentum Over Time */}
        <section id="nar-sec-1" className="reveal in slide-panel scroll-mt-24 pb-8">
          <SlideKicker label={cluster.label} />
          <div className="flex items-center gap-2.5 mb-4">
            <span className="marker">§1</span>
            <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Story momentum</h2>
          </div>
          <InteractiveVelocityChart points={cluster.growthTimeline} />
        </section>

        {/* §2 Mood & Stance (Waffle Matrix matching Emotional Signals) */}
        <section id="nar-sec-2" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 pb-8 scroll-mt-24">
          <SlideKicker label={cluster.label} />
          <div className="flex items-center gap-2.5 mb-2.5">
            <span className="marker">§2</span>
            <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Mood &amp; public stance</h2>
          </div>

          <NarrativeSignals
            clusterId={cluster.id}
            sentimentBreakdown={cluster.sentimentBreakdown}
            stanceBreakdown={cluster.stanceBreakdown}
            emotionMix={cluster.emotionMix}
            evidencePosts={cluster.evidencePosts}
            growthTimeline={cluster.growthTimeline}
          />
        </section>

        {/* §3 Connected Trends */}
        <section id="nar-sec-3" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 pb-8 scroll-mt-24">
          <SlideKicker label={cluster.label} />
          <div className="flex items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-2.5">
              <span className="marker">§3</span>
              <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">
                Connected trends ({cluster.trends.length})
              </h2>
            </div>
            {cluster.trends.length > 6 && (
              <span className="text-xs font-medium text-[#64748B] tnum">
                Showing {Math.min(trendsLimit, cluster.trends.length)} of {cluster.trends.length}
              </span>
            )}
          </div>

          <div
            className={
              trendsLimit > 6
                ? "max-h-[340px] overflow-y-auto scroll pr-1 rounded-2xl border border-[#E6EAF2]/80 bg-[#FAFBFD]/70 p-2.5"
                : ""
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {cluster.trends.slice(0, trendsLimit).map((tr, i) => (
                <Link
                  key={tr.trendId}
                  href={`/trends?topic=${encodeURIComponent(tr.trendKey || tr.trendLabel)}`}
                  style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}
                  className="ui-rise trends-plate-3d rounded-xl p-3.5 block hover:-translate-y-0.5 hover:border-[#2F65D9]/55 transition-all duration-150 group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-bold text-[#0F172A] group-hover:text-[#2F65D9] truncate transition-colors">
                      {tr.trendLabel}
                    </span>
                    <span className="text-xs font-bold text-[#2F65D9] tnum shrink-0">
                      {fmt(tr.relevantEventCount)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                    <span className="truncate">{tr.category || "Trending"}</span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold border ${tonePillClass(tr.latestSentiment)}`}>
                      {friendlyTone(tr.latestSentiment)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>

          {cluster.trends.length > 6 && (
            <div className="mt-3.5 flex items-center justify-center gap-2">
              {trendsLimit < cluster.trends.length ? (
                <button
                  type="button"
                  onClick={() => setTrendsLimit((prev) => prev + 9)}
                  className="px-4 py-1.5 rounded-xl bg-[#F4F6FA] hover:bg-white border border-[#DCE2EC] text-xs font-semibold text-[#2F65D9] shadow-2xs cursor-pointer transition-colors"
                >
                  Show more trends ({cluster.trends.length - trendsLimit} remaining)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setTrendsLimit(6)}
                  className="px-4 py-1.5 rounded-xl bg-[#F4F6FA] hover:bg-white border border-[#DCE2EC] text-xs font-semibold text-[#475569] shadow-2xs cursor-pointer transition-colors"
                >
                  Show fewer
                </button>
              )}
            </div>
          )}
        </section>

        {/* §4 Story Angles */}
        <section id="nar-sec-4" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 pb-8 scroll-mt-24">
          <SlideKicker label={cluster.label} />
          <div className="flex items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-2.5">
              <span className="marker">§4</span>
              <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">
                Story angles ({cluster.memberNarratives.length})
              </h2>
            </div>
            {cluster.memberNarratives.length > 4 && (
              <span className="text-xs font-medium text-[#64748B] tnum">
                Showing {Math.min(anglesLimit, cluster.memberNarratives.length)} of {cluster.memberNarratives.length}
              </span>
            )}
          </div>

          <div
            className={
              anglesLimit > 4
                ? "max-h-[440px] overflow-y-auto scroll pr-1 rounded-2xl border border-[#E6EAF2]/80 bg-[#FAFBFD]/70 p-2.5"
                : ""
            }
          >
            <div className="space-y-3">
              {cluster.memberNarratives.slice(0, anglesLimit).map((m, idx) => (
                <div
                  key={m.id}
                  style={{ animationDelay: `${Math.min(idx, 8) * 35}ms` }}
                  className="ui-rise trends-plate-3d rounded-xl p-4 space-y-2"
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <h3 className="text-[0.9375rem] font-bold text-[#0F172A] leading-snug">{m.title}</h3>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {m.dominantSentiment && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${tonePillClass(
                            m.dominantSentiment
                          )}`}
                        >
                          {friendlyTone(m.dominantSentiment)}
                        </span>
                      )}
                      {m.dominantStance && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${stancePillClass(
                            m.dominantStance
                          )}`}
                        >
                          {friendlyStance(m.dominantStance)}
                        </span>
                      )}
                      {m.eventCount > 0 && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#EDF2FC] text-[#2F65D9] text-xs font-bold tnum shrink-0">
                          {fmt(m.eventCount)} posts
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-[0.84rem] text-[#475569] leading-relaxed">{m.description}</p>
                  {m.trends.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {m.trends.slice(0, 6).map((t) => (
                        <Link
                          key={t.trendId}
                          href={`/trends?topic=${encodeURIComponent(t.trendKey || t.trendLabel)}`}
                          className="ui-chip-interactive px-2.5 py-0.5 rounded-lg bg-[#F4F6FA] hover:bg-[#EDF2FC] border border-[#DCE2EC] text-[11px] font-semibold text-[#334155] hover:text-[#2F65D9]"
                        >
                          {t.trendLabel}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {cluster.memberNarratives.length > 4 && (
            <div className="mt-3.5 flex items-center justify-center">
              {anglesLimit < cluster.memberNarratives.length ? (
                <button
                  type="button"
                  onClick={() => setAnglesLimit((prev) => prev + 6)}
                  className="px-4 py-1.5 rounded-xl bg-[#F4F6FA] hover:bg-white border border-[#DCE2EC] text-xs font-semibold text-[#2F65D9] shadow-2xs cursor-pointer transition-colors"
                >
                  Show more angles ({cluster.memberNarratives.length - anglesLimit} remaining)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAnglesLimit(4)}
                  className="px-4 py-1.5 rounded-xl bg-[#F4F6FA] hover:bg-white border border-[#DCE2EC] text-xs font-semibold text-[#475569] shadow-2xs cursor-pointer transition-colors"
                >
                  Show fewer
                </button>
              )}
            </div>
          )}
        </section>

        {/* §5 Regional Spread */}
        <section id="nar-sec-5" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 pb-8 scroll-mt-24">
          <SlideKicker label={cluster.label} />
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3 map-header">
            <div className="flex items-center gap-2.5">
              <span className="marker">§5</span>
              <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">
                Regional spread
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Filter map by macro-region"
                className="inline-flex items-center bg-[#EEF1F6] border border-[#DCE2EC] rounded-xl p-0.5 text-[11px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)]"
              >
                {REGIONS.map((reg) => {
                  const active = region === reg;
                  return (
                    <button
                      key={reg}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setRegion(reg);
                        if (reg !== "All India") setSelectedState(null);
                      }}
                      className={`ui-chip-interactive px-2.5 py-1 rounded-[9px] cursor-pointer whitespace-nowrap ${
                        active
                          ? "bg-white text-[#0F172A] font-semibold shadow-2xs"
                          : "text-[#5B6472] hover:text-[#0F172A] font-medium"
                      }`}
                    >
                      {reg === "East & North-East" ? "East & NE" : reg}
                    </button>
                  );
                })}
              </div>

              {selectedState && (
                <button
                  type="button"
                  onClick={() => setSelectedState(null)}
                  className="text-[11px] font-semibold text-red-600 bg-red-50 border border-red-200/80 px-2.5 py-1 rounded-lg hover:bg-red-100 transition-colors cursor-pointer"
                >
                  Clear focus: {selectedState}
                </button>
              )}
            </div>
          </div>

          <p className="text-[0.84rem] text-[#525E70] leading-[1.55] text-pretty mb-4 map-desc">
            {cluster.stateBreakdown.length > 0
              ? `Author locations mapped across ${cluster.stateBreakdown.length} Indian ${
                  cluster.stateBreakdown.length === 1 ? "state" : "states"
                }. Click any state on the map or list to inspect it.`
              : "No state-level Indian author locations recorded for this story in the selected time window."}
          </p>

          <TrendMap
            topic={reportTopic}
            region={region}
            selectedState={selectedState}
            setSelectedState={setSelectedState}
          />

          {cluster.stateBreakdown.length > 0 && (
            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Macro Regions */}
              <div className="trends-plate-3d rounded-2xl p-4 space-y-2.5">
                <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
                  Regional share
                </p>
                <div className="space-y-2">
                  {cluster.regionTotals.map((rt) => (
                    <button
                      key={rt.region}
                      type="button"
                      onClick={() => setRegion(region === rt.region ? "All India" : rt.region)}
                      className={`w-full text-left rounded-xl px-2.5 py-1.5 transition-colors cursor-pointer ${
                        region === rt.region ? "bg-[#EDF2FC]" : "hover:bg-[#F4F6FA]"
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-semibold text-[#0F172A]">{rt.region}</span>
                        <span className="text-[#5B6472] tnum">
                          {fmt(rt.postCount)} posts · {rt.sharePct}%
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#E6EAF2] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#2F65D9] transition-all duration-300"
                          style={{ width: `${Math.max(rt.sharePct, rt.postCount > 0 ? 4 : 0)}%` }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Active States (Scrollable if many) */}
              <div className="trends-plate-3d rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-2.5">
                  <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
                    Top states ({cluster.stateBreakdown.length})
                  </p>
                  {cluster.stateBreakdown.length > 8 && (
                    <button
                      type="button"
                      onClick={() =>
                        setStatesLimit((prev) => (prev > 8 ? 8 : cluster.stateBreakdown.length))
                      }
                      className="text-[11px] font-semibold text-[#2F65D9] hover:underline cursor-pointer"
                    >
                      {statesLimit > 8 ? "Show top 8" : `Show all ${cluster.stateBreakdown.length}`}
                    </button>
                  )}
                </div>
                <div className="max-h-[210px] overflow-y-auto scroll pr-1 space-y-1.5">
                  {cluster.stateBreakdown.slice(0, statesLimit).map((st) => {
                    const isFocused = selectedState === st.state;
                    return (
                      <button
                        key={st.state}
                        type="button"
                        onClick={() => setSelectedState(isFocused ? null : st.state)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                          isFocused
                            ? "bg-[#EDF2FC] border-[#2F65D9]/55 text-[#2F65D9]"
                            : "bg-white/75 border-[#E6EAF2] hover:border-[#BFD3F5] text-[#0F172A]"
                        }`}
                      >
                        <span className="text-xs font-semibold truncate">{st.state}</span>
                        <span className="text-[11px] font-semibold text-[#5B6472] tnum shrink-0">
                          {fmt(st.postCount)} posts · {st.score}/100
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* §6 Related Stories */}
        {cluster.relatedClusters.length > 0 && (
          <section id="nar-sec-6" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 pb-8 scroll-mt-24">
            <SlideKicker label={cluster.label} />
            <div className="flex items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-2.5">
                <span className="marker">§6</span>
                <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">
                  Related narratives
                </h2>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {cluster.relatedClusters.slice(0, relatedLimit).map((rc) => (
                <button
                  key={rc.id}
                  type="button"
                  onClick={() => onSelectCluster(rc.id)}
                  className="ui-chip-interactive trends-plate-3d rounded-xl p-4 text-left hover:-translate-y-0.5 hover:border-[#2F65D9]/55 transition-all cursor-pointer group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-bold text-[#0F172A] group-hover:text-[#2F65D9] line-clamp-2 transition-colors">
                      {rc.label}
                    </span>
                    <span className="text-[11px] font-semibold text-[#2F65D9] shrink-0">Explore →</span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#64748B] line-clamp-2">{rc.description}</p>
                  <div className="mt-2 text-[11px] font-medium text-[#64748B] tnum">
                    {rc.trendCount} {rc.trendCount === 1 ? "trend" : "trends"} · {rc.narrativeCount} {rc.narrativeCount === 1 ? "angle" : "angles"}
                  </div>
                </button>
              ))}
            </div>

            {cluster.relatedClusters.length > 4 && (
              <div className="mt-3.5 flex justify-center">
                <button
                  type="button"
                  onClick={() => setRelatedLimit((prev) => (prev > 4 ? 4 : cluster.relatedClusters.length))}
                  className="px-4 py-1.5 rounded-xl bg-[#F4F6FA] hover:bg-white border border-[#DCE2EC] text-xs font-semibold text-[#2F65D9] shadow-2xs cursor-pointer transition-colors"
                >
                  {relatedLimit > 4 ? "Show fewer" : `Show all ${cluster.relatedClusters.length} related`}
                </button>
              </div>
            )}
          </section>
        )}

        {/* §7 What People Are Saying — matching TrendArticle feed component */}
        <section id="nar-sec-7" className="reveal in slide-panel border-t border-[#DCE2EE] pt-8 scroll-mt-24">
          <SlideKicker label={cluster.label} />
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-2.5">
              <span className="marker">§7</span>
              <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">
                What people are saying
              </h2>
            </div>

            {cluster.evidencePosts.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Filter posts by channel"
                  className="inline-flex items-center bg-[#EEF1F6] border border-[#DCE2EC] rounded-xl p-0.5 text-xs shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)]"
                >
                  {(["all", "x", "reddit", "telegram", "youtube"] as const).map((plat) => (
                    <button
                      key={plat}
                      type="button"
                      aria-pressed={platformFilter === plat}
                      onClick={() => setPlatformFilter(plat)}
                      className={`ui-chip-interactive px-2.5 py-1 rounded-[9px] capitalize cursor-pointer ${
                        platformFilter === plat
                          ? "bg-white text-gray-900 font-semibold shadow-2xs"
                          : "text-gray-600 hover:text-gray-900 font-medium"
                      }`}
                    >
                      {plat === "all" ? "All" : plat === "x" ? "X" : plat}
                    </button>
                  ))}
                </div>

                <div
                  role="group"
                  aria-label="Sort posts"
                  className="inline-flex items-center bg-[#EEF1F6] border border-[#DCE2EC] rounded-xl p-0.5 text-xs shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)]"
                >
                  <button
                    type="button"
                    aria-pressed={feedSort === "recent"}
                    onClick={() => setFeedSort("recent")}
                    className={`ui-chip-interactive px-2.5 py-1 rounded-[9px] cursor-pointer ${
                      feedSort === "recent"
                        ? "bg-white text-gray-900 font-semibold shadow-2xs"
                        : "text-gray-600 hover:text-gray-900 font-medium"
                    }`}
                  >
                    Recent
                  </button>
                  <button
                    type="button"
                    aria-pressed={feedSort === "top"}
                    onClick={() => setFeedSort("top")}
                    className={`ui-chip-interactive px-2.5 py-1 rounded-[9px] cursor-pointer ${
                      feedSort === "top"
                        ? "bg-white text-gray-900 font-semibold shadow-2xs"
                        : "text-gray-600 hover:text-gray-900 font-medium"
                    }`}
                  >
                    Top Engagement
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="normal-feed-box interactive-card trends-plate-3d rounded-2xl overflow-hidden">
            <div key={`${platformFilter}-${feedSort}`} className="max-h-[420px] overflow-y-auto scroll p-2">
              {visibleVoices.length === 0 ? (
                <div className="p-6 text-center text-sm text-gray-500">
                  {cluster.evidencePosts.length === 0
                    ? "No collected posts linked to this narrative yet."
                    : `No ${platformFilter.toUpperCase()} posts in this sample yet.`}
                </div>
              ) : (
                visibleVoices.map((post, idx) => {
                  const isExpanded = expandedPostId === post.id;
                  const moodHex = moodColorHex(post.sentimentLabel);
                  return (
                    <div
                      key={post.id}
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                      onClick={() => setExpandedPostId(isExpanded ? null : post.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedPostId(isExpanded ? null : post.id);
                        }
                      }}
                      className={`dossier-metric-pop p-4 border-b border-[#E6EAF2] last:border-0 border-l-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2F65D9]/50 transition-[background-color,border-color,padding] duration-150 cursor-pointer ${
                        isExpanded
                          ? "bg-[#F4F6FA] border-l-[#2F65D9]"
                          : "border-l-transparent hover:bg-[#F4F6FA]/70 hover:border-l-[#2F65D9]/55 hover:pl-5"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <PlatformIcon platform={post.platform as any} size="sm" />
                          <span className="text-[13px] font-bold text-gray-900 truncate">
                            {post.authorName || `@${post.authorHandle}`}
                          </span>
                          <span className="text-[11px] text-gray-400 truncate hidden sm:inline">
                            @{post.authorHandle}
                          </span>
                          <span className="text-[12px] text-gray-500 font-medium shrink-0">
                            {relativeTimeAgo(post.publishedAt)}
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 shrink-0">
                          <span>{isExpanded ? "Collapse" : "Inspect"}</span>
                          <svg
                            className={`w-3 h-3 transition-transform duration-150 ${isExpanded ? "rotate-180" : ""}`}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                          >
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </span>
                      </div>

                      <p
                        className={`text-[14px] text-[#3c4043] mb-3 leading-relaxed font-medium whitespace-pre-line ${
                          isExpanded ? "" : "line-clamp-3"
                        }`}
                      >
                        {post.text}
                      </p>

                      <div className="flex items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider"
                            style={{
                              color: moodHex,
                              backgroundColor: `${moodHex}16`,
                            }}
                          >
                            {friendlyTone(post.sentimentLabel)}
                          </span>
                          {post.trendLabel && (
                            <span className="px-2 py-0.5 rounded-md border border-[#DCE3EF] bg-[#F4F6FA] text-[10px] font-semibold text-[#334155]">
                              {post.trendLabel}
                            </span>
                          )}
                          {(post.likes > 0 || post.reposts > 0 || post.replies > 0) && (
                            <span className="text-[11px] text-gray-500 font-medium tnum">
                              {fmt(post.likes)} likes · {fmt(post.reposts)} reposts
                              {post.replies > 0 ? ` · ${fmt(post.replies)} replies` : ""}
                            </span>
                          )}
                        </div>
                        {post.url && (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[12px] font-semibold text-[#2F65D9] hover:underline shrink-0"
                          >
                            Source ↗
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 6-quote grid shown automatically in Presentation Mode */}
          <div className="present-quotes-grid grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {visibleVoices.slice(0, 6).map((post) => {
              const moodHex = moodColorHex(post.sentimentLabel);
              return (
                <div
                  key={post.id}
                  className="bg-white border border-gray-200/90 rounded-xl p-4 shadow-sm flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <PlatformIcon platform={post.platform} size="sm" />
                        <span className="text-[12px] font-bold text-gray-800 truncate">
                          @{post.authorHandle}
                        </span>
                      </div>
                      <span className="text-[11px] text-gray-400 font-medium shrink-0">
                        {relativeTimeAgo(post.publishedAt)}
                      </span>
                    </div>
                    <p className="text-[13px] text-gray-700 font-medium leading-snug mb-3 line-clamp-4">
                      “{post.text}”
                    </p>
                  </div>
                  <div className="pt-2 border-t border-gray-50 flex items-center justify-between">
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider"
                      style={{
                        color: moodHex,
                        backgroundColor: `${moodHex}16`,
                      }}
                    >
                      {friendlyTone(post.sentimentLabel)}
                    </span>
                    <span className="text-[11px] font-medium text-gray-400 capitalize">
                      {post.platform}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <PrintDossierAppendix
          topic={reportTopic}
          range={range}
          region={region}
          selectedState={selectedState}
        />
      </article>
    </div>
  );
}

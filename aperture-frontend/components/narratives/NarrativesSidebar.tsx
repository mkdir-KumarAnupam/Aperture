"use client";

import React, { useEffect, useMemo, useState } from "react";
import { fmt } from "@/lib/core-data";
import type {
  NarrativeClusterDetail,
  NarrativeClusterSummary,
} from "@/lib/narratives-service";

const NARRATIVE_SECTIONS = [
  { id: "nar-sec-1", code: "§1", label: "Momentum" },
  { id: "nar-sec-2", code: "§2", label: "Mood & Stance" },
  { id: "nar-sec-3", code: "§3", label: "Connected Trends" },
  { id: "nar-sec-4", code: "§4", label: "Story Angles" },
  { id: "nar-sec-5", code: "§5", label: "Regional Spread" },
  { id: "nar-sec-6", code: "§6", label: "Related Themes" },
  { id: "nar-sec-7", code: "§7", label: "Public Voices" },
];

function MiniSparkline({
  series,
  active = false,
  positive = true,
}: {
  series?: number[];
  active?: boolean;
  positive?: boolean;
}) {
  const valid =
    Array.isArray(series) &&
    series.length >= 2 &&
    Math.max(...series) > Math.min(...series);
  const data = valid ? series! : [22, 28, 25, 34, 30, 38];
  const w = 52;
  const h = 18;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data
    .map((v, i) => {
      const x = (i / Math.max(1, data.length - 1)) * w;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg width={w} height={h} className="overflow-visible shrink-0" aria-hidden="true">
      <polyline
        points={pts}
        fill="none"
        stroke={active ? "#2F65D9" : !valid ? "#CBD5E1" : positive ? "#10B981" : "#64748B"}
        strokeWidth={active ? "2.1" : "1.7"}
        strokeDasharray={!valid ? "3 2" : undefined}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="transition-all duration-200"
      />
    </svg>
  );
}

export function NarrativesSidebar({
  activeCluster,
  clusters,
  activeId,
  range = "all",
  selectedState = null,
  onSelectCluster,
  onOpenBrowse,
}: {
  activeCluster: NarrativeClusterDetail | null;
  clusters: NarrativeClusterSummary[];
  activeId: string | null;
  range?: string;
  selectedState?: string | null;
  onSelectCluster: (id: string) => void;
  onOpenBrowse: () => void;
}) {
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [railScope, setRailScope] = useState<"all" | "multi">("all");
  const [activeSection, setActiveSection] = useState("nar-sec-1");
  const [hoveredPlat, setHoveredPlat] = useState<string | null>(null);
  const [hoveredStoryId, setHoveredStoryId] = useState<string | null>(null);
  const [animatedMix, setAnimatedMix] = useState<number[]>([0, 0, 0, 0]);

  const platforms = useMemo(
    () => [
      {
        key: "x",
        name: "X",
        pillarGradient: "linear-gradient(180deg, #334155 0%, #0F172A 100%)",
        activeAccent: "text-[#0F172A]",
      },
      {
        key: "telegram",
        name: "Telegram",
        pillarGradient: "linear-gradient(180deg, #38BDF8 0%, #0284C7 100%)",
        activeAccent: "text-[#0369A1]",
      },
      {
        key: "reddit",
        name: "Reddit",
        pillarGradient: "linear-gradient(180deg, #FB923C 0%, #EA580C 100%)",
        activeAccent: "text-[#C2410C]",
      },
      {
        key: "youtube",
        name: "YouTube",
        pillarGradient: "linear-gradient(180deg, #F87171 0%, #DC2626 100%)",
        activeAccent: "text-[#B91C1C]",
      },
    ],
    []
  );

  // Animate 3D channel pillars whenever active cluster switches
  useEffect(() => {
    const mix = activeCluster?.platformMix || { X: 40, Telegram: 25, Reddit: 20, YouTube: 15 };
    setAnimatedMix([0, 0, 0, 0]);
    const id = window.setTimeout(() => {
      setAnimatedMix([mix.X, mix.Telegram, mix.Reddit, mix.YouTube]);
    }, 90);
    return () => window.clearTimeout(id);
  }, [activeCluster?.id, activeCluster?.platformMix]);

  // Geometric scroll spy synced to active cluster sections
  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      const anchor = 180;
      const scrollBottom = window.scrollY + window.innerHeight;
      const docHeight = document.documentElement.scrollHeight;
      if (docHeight - scrollBottom <= 40) {
        for (let i = NARRATIVE_SECTIONS.length - 1; i >= 0; i--) {
          if (document.getElementById(NARRATIVE_SECTIONS[i].id)) {
            setActiveSection(NARRATIVE_SECTIONS[i].id);
            return;
          }
        }
      }
      let curr = NARRATIVE_SECTIONS[0].id;
      for (const sec of NARRATIVE_SECTIONS) {
        const el = document.getElementById(sec.id);
        if (el && el.getBoundingClientRect().top <= anchor) {
          curr = sec.id;
        }
      }
      setActiveSection(curr);
    };

    const schedule = () => {
      if (!rafId) rafId = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [activeId]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    setActiveSection(id);
  };

  const visibleList = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    return clusters
      .filter((c) => {
        if (railScope === "multi" && c.trendCount < 2) return false;
        if (!q) return true;
        return (
          c.label.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.keywords.some((k) => k.toLowerCase().includes(q)) ||
          c.topTrends.some((t) => t.trendLabel.toLowerCase().includes(q))
        );
      })
      .slice(0, 12);
  }, [clusters, sidebarQuery, railScope]);

  return (
    <aside className="w-full lg:w-[270px] shrink-0 order-2 lg:order-1">
      <div className="lg:sticky lg:top-20 space-y-5">
        {/* 1. Section Jump Rail */}
        <div style={{ animationDelay: "40ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-4 w-full hidden lg:block">
          <p className="text-[0.6875rem] font-bold text-[#5B6472] uppercase tracking-[0.10em] mb-2.5 px-1">
            Story Sections
          </p>
          <nav aria-label="Jump to story section" className="space-y-0.5">
            {NARRATIVE_SECTIONS.map((sec) => {
              const active = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-left text-[0.75rem] transition-all duration-200 cursor-pointer ${
                    active
                      ? "bg-[#EDF2FC] text-[#0F172A] font-semibold border border-[#C8D8F5] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_0_rgba(47,101,217,0.08)]"
                      : "text-[#475569] hover:text-[#0F172A] hover:bg-[#F4F6FA] border border-transparent font-medium"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span className={`text-[0.6875rem] font-bold tnum transition-colors ${active ? "text-[#2F65D9]" : "text-[#64748B]"}`}>
                      {sec.code}
                    </span>
                    <span className="truncate">{sec.label}</span>
                  </span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full transition-[transform,opacity,background-color] duration-150 shrink-0 ${
                      active ? "bg-[#2F65D9] scale-100 opacity-100" : "bg-transparent scale-50 opacity-0"
                    }`}
                  />
                </button>
              );
            })}
          </nav>
        </div>

        {/* 2. 3D Channel Pillar Mix */}
        <div style={{ animationDelay: "100ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-5 w-full">
          <div className="flex items-center justify-between mb-4">
            <p className="text-[0.6875rem] font-bold text-[#5B6472] uppercase tracking-[0.10em]">
              Where It Spread
            </p>
            <span className="text-[0.6875rem] font-semibold text-[#64748B]">
              {activeCluster ? `${activeCluster.trendCount} trends` : "Live share"}
            </span>
          </div>

          <div className="relative">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-[26px] h-[104px] flex flex-col justify-between"
            >
              <div className="border-t border-dashed border-[#DCE3EF]/85" />
              <div className="border-t border-dashed border-[#DCE3EF]/85" />
              <div className="border-t border-[#DCE3EF]" />
            </div>

            <div className="relative z-10 grid grid-cols-4 gap-1.5 items-end">
              {platforms.map((p, i) => {
                const pct = Number(animatedMix[i] ?? 0);
                const isActive = hoveredPlat === p.key;
                const isDimmed = hoveredPlat !== null && hoveredPlat !== p.key;
                const fillHeight = pct === 0 ? 4 : Math.max(10, pct);
                return (
                  <button
                    key={p.key}
                    type="button"
                    aria-label={`${p.name}: ${pct}% share`}
                    onMouseEnter={() => setHoveredPlat(p.key)}
                    onMouseLeave={() => setHoveredPlat(null)}
                    className={`group flex flex-col items-center gap-2 cursor-pointer outline-none rounded-xl py-0.5 transition-opacity duration-200 ${
                      isDimmed ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <span className={`text-[0.8125rem] font-bold tnum leading-none transition-colors duration-150 ${isActive ? "text-[#2F65D9]" : p.activeAccent}`}>
                      {pct}%
                    </span>
                    <div
                      className={`w-full h-[104px] rounded-xl bg-[#EEF2F8]/95 border p-1 flex items-end shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] transition-all duration-200 ${
                        isActive
                          ? "border-[#2F65D9]/55 -translate-y-0.5 shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06),0_6px_14px_-6px_rgba(47,101,217,0.22)]"
                          : "border-[#DCE3EF] group-hover:border-[#CFD8E6]"
                      }`}
                    >
                      <div
                        className="w-full rounded-lg transition-[height] duration-500 ease-out shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_1px_2px_rgba(15,23,42,0.12)]"
                        style={{
                          height: `${fillHeight}%`,
                          background: p.pillarGradient,
                          opacity: pct > 0 ? 1 : 0.28,
                        }}
                      />
                    </div>
                    <span className={`text-[0.625rem] font-semibold leading-none whitespace-nowrap ${isActive ? "text-[#0F172A]" : "text-[#475569]"}`}>
                      {p.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 2.5 At A Glance Coverage Metrics */}
        {activeCluster && (
          <div style={{ animationDelay: "130ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-5 w-full">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#E6EAF2]">
              <p className="text-[0.6875rem] font-bold text-[#5B6472] uppercase tracking-[0.10em]">
                At A Glance
              </p>

            </div>
            <dl className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5B6472] font-medium">Voices</dt>
                <dd className="font-bold text-[#0F172A] tnum">{fmt(activeCluster.uniqueAuthors || 0)} authors</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5B6472] font-medium">Engagement</dt>
                <dd className="font-bold text-[#0F172A] tnum">{fmt(activeCluster.totalEngagement || 0)}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5B6472] font-medium">First Seen</dt>
                <dd className="font-semibold text-[#334155]">
                  {activeCluster.firstSeenAt
                    ? new Date(activeCluster.firstSeenAt).toLocaleDateString("en-IN", { month: "short", day: "numeric" })
                    : "Recent"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5B6472] font-medium">Window</dt>
                <dd className="font-semibold text-[#2F65D9]">
                  {range === "all" ? "All Recorded" : `Last ${range}`}
                </dd>
              </div>
              {selectedState && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5B6472] font-medium">Focused State</dt>
                  <dd className="font-semibold text-[#B45309]">{selectedState}</dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5B6472] font-medium">Last Active</dt>
                <dd className="font-semibold text-[#334155]">
                  {activeCluster.lastSeenAt
                    ? new Date(activeCluster.lastSeenAt).toLocaleDateString("en-IN", { month: "short", day: "numeric" })
                    : "Today"}
                </dd>
              </div>
            </dl>
          </div>
        )}

        {/* 3. Stories Directory */}
        <div style={{ animationDelay: "160ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-5 w-full">
          <div className="flex items-center justify-between pb-3 mb-2.5 border-b border-[#E6EAF2]">
            <h3 className="text-[0.6875rem] font-bold text-[#5B6472] uppercase tracking-[0.10em]">
              Top Stories
            </h3>
            <div className="flex items-center bg-[#EEF1F6] border border-[#DCE2EC] rounded-lg p-0.5 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() => setRailScope("all")}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                  railScope === "all" ? "bg-white text-gray-900 shadow-2xs" : "text-gray-500 hover:text-gray-800"
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setRailScope("multi")}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                  railScope === "multi" ? "bg-white text-[#2F65D9] shadow-2xs" : "text-gray-500 hover:text-gray-800"
                }`}
              >
                Cross-Trend
              </button>
            </div>
          </div>

          <div className="mb-2.5">
            <label htmlFor="sidebar-story-search" className="sr-only">
              Filter stories
            </label>
            <input
              id="sidebar-story-search"
              type="search"
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="Filter stories..."
              className="w-full px-2.5 py-1.5 text-xs bg-[#F4F6FA] border border-[#DCE2EC] rounded-lg text-gray-800 placeholder:text-gray-500 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] focus:outline-none focus:border-[#2F65D9] focus:bg-white transition-colors"
            />
          </div>

          <div className="space-y-1 max-h-[340px] overflow-y-auto scroll pr-1">
            {visibleList.map((item, idx) => {
              const isSelected = item.id === activeId;
              const isHover = hoveredStoryId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  style={{ animationDelay: `${Math.min(idx, 7) * 30}ms` }}
                  onMouseEnter={() => setHoveredStoryId(item.id)}
                  onMouseLeave={() => setHoveredStoryId(null)}
                  onClick={() => onSelectCluster(item.id)}
                  className={`ui-rise w-full text-left p-2 rounded-xl border transition-[background-color,border-color,transform] duration-150 group flex items-center justify-between gap-2.5 cursor-pointer ${
                    isSelected
                      ? "bg-[#EDF2FC] border-[#C8D8F5] shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
                      : "border-transparent hover:bg-[#F4F6FA] hover:border-[#DCE2EC] hover:translate-x-0.5 active:scale-[0.985]"
                  }`}
                >
                  <div className="flex-grow min-w-0 pr-1">
                    <span
                      className={`block text-[12.5px] font-semibold leading-snug line-clamp-2 transition-colors ${
                        isSelected ? "text-[#1D4ED8]" : "text-gray-800 group-hover:text-[#2F65D9]"
                      }`}
                    >
                      {item.label}
                    </span>
                    <span className="block text-[10.5px] text-gray-500 mt-0.5 truncate font-medium tnum">
                      {item.trendCount} {item.trendCount === 1 ? "trend" : "trends"} · {fmt(item.totalEvents)} posts
                    </span>
                  </div>
                  <div className="shrink-0">
                    <MiniSparkline
                      series={item.activitySeries}
                      active={isSelected || isHover}
                      positive={(item.growthPct ?? 0) >= 0}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenBrowse}
            className="w-full mt-3 pt-2.5 border-t border-[#E6EAF2] text-[11px] font-semibold text-[#2F65D9] hover:text-[#1E4FBC] cursor-pointer text-center transition-colors"
          >
            Browse full narrative index →
          </button>
        </div>
      </div>
    </aside>
  );
}

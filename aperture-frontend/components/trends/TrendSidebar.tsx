"use client";

import { useEffect, useState, useMemo } from "react";
import { TOPICS, volOf, fmt, rng, hash, seriesFor, RANGES } from "@/lib/data";
import { PlatformIcon } from "./PlatformIcon";

const REPORT_SECTIONS = [
  { id: "sec-1", code: "§1", label: "Interest over time" },
  { id: "sec-2", code: "§2", label: "Narratives & signals" },
  { id: "sec-3", code: "§3", label: "Audience profile" },
  { id: "sec-4", code: "§4", label: "Regional distribution" },
  { id: "sec-5", code: "§5", label: "How it spread" },
  { id: "sec-6", code: "§6", label: "What they're saying" },
];

function Sparkline({
  t,
  range,
  w = 54,
  h = 18,
  active = false,
}: {
  t: any;
  range: string;
  w?: number;
  h?: number;
  active?: boolean;
}) {
  const realTotal: (number | null)[] | undefined = t?.seriesByPlatform?.total;
  const nonNullTotal = Array.isArray(realTotal)
    ? realTotal.filter((v): v is number => v !== null)
    : [];
  const fallback = seriesFor(t, range, "All India").slice(
    0,
    RANGES.find((r) => r.id === range)?.n || 24
  );
  const d =
    nonNullTotal.length >= 2
      ? nonNullTotal
      : Array.isArray(t?.shape) && t.shape.length >= 2 && t.isRealData
        ? t.shape.map((v: number) => 100 - v)
        : fallback;
  const pts = d
    .map(
      (v: number, i: number) =>
        `${((i / Math.max(1, d.length - 1)) * w).toFixed(1)},${(h - (v / 100) * h).toFixed(1)}`
    )
    .join(" ");

  return (
    <svg width={w} height={h} className="overflow-visible shrink-0">
      <polyline
        points={pts}
        fill="none"
        stroke={active ? "#1a73e8" : t.growth > 150 ? "#10b981" : "#94a3b8"}
        strokeWidth={active ? "2.2" : "1.8"}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="transition-all duration-200"
      />
    </svg>
  );
}

export function TrendSidebar({
  topic,
  allTopics,
  range,
  region,
  onSelectTopic,
}: {
  topic: any;
  allTopics?: any[];
  range: string;
  region: string;
  selectedState?: string | null;
  onSelectTopic: (id: string) => void;
}) {
  const [platformMix, setPlatformMix] = useState<number[]>([]);
  const [hoveredPlat, setHoveredPlat] = useState<string | null>(null);
  const [hoveredTrendId, setHoveredTrendId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<string>("sec-1");
  const [sidebarQuery, setSidebarQuery] = useState("");

  const platforms = [
    { key: "telegram", name: "Telegram", color: "#229ED9" },
    { key: "x", name: "X (Twitter)", color: "#111827" },
    { key: "reddit", name: "Reddit", color: "#FF4500" },
  ];

  useEffect(() => {
    let mix: number[];
    if (topic?.platformMix) {
      mix = [
        Number(topic.platformMix.Telegram ?? 0),
        Number(topic.platformMix.X ?? 0),
        Number(topic.platformMix.Reddit ?? 0),
      ];
    } else {
      const r = rng(hash(topic.id + "platform"));
      const w = [r() * 1.5 + 0.5, r() * 1.0 + 0.3, r() * 0.7 + 0.2];
      const sum = w.reduce((a, b) => a + b, 0);
      mix = w.map((v) => Math.round((v / sum) * 100));
      const diff = 100 - mix.reduce((a, b) => a + b, 0);
      mix[0] += diff;
    }

    setPlatformMix([0, 0, 0]);
    const timer = setTimeout(() => {
      setPlatformMix(mix);
    }, 100);
    return () => clearTimeout(timer);
  }, [topic.id, topic.platformMix]);

  // Deterministic geometric scroll spy across §1–§6 so reading §1–§3 never highlights §6
  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId = 0;

    const updateActiveFromScroll = () => {
      rafId = 0;
      const anchorOffset = 180;
      const scrollBottom = window.scrollY + window.innerHeight;
      const docHeight = document.documentElement.scrollHeight;

      if (docHeight - scrollBottom <= 40) {
        const lastSec = REPORT_SECTIONS[REPORT_SECTIONS.length - 1];
        if (document.getElementById(lastSec.id)) {
          setActiveSection(lastSec.id);
          return;
        }
      }

      let currentId = REPORT_SECTIONS[0].id;
      for (const sec of REPORT_SECTIONS) {
        const el = document.getElementById(sec.id);
        if (!el) continue;
        const top = el.getBoundingClientRect().top;
        if (top <= anchorOffset) {
          currentId = sec.id;
        }
      }
      setActiveSection(currentId);
    };

    const scheduleUpdate = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(updateActiveFromScroll);
      }
    };

    updateActiveFromScroll();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [topic.id]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    setActiveSection(id);
  };

  const related = useMemo(() => {
    const pool = allTopics && allTopics.length > 0 ? allTopics : TOPICS;
    const q = sidebarQuery.trim().toLowerCase().replace(/^#/, "");
    const filtered = pool.filter((t) => {
      if (t.id === topic.id) return false;
      if (!q) return true;
      return (
        String(t.name || "").toLowerCase().includes(q) ||
        String(t.cat || "").toLowerCase().includes(q)
      );
    });
    return (q ? filtered : [...filtered].sort((a, b) => (b.vol ?? 0) - (a.vol ?? 0))).slice(0, 8);
  }, [allTopics, topic.id, sidebarQuery]);

  return (
    <aside className="w-full lg:w-[260px] shrink-0 order-2 lg:order-1 reveal in">
      <div className="lg:sticky lg:top-20 space-y-5">
        {/* 1. Report Sections Jump Rail (elevated for immediate navigation) */}
        <div style={{ animationDelay: "40ms" }} className="ui-rise bg-white rounded-2xl p-4 border border-gray-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] w-full hidden lg:block">
          <p className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] mb-2.5 px-1">
            Report Sections
          </p>
          <nav aria-label="Jump to report section" className="space-y-0.5">
            {REPORT_SECTIONS.map((sec) => {
              const active = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-left text-[12px] transition-all duration-200 cursor-pointer ${
                    active
                      ? "bg-[#F4F5F7] text-gray-950 font-semibold border border-gray-200 shadow-2xs"
                      : "text-gray-600 hover:text-gray-950 hover:bg-[#F4F5F7]/70 border border-transparent font-medium"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span
                      className={`text-[10.5px] font-bold tnum transition-colors ${
                        active ? "text-[#1a73e8]" : "text-gray-500"
                      }`}
                    >
                      {sec.code}
                    </span>
                    <span className="truncate">{sec.label}</span>
                  </span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full transition-all duration-200 shrink-0 ${
                      active ? "bg-[#1a73e8] scale-100" : "bg-transparent scale-0"
                    }`}
                  />
                </button>
              );
            })}
          </nav>
        </div>

        {/* 2. Platform Mix Card (single non-redundant summary card) */}
        <div style={{ animationDelay: "100ms" }} className="ui-rise bg-white rounded-2xl p-5 border border-gray-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] w-full">
          <div className="flex items-center justify-between mb-3">
            <p className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em] flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              Platform Mix
            </p>
            <span className="text-[10.5px] font-medium text-gray-500">
              {region === "All India" ? "National" : region}
            </span>
          </div>

          <div className="flex w-full h-2.5 rounded-full overflow-hidden bg-[#F4F5F7] gap-0.5 p-0.5 mb-3">
            {platformMix.map((val, i) => {
              const key = platforms[i].key;
              const isDimmed = hoveredPlat && hoveredPlat !== key;
              const isActive = hoveredPlat === key;
              return (
                <div
                  key={i}
                  onMouseEnter={() => setHoveredPlat(key)}
                  onMouseLeave={() => setHoveredPlat(null)}
                  className={`h-full transition-all duration-500 cursor-pointer ${
                    i === 0 ? "rounded-l-full" : i === platformMix.length - 1 ? "rounded-r-full" : ""
                  }`}
                  style={{
                    width: `${val}%`,
                    backgroundColor: platforms[i].color,
                    opacity: isDimmed ? 0.3 : 1,
                    transform: isActive ? "scaleY(1.25)" : "scaleY(1)",
                  }}
                  title={`${platforms[i].name}: ${val}%`}
                />
              );
            })}
          </div>

          <div className="space-y-1.5">
            {platforms.map((p, i) => {
              const isActive = hoveredPlat === p.key;
              return (
                <div
                  key={i}
                  onMouseEnter={() => setHoveredPlat(p.key)}
                  onMouseLeave={() => setHoveredPlat(null)}
                  className={`flex items-center justify-between py-1.5 px-2.5 rounded-lg border text-[11.5px] cursor-pointer transition-all duration-150 ${
                    isActive
                      ? "bg-white border-[#1a73e8]/45 shadow-2xs translate-x-0.5"
                      : "bg-[#F4F5F7] border-gray-200/75 hover:bg-white"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PlatformIcon platform={p.key as any} size="xs" />
                    <span className="font-medium text-gray-700 truncate">{p.name}</span>
                  </div>
                  <span className="font-bold text-gray-900 tnum">{platformMix[i] || 0}%</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3. Tracked Trends Card */}
        <div style={{ animationDelay: "160ms" }} className="ui-rise bg-white rounded-2xl p-5 border border-gray-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] w-full">
          <div className="flex items-center justify-between pb-3 mb-2.5 border-b border-gray-100">
            <div className="flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5 text-[#1a73e8] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
              </svg>
              <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-[0.12em]">
                Tracked Trends
              </h3>
            </div>
            <span className="text-[10.5px] font-medium text-gray-500">
              {related.length} Shown
            </span>
          </div>

          <div className="mb-2.5">
            <label htmlFor="sidebar-trend-search" className="sr-only">Filter tracked trends</label>
            <input
              id="sidebar-trend-search"
              type="text"
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="Filter trends..."
              className="w-full px-2.5 py-1.5 text-xs bg-[#F4F5F7] border border-gray-200/80 rounded-lg text-gray-800 placeholder:text-gray-500 focus:outline-none focus:border-[#1a73e8] focus:bg-white transition-colors"
            />
          </div>

          <div className="space-y-1">
            {related.map((t) => {
              const isHover = hoveredTrendId === t.id;
              return (
                <button
                  key={t.id}
                  onMouseEnter={() => setHoveredTrendId(t.id)}
                  onMouseLeave={() => setHoveredTrendId(null)}
                  onClick={() => onSelectTopic(t.id)}
                  className="w-full text-left p-2 rounded-xl hover:bg-[#F4F5F7] border border-transparent hover:border-gray-200 hover:translate-x-0.5 active:scale-[0.99] transition-all duration-150 group flex items-center justify-between gap-2.5 cursor-pointer"
                  title={`Switch to ${t.name}`}
                >
                  <div className="flex-grow min-w-0 pr-1">
                    <span className="block text-[12.5px] font-semibold text-gray-800 break-words leading-snug group-hover:text-[#1a73e8] transition-colors">
                      {t.name}
                    </span>
                    <span className="block text-[10.5px] text-gray-500 mt-0.5 truncate font-medium">
                      {t.cat} · {fmt(volOf(t, null, "All India"))}
                    </span>
                  </div>
                  <div className="shrink-0 flex items-center gap-2">
                    <Sparkline t={t} range={range} active={isHover} />
                    <span className={`text-[11px] font-bold w-9 text-right tnum ${t.growth >= 0 ? "text-[#1a73e8]" : "text-gray-600"}`}>
                      {t.growth >= 0 ? `+${t.growth}%` : `${t.growth}%`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-gray-500 text-center mt-3 pt-2.5 border-t border-gray-100 font-medium">
            Select trend to inspect report
          </p>
        </div>
      </div>
    </aside>
  );
}

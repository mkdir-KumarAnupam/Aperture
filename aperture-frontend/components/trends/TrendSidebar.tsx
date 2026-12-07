"use client";

import { useEffect, useState, useMemo } from "react";
import { TOPICS, volOf, fmt, formatGrowthLabel, rng, hash, seriesFor, RANGES } from "@/lib/data";
import { CampaignLikelihoodStrip } from "@/components/coordination/CoordinationPanel";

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
        stroke={active ? "#2F65D9" : t.growth > 150 ? "#10b981" : "#94a3b8"}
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
    {
      key: "x",
      name: "X",
      color: "var(--chart-x-stroke)",
      pillarGradient: "linear-gradient(180deg, var(--chart-x-pillar-top) 0%, var(--chart-x-pillar-bot) 100%)",
      activeAccent: "text-[#0F172A] dark:text-zinc-100",
    },
    {
      key: "telegram",
      name: "Telegram",
      color: "#0284C7",
      pillarGradient: "linear-gradient(180deg, #38BDF8 0%, #0284C7 100%)",
      activeAccent: "text-[#0369A1] dark:text-sky-400",
    },
    {
      key: "reddit",
      name: "Reddit",
      color: "#EA580C",
      pillarGradient: "linear-gradient(180deg, #FB923C 0%, #EA580C 100%)",
      activeAccent: "text-[#C2410C] dark:text-orange-400",
    },
    {
      key: "youtube",
      name: "YouTube",
      color: "#DC2626",
      pillarGradient: "linear-gradient(180deg, #F87171 0%, #DC2626 100%)",
      activeAccent: "text-[#B91C1C] dark:text-red-400",
    },
  ];

  useEffect(() => {
    let mix: number[];
    if (topic?.platformMix) {
      mix = [
        Number(topic.platformMix.X ?? 0),
        Number(topic.platformMix.Telegram ?? 0),
        Number(topic.platformMix.Reddit ?? 0),
        Number(topic.platformMix.YouTube ?? 0),
      ];
    } else {
      const r = rng(hash(topic.id + "platform"));
      const w = [r() * 1.4 + 0.5, r() * 1.1 + 0.3, r() * 0.7 + 0.2, r() * 0.8 + 0.2];
      const sum = w.reduce((a, b) => a + b, 0);
      mix = w.map((v) => Math.round((v / sum) * 100));
      const diff = 100 - mix.reduce((a, b) => a + b, 0);
      mix[0] += diff;
    }

    setPlatformMix([0, 0, 0, 0]);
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
        <div style={{ animationDelay: "40ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-4 w-full hidden lg:block">
          <p className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em] mb-2.5 px-1">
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
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-left text-[0.75rem] transition-all duration-200 cursor-pointer ${
                    active
                      ? "bg-[#EDF2FC] dark:bg-[#1B243A] text-[#0F172A] dark:text-zinc-100 font-semibold border border-[#C8D8F5] dark:border-[#2E477B] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_0_rgba(47,101,217,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1px_0_#050507]"
                      : "text-[#475569] dark:text-zinc-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#F4F6FA] dark:hover:bg-[#19191F] border border-transparent font-medium"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span
                      className={`text-[0.6875rem] font-bold tnum transition-colors ${
                        active ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#64748B] dark:text-zinc-400"
                      }`}
                    >
                      {sec.code}
                    </span>
                    <span className="truncate">{sec.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Paid / Bot Campaign Likelihood Card */}
        <CampaignLikelihoodStrip coordination={topic?.coordination} />

        {/* 2. Platform Mix Card (Calibrated 3D Vertical Channel Pillar Spectrum) */}
        <div style={{ animationDelay: "100ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-5 w-full">
          <div className="flex items-center justify-between mb-4">
            <p className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em]">
              Platform Mix
            </p>
            <span className="text-[0.6875rem] font-semibold text-[#64748B] dark:text-zinc-400">
              {region === "All India" ? "National" : region}
            </span>
          </div>

          <div className="relative">
            {/* Subtle horizontal calibration hairlines behind the pillar tracks */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-[26px] h-[104px] flex flex-col justify-between"
            >
              <div className="border-t border-dashed border-[#DCE3EF]/85 dark:border-[#232329]" />
              <div className="border-t border-dashed border-[#DCE3EF]/85 dark:border-[#232329]" />
              <div className="border-t border-[#DCE3EF] dark:border-[#282830]" />
            </div>

            <div className="relative z-10 grid grid-cols-4 gap-1.5 items-end">
              {platforms.map((p, i) => {
                const pct = Number(platformMix[i] ?? 0);
                const isActive = hoveredPlat === p.key;
                const isDimmed = hoveredPlat !== null && hoveredPlat !== p.key;
                const fillHeight = pct === 0 ? 4 : Math.max(8, pct);
                return (
                  <button
                    key={p.key}
                    type="button"
                    aria-label={`${p.name}: ${pct}% share`}
                    onMouseEnter={() => setHoveredPlat(p.key)}
                    onMouseLeave={() => setHoveredPlat(null)}
                    onFocus={() => setHoveredPlat(p.key)}
                    onBlur={() => setHoveredPlat(null)}
                    className={`group flex flex-col items-center gap-2 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#2F65D9]/50 rounded-xl py-0.5 transition-opacity duration-200 ${
                      isDimmed ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <span
                      className={`text-[0.8125rem] font-bold tnum leading-none transition-colors duration-150 ${
                        isActive ? "text-[#2F65D9] dark:text-[#7AA4FF]" : p.activeAccent
                      }`}
                    >
                      {pct}%
                    </span>

                    <div
                      className={`w-full h-[104px] rounded-xl bg-[#EEF2F8]/95 dark:bg-[#0D0D10] border p-1 flex items-end shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1.5px_3px_rgba(0,0,0,0.45)] transition-all duration-200 ${
                        isActive
                          ? "border-[#2F65D9]/55 dark:border-[#5B8DF9]/60 -translate-y-0.5 shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06),0_6px_14px_-6px_rgba(47,101,217,0.22)]"
                          : "border-[#DCE3EF] dark:border-[#232329] group-hover:border-[#CFD8E6] dark:group-hover:border-[#344664]"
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

                    <span
                      className={`text-[0.625rem] font-semibold leading-none whitespace-nowrap transition-colors duration-150 ${
                        isActive ? "text-[#0F172A] dark:text-zinc-100" : "text-[#475569] dark:text-zinc-400"
                      }`}
                    >
                      {p.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 3. Tracked Trends Card */}
        <div style={{ animationDelay: "160ms" }} className="ui-rise trends-paper-card-3d rounded-2xl p-5 w-full">
          <div className="flex items-center justify-between pb-3 mb-2.5 border-b border-[#E6EAF2] dark:border-[#212127]">
            <h3 className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.10em]">
              Tracked Trends
            </h3>
            <span className="text-[0.6875rem] font-semibold text-[#64748B] dark:text-zinc-400 tnum">
              {related.length} shown · {range} change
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
              className="w-full px-2.5 py-1.5 text-xs bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#25252C] rounded-lg text-gray-800 dark:text-zinc-100 placeholder:text-gray-500 dark:placeholder:text-zinc-400 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] focus:outline-none focus:border-[#2F65D9] dark:focus:border-[#5B8DF9] focus:bg-white dark:focus:bg-[#141418] transition-colors"
            />
          </div>

          <div className="space-y-1">
            {related.map((t, idx) => {
              const isHover = hoveredTrendId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  style={{ animationDelay: `${Math.min(idx, 7) * 30}ms` }}
                  onMouseEnter={() => setHoveredTrendId(t.id)}
                  onMouseLeave={() => setHoveredTrendId(null)}
                  onFocus={() => setHoveredTrendId(t.id)}
                  onBlur={() => setHoveredTrendId(null)}
                  onClick={() => onSelectTopic(t.id)}
                  className="ui-rise w-full text-left p-2 rounded-xl hover:bg-[#F4F6FA] dark:hover:bg-[#19191F] border border-transparent hover:border-[#DCE2EC] dark:hover:border-[#282830] hover:translate-x-0.5 active:scale-[0.985] transition-[background-color,border-color,transform] duration-150 group flex items-center justify-between gap-2.5 cursor-pointer"
                  title={`Switch to ${t.name}`}
                >
                  <div className="flex-grow min-w-0 pr-1">
                    <span className="block text-[12.5px] font-semibold text-gray-800 dark:text-zinc-200 truncate leading-snug group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] transition-colors">
                      {t.name}
                    </span>
                    <span className="block text-[10.5px] text-gray-500 dark:text-zinc-400 mt-0.5 truncate font-medium">
                      {t.cat} · {fmt(volOf(t, null, "All India"))}
                    </span>
                  </div>
                  <div className="shrink-0 flex items-center gap-2" title={`Trend growth over ${range}: ${formatGrowthLabel(t.growth)}`}>
                    <Sparkline t={t} range={range} active={isHover} />
                    <span className={`text-[11px] font-bold w-11 text-right tnum ${t.growth >= 0 ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-gray-600 dark:text-zinc-400"}`}>
                      {formatGrowthLabel(t.growth)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-gray-500 dark:text-zinc-400 text-center mt-3 pt-2.5 border-t border-[#E6EAF2] dark:border-[#212127] font-medium">
            Select trend to inspect report
          </p>
        </div>
      </div>
    </aside>
  );
}

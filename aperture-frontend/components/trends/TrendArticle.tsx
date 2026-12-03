"use client";

import { TrendChart } from "./TrendChart";
import { TrendDemographics } from "./TrendDemographics";
import { TrendEmotions } from "./TrendEmotions";
import { TrendMap } from "./TrendMap";
import { TrendNetwork } from "./TrendNetwork";
import { NarrativeLandscape } from "./NarrativeLandscape";
import { hash, rng, EMO, QUOTE, fmt, volOf, reachOf, getNarrativesForTopic } from "@/lib/data";
import { useEffect, useState } from "react";
import { PlatformIcon } from "./PlatformIcon";


function useCountUp(target: number, durationMs = 600): number {
  const [val, setVal] = useState(target);
  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !Number.isFinite(target)) {
      setVal(target);
      return;
    }
    const startTime = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setVal(Math.round(target * eased));
      if (t < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, durationMs]);
  return val;
}

export function TrendArticle({
  topic,
  range,
  region,
  forecast,
  setForecast,
  selectedState,
  setSelectedState,
  loadingDetail = false,
  syncLabel,
}: {
  topic: any;
  range: string;
  region: string;
  forecast: boolean;
  setForecast: (v: boolean) => void;
  selectedState: string | null;
  setSelectedState: (v: string | null) => void;
  loadingDetail?: boolean;
  syncLabel?: string;
}) {
  const [feed, setFeed] = useState<any[]>([]);
  const [platformFilter, setPlatformFilter] = useState<"all" | "x" | "reddit" | "telegram">("all");
  const [feedSort, setFeedSort] = useState<"recent" | "top">("recent");
  const [expandedPostId, setExpandedPostId] = useState<string | number | null>(null);
  const [isPrintingSheet, setIsPrintingSheet] = useState(true);

  useEffect(() => {
    setPlatformFilter("all");
    setFeedSort("recent");
    setExpandedPostId(null);
    setIsPrintingSheet(true);
    const id = window.setTimeout(() => setIsPrintingSheet(false), 620);
    return () => window.clearTimeout(id);
  }, [topic?.id]);

  useEffect(() => {
    if (Array.isArray(topic?.realFeed) && topic.realFeed.length > 0) {
      const f = topic.realFeed.map((item: any) => {
        const platSlug = String(item.platform || "X").toLowerCase();
        const plat =
          platSlug === "reddit"
            ? { id: "reddit", n: "Reddit", c: "#FF4500" }
            : platSlug === "telegram"
            ? { id: "telegram", n: "Telegram", c: "#24A1DE" }
            : { id: "x", n: "X", c: "#000000" };
        return {
          id: item.id,
          plat,
          author: item.author || "@user",
          emObj: {
            k: item.emotionKey || "neutral",
            label: item.emotionLabel || "Neutral",
            c: item.emotionColor || "#9aa0a6",
          },
          text: item.text,
          ago: item.ago || "recently",
          likes: item.likes ?? 0,
          reposts: item.reposts ?? 0,
          url: item.url || null,
        };
      });
      setFeed(f);
      return;
    }

    if (topic?.isRealData) {
      setFeed([]);
      return;
    }

    // Fallback synthetic feed only for offline/demo mock topics
    const r = rng(hash(topic.id + range + "feed"));
    const platforms = [
      { id: "x", n: "X", c: "#000000" },
      { id: "reddit", n: "Reddit", c: "#FF4500" },
      { id: "telegram", n: "Telegram", c: "#24A1DE" },
    ];
    const f = [];
    for(let i=0; i<12; i++) {
      const emoKeys = Object.keys(topic.emo || { neutral: 100 });
      const emoKey = emoKeys[Math.floor(r() * emoKeys.length)];
      const emObj = EMO.find(e => e.k === emoKey) || EMO[EMO.length - 1];
      const plat = platforms[Math.floor(r() * platforms.length)];
      f.push({
        id: i,
        plat,
        author: `@user_${Math.floor(r() * 90000) + 10000}`,
        emObj,
        text: QUOTE[emoKey] || "",
        ago: `${Math.floor(r() * 23) + 1}h ago`,
      });
    }
    setFeed(f);
  }, [topic.id, topic.realFeed, topic.emo, range]);

  const dossierRef = `APT-${String((hash(String(topic?.id || "trend")) % 9000) + 1000)}`;
  const targetVol = volOf(topic, selectedState, region);
  const targetReach = reachOf(topic, selectedState, region);
  const targetGrowth = Number(topic?.growth ?? 0);
  const animatedVol = useCountUp(targetVol);
  const animatedReach = useCountUp(targetReach);
  const animatedGrowth = useCountUp(targetGrowth);

  return (
    <div
      className={`relative flex-grow w-full order-1 lg:order-2 min-w-0 research-paper-stack ${
        isPrintingSheet ? "dossier-print-enter" : ""
      }`}
    >
      <div aria-hidden="true" className="research-paper-underlay-2 no-print" />
      <div aria-hidden="true" className="research-paper-underlay-1 no-print" />

      <article className="relative z-10 w-full timeline research-paper-sheet">
      {/* Editorial Research Report Header (reading mode) */}
      <header className="dossier-cover-masthead mb-10 pb-8 border-b border-gray-200/80 relative">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 mb-5 border-b border-gray-100">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#F4F5F7] border border-gray-200/80 text-[11px] font-semibold text-gray-800 tracking-wide">
              {topic.cat}
            </span>
            <span className="text-xs font-medium text-gray-500 tnum">
              Report {dossierRef}
            </span>
          </div>
          <span className="text-xs font-medium text-gray-500">
            {loadingDetail
              ? "Updating report..."
              : (syncLabel || "Live edition")
                  .replace(/LIVE DB\s*·\s*/i, "")
                  .toLowerCase()
                  .replace(/\b\w/g, (c) => c.toUpperCase())}
          </span>
        </div>

        <h1 className="text-3xl sm:text-[2.4rem] leading-[1.15] font-bold text-gray-900 tracking-tight mb-3">
          {topic.name}
        </h1>
        <p className="text-[15px] sm:text-base text-gray-600 leading-relaxed max-w-3xl mb-6">
          {topic.desc}
        </p>

        {/* Single Authoritative Headline Key Figures Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#F4F5F7] border border-gray-200/80 rounded-xl px-4 py-3.5">
          <div style={{ animationDelay: "40ms" }} className="ui-rise rounded-lg px-2 py-1 -mx-1 transition-all duration-200 hover:-translate-y-0.5 hover:bg-white hover:shadow-2xs">
            <p className="text-[11px] font-semibold text-gray-600">Mentions</p>
            <p className="text-lg font-bold text-gray-900 tnum mt-0.5">{fmt(animatedVol)}</p>
          </div>
          <div style={{ animationDelay: "90ms" }} className="ui-rise sm:border-l sm:border-gray-200/80 sm:pl-4 rounded-lg px-2 py-1 transition-all duration-200 hover:-translate-y-0.5 hover:bg-white hover:shadow-2xs">
            <p className="text-[11px] font-semibold text-gray-600">Total reach</p>
            <p className="text-lg font-bold text-gray-900 tnum mt-0.5">{fmt(animatedReach)}</p>
          </div>
          <div style={{ animationDelay: "140ms" }} className="ui-rise sm:border-l sm:border-gray-200/80 sm:pl-4 rounded-lg px-2 py-1 transition-all duration-200 hover:-translate-y-0.5 hover:bg-white hover:shadow-2xs">
            <p className="text-[11px] font-semibold text-gray-600">Velocity</p>
            <p className="text-lg font-bold text-[#1a73e8] tnum mt-0.5">
              {animatedGrowth >= 0 ? `+${animatedGrowth}%` : `${animatedGrowth}%`}
            </p>
          </div>
          <div style={{ animationDelay: "190ms" }} className="ui-rise sm:border-l sm:border-gray-200/80 sm:pl-4 rounded-lg px-2 py-1 transition-all duration-200 hover:-translate-y-0.5 hover:bg-white hover:shadow-2xs">
            <p className="text-[11px] font-semibold text-gray-600">Coverage</p>
            <p className="text-sm font-semibold text-gray-800 mt-1 truncate">
              {selectedState || region} · {range}
            </p>
          </div>
        </div>
      </header>

      {/* 00 — Presentation Cover */}
      <section className="present-cover slide-panel">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50/90 border border-blue-100 text-blue-700 text-xs font-semibold uppercase tracking-wider mb-5">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
          <span>{topic.cat}</span>
          <span className="text-blue-300">|</span>
          <span>Executive Research Briefing</span>
        </div>
        <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold text-gray-900 mb-5 leading-tight tracking-tight">
          {topic.name}
        </h1>
        <p className="text-base sm:text-lg lg:text-xl text-gray-500 max-w-2xl mb-10 leading-relaxed font-normal">
          {topic.desc}
        </p>

        <div className="grid grid-cols-3 gap-6 lg:gap-8 bg-white border border-gray-200/80 p-8 lg:p-10 rounded-2xl shadow-sm w-full max-w-3xl">
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Mentions</p>
            <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(volOf(topic, selectedState, region))}</p>
          </div>
          <div className="border-l border-gray-100 pl-6 lg:pl-8">
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Total Reach</p>
            <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(reachOf(topic, selectedState, region))}</p>
          </div>
          <div className="border-l border-gray-100 pl-6 lg:pl-8">
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Growth Velocity</p>
            <p className="text-3xl lg:text-4xl font-extrabold text-blue-600 tnum">
              {topic.growth >= 0 ? `+${topic.growth}%` : `${topic.growth}%`}
            </p>
          </div>
        </div>
      </section>

      {/* 01 — chart */}
      <section id="sec-1" className="reveal in slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-baseline justify-between gap-4 mb-2.5">
          <div className="flex items-center gap-2.5">
            <span className="marker">§1</span>
            <h2 className="text-xl font-bold text-gray-900 tracking-tight">Interest over time</h2>
          </div>
          <label className="flex items-center gap-2 text-[11px] font-bold text-gray-600 uppercase tracking-wider cursor-pointer select-none shrink-0 hover:text-gray-900 transition-colors">
            <input type="checkbox" checked={forecast} onChange={(e) => setForecast(e.target.checked)} className="accent-[#1a73e8] w-3.5 h-3.5 cursor-pointer" /> Forecast
          </label>
        </div>
        <p className="text-sm text-gray-600 leading-relaxed mb-5">Mention volume through the selected window, indexed against the peak. Enable Forecast to inspect the six-step outlook.</p>
        
        <TrendChart topic={topic} range={range} region={region} forecast={forecast} />
        
      </section>

      {/* 02 — narrative landscape & emotional signals */}
      <section id="sec-2" className="reveal in scroll-animate border-t border-gray-200/80 slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center gap-2.5 mb-2">
          <span className="marker">§2</span>
          <h2 className="text-xl font-bold text-gray-900 tracking-tight">Narrative landscape</h2>
        </div>
        <NarrativeLandscape
          narratives={topic.narratives || getNarrativesForTopic(topic.id)}
          topicName={topic.name}
          topicId={topic.id}
          topic={topic}
          embedded
        />
        <div className="mt-9 pt-7 border-t border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 tracking-tight mb-2">Emotional signals</h3>
          <TrendEmotions topic={topic} />
        </div>
      </section>

      {/* 03 — demographics */}
      <section id="sec-3" className="reveal in scroll-animate border-t border-gray-200/80 slide-panel present-demo-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center justify-center lg:justify-start gap-2.5 mb-2 flex-wrap">
          <span className="marker">§3</span>
          <h2 className="text-xl font-bold text-gray-900 tracking-tight">Who&apos;s talking</h2>
          <span className="text-[11px] font-medium text-gray-600 bg-[#F4F5F7] border border-gray-200/80 px-2.5 py-0.5 rounded-full">
            Inferred audience signals
          </span>
        </div>
        <p className="text-sm text-gray-600 leading-relaxed mb-6">
          Languages are detected directly from collected posts; age, gender, and affinity cohorts are estimated from post context and author bios.
        </p>
        <TrendDemographics topic={topic} />
      </section>

      {/* 04 — map */}
      <section id="sec-4" className="reveal in scroll-animate border-t border-gray-200/80 slide-panel present-map-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2 map-header">
          <div className="flex items-center gap-2.5">
            <span className="marker">§4</span>
            <h2 className="text-xl font-bold text-gray-900 tracking-tight">Regional distribution</h2>
          </div>
          {selectedState && (
            <button onClick={() => setSelectedState(null)} className="text-[11px] font-medium text-red-600 bg-red-50 px-2 py-1 rounded hover:bg-red-100 transition-colors">
              Clear filter: {selectedState}
            </button>
          )}
        </div>
        <p className="text-sm text-gray-600 leading-relaxed mb-4 map-desc">Relevance score by state for this window. The origin region where the trend primarily started is highlighted in vibrant yellow.</p>
        <TrendMap topic={topic} region={region} selectedState={selectedState} setSelectedState={setSelectedState} />
      </section>

      {/* 05 — network */}
      <section id="sec-5" className="reveal in scroll-animate border-t border-gray-200/80 slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <TrendNetwork topic={topic} range={range} sectionPrefix={<span className="marker">§5</span>} />
      </section>

      {/* 06 — feed */}
      <section id="sec-6" className="reveal in scroll-animate border-t border-gray-200/80 slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center gap-2.5 mb-2">
          <span className="marker">§6</span>
          <h2 className="text-xl font-bold text-gray-900 tracking-tight">What they&apos;re saying</h2>
        </div>
        <div className="flex flex-col gap-3 mb-5">
          <p className="text-sm text-gray-600 leading-relaxed">
            {topic?.realFeed?.length > 0
              ? "Collected social posts across X, Reddit, and Telegram for this trend."
              : "Representative quotes capturing the core sentiment breakdown of the selected window."}
          </p>
          {feed.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div
                role="group"
                aria-label="Filter posts by platform"
                className="inline-flex items-center bg-[#F4F5F7] border border-gray-200/80 rounded-xl p-0.5 overflow-x-auto"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "x", label: "X" },
                    { id: "reddit", label: "Reddit" },
                    { id: "telegram", label: "Telegram" },
                  ] as const
                ).map((opt) => {
                  const count =
                    opt.id === "all"
                      ? feed.length
                      : feed.filter((f) => String(f.plat?.id || "").toLowerCase() === opt.id).length;
                  const active = platformFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPlatformFilter(opt.id)}
                      className={`px-3 py-1 rounded-[9px] text-xs whitespace-nowrap transition-all duration-200 cursor-pointer tnum ${
                        active
                          ? "bg-white text-gray-900 font-semibold shadow-2xs"
                          : "text-gray-600 hover:text-gray-900 font-medium"
                      }`}
                    >
                      {opt.label} ({count})
                    </button>
                  );
                })}
              </div>

              <div
                role="group"
                aria-label="Sort posts"
                className="inline-flex items-center bg-[#F4F5F7] border border-gray-200/80 rounded-xl p-0.5 text-[11.5px]"
              >
                <button
                  type="button"
                  aria-pressed={feedSort === "recent"}
                  onClick={() => setFeedSort("recent")}
                  className={`px-2.5 py-1 rounded-[9px] transition-all duration-200 cursor-pointer ${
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
                  className={`px-2.5 py-1 rounded-[9px] transition-all duration-200 cursor-pointer ${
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

        {/* Normal scrollable feed in standard reading mode */}
        {(() => {
          const filtered =
            platformFilter === "all"
              ? feed
              : feed.filter((f) => String(f.plat?.id || "").toLowerCase() === platformFilter);
          const visibleFeed =
            feedSort === "top"
              ? [...filtered].sort(
                  (a, b) => (Number(b.likes || 0) + Number(b.reposts || 0) * 2) - (Number(a.likes || 0) + Number(a.reposts || 0) * 2)
                )
              : filtered;
          return (
            <div className="normal-feed-box interactive-card bg-white border border-gray-200/80 rounded-xl shadow-xs overflow-hidden">
              <div className="max-h-[400px] overflow-y-auto scroll p-2">
                {visibleFeed.length === 0 ? (
                  <div className="p-6 text-center text-sm text-gray-500">
                    {feed.length === 0
                      ? "No collected posts stored for this trend yet."
                      : `No ${platformFilter.toUpperCase()} posts in this sample yet.`}
                  </div>
                ) : visibleFeed.map((f) => {
                  const isExpanded = expandedPostId === f.id;
                  return (
                    <div
                      key={f.id}
                      onClick={() => setExpandedPostId(isExpanded ? null : f.id)}
                      className={`p-4 border-b border-gray-100 last:border-0 border-l-2 transition-all duration-200 cursor-pointer ${
                        isExpanded
                          ? "bg-[#F4F5F7] border-l-[#1a73e8]"
                          : "border-l-transparent hover:bg-[#F4F5F7]/75 hover:border-l-[#1a73e8]/55 hover:pl-5"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <PlatformIcon platform={f.plat.id || f.plat.n} size="sm" />
                          <span className="text-[13px] font-bold text-gray-900 truncate">
                            {f.author || `@user_${f.userId}`}
                          </span>
                          <span className="text-[12px] text-gray-500 font-medium shrink-0">{f.ago}</span>
                        </div>
                        <span className="text-[11px] font-medium text-gray-500 shrink-0">
                          {isExpanded ? "Collapse" : "Inspect"}
                        </span>
                      </div>
                      <p className={`text-[14px] text-[#3c4043] mb-3 leading-relaxed font-medium ${isExpanded ? "" : "line-clamp-3"}`}>
                        {f.text}
                      </p>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider"
                            style={{
                              color: f.emObj.c,
                              backgroundColor: `${f.emObj.c}15`
                            }}
                          >
                            {f.emObj.label}
                          </span>
                          {(f.likes > 0 || f.reposts > 0) && (
                            <span className="text-[11px] text-gray-500 font-medium tnum">
                              {fmt(f.likes)} likes · {fmt(f.reposts)} reposts
                            </span>
                          )}
                        </div>
                        {f.url && (
                          <a
                            href={f.url}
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
                })}
              </div>
            </div>
          );
        })()}

        {/* Expansive 6-quote grid in presentation mode */}
        <div className="present-quotes-grid grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {feed.slice(0, 6).map((f) => (
            <div
              key={f.id}
              className="bg-white border border-gray-200/90 rounded-xl p-4 shadow-sm flex flex-col justify-between hover:border-gray-300 transition-all"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-1.5">
                    <PlatformIcon platform={f.plat.id || f.plat.n} size="sm" />
                    <span className="text-[12px] font-bold text-gray-800">{f.author || `@user_${f.userId}`}</span>
                  </div>
                  <span className="text-[11px] text-gray-400 font-medium">{f.ago}</span>
                </div>
                <p className="text-[13px] text-gray-700 font-medium leading-snug mb-3">
                  “{f.text}”
                </p>
              </div>
              <div className="pt-2 border-t border-gray-50 flex items-center justify-between">
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider"
                  style={{
                    color: f.emObj.c,
                    backgroundColor: `${f.emObj.c}15`,
                  }}
                >
                  {f.emObj.label}
                </span>
                <span className="text-[11px] font-medium text-gray-400 capitalize">{f.plat.n}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
      </article>
    </div>
  );
}

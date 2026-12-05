"use client";

import { TrendChart } from "./TrendChart";
import { TrendDemographics } from "./TrendDemographics";
import { TrendEmotions } from "./TrendEmotions";
import { TrendMap } from "./TrendMap";
import { TrendNetwork } from "./TrendNetwork";
import { NarrativeLandscape } from "./NarrativeLandscape";
import { hash, rng, EMO, QUOTE, fmt, volOf, reachOf, regionFactor, getNarrativesForTopic } from "@/lib/data";
import { useEffect, useRef, useState } from "react";
import { PlatformIcon } from "./PlatformIcon";
import { PrintDossierHeader, PrintDossierAppendix } from "./PrintDossierAppendix";
import { StickyReportBanner } from "@/components/StickyReportBanner";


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

export function TrendArticle({
  topic,
  range,
  region,
  forecast,
  setForecast,
  selectedState,
  setSelectedState,
}: {
  topic: any;
  range: string;
  region: string;
  forecast: boolean;
  setForecast: (v: boolean) => void;
  selectedState: string | null;
  setSelectedState: (v: string | null) => void;
}) {
  const [feed, setFeed] = useState<any[]>([]);
  const [platformFilter, setPlatformFilter] = useState<"all" | "x" | "reddit" | "telegram" | "youtube">("all");
  const [feedSort, setFeedSort] = useState<"recent" | "top">("recent");
  const [expandedPostId, setExpandedPostId] = useState<string | number | null>(null);
  const [isPrintingSheet, setIsPrintingSheet] = useState(true);
  const titleRef = useRef<HTMLHeadingElement>(null);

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
            : platSlug === "youtube"
            ? { id: "youtube", n: "YouTube", c: "#FF0000" }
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
          replies: item.replies ?? 0,
          isReply: Boolean(item.isReply),
          conversationId: item.conversationId || null,
          replyToHandle: item.replyToHandle || null,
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

  const factor = regionFactor(topic, selectedState, region);
  const targetVol = volOf(topic, selectedState, region);
  const targetReach = reachOf(topic, selectedState, region);
  const allTimeScaledVol = Math.round(Number(topic?.allTimeVol ?? topic?.vol ?? 0) * factor);
  const allTimeScaledReach = Math.round(Number(topic?.allTimeReach ?? topic?.reach ?? 0) * factor);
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
      <StickyReportBanner
        targetRef={titleRef}
        prefixLabel="Exploring trend:"
        title={topic.name}
      />
      {/* Editorial Research Report Header (reading mode) */}
      <header className="dossier-cover-masthead mb-10 pb-9 border-b border-[#E3E8F1] relative">
        <PrintDossierHeader topic={topic} range={range} region={region} selectedState={selectedState} />
        <div className="mb-4">
          <h1 ref={titleRef} className="trends-title-slanted text-[1.65rem] sm:text-[2.2rem] leading-[1.16] font-bold text-white tracking-[-0.02em]">
            {topic.name}
          </h1>
        </div>
        <p className="text-[0.9375rem] sm:text-base text-[#475569] leading-[1.6] text-pretty max-w-3xl mb-7">
          {topic.desc}
        </p>

        {/* 4-Card Tactile 3D Research KPI Tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          <div
            style={{ animationDelay: "40ms" }}
            title={
              allTimeScaledVol > Math.round(targetVol)
                ? `${fmt(targetVol)} mentions in ${range} window · ${fmt(allTimeScaledVol)} total tracked`
                : `${fmt(targetVol)} mentions in ${range} window`
            }
            className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6]"
          >
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
              Mentions · {range}
            </p>
            <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1">{fmt(animatedVol)}</p>
          </div>
          <div
            style={{ animationDelay: "90ms" }}
            title={
              allTimeScaledReach > Math.round(targetReach)
                ? `${fmt(targetReach)} reach in ${range} window · ${fmt(allTimeScaledReach)} total tracked`
                : `${fmt(targetReach)} reach in ${range} window`
            }
            className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6]"
          >
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
              Total Reach · {range}
            </p>
            <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1">{fmt(animatedReach)}</p>
          </div>
          <div
            style={{ animationDelay: "140ms" }}
            className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6]"
          >
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
              Velocity · {range}
            </p>
            <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#2F65D9] tnum mt-1">
              {animatedGrowth >= 0 ? `+${animatedGrowth}%` : `${animatedGrowth}%`}
            </p>
          </div>
          <div
            style={{ animationDelay: "190ms" }}
            className="ui-rise rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] px-4 py-3.5 shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)] transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6]"
          >
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">Coverage</p>
            <p key={`${selectedState || region}-${range}`} className="dossier-metric-pop text-[0.9375rem] font-bold text-[#0F172A] mt-2 truncate tnum">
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
        <div className="mb-6">
          <h1 className="trends-title-slanted text-3xl sm:text-4xl lg:text-5xl font-bold text-white leading-tight tracking-tight">
            {topic.name}
          </h1>
        </div>
        <p className="text-base sm:text-lg lg:text-xl text-gray-500 max-w-2xl mb-10 leading-relaxed font-normal">
          {topic.desc}
        </p>

        <div className="grid grid-cols-3 gap-6 lg:gap-8 bg-white border border-gray-200/80 p-8 lg:p-10 rounded-2xl shadow-sm w-full max-w-3xl">
          <div>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Mentions · {range}</p>
            <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(volOf(topic, selectedState, region))}</p>
          </div>
          <div className="border-l border-gray-100 pl-6 lg:pl-8">
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Total Reach · {range}</p>
            <p className="text-3xl lg:text-4xl font-extrabold text-gray-900 tnum">{fmt(reachOf(topic, selectedState, region))}</p>
          </div>
          <div className="border-l border-gray-100 pl-6 lg:pl-8">
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">Growth Velocity · {range}</p>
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
            <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Interest over time</h2>
          </div>
          <label className="flex items-center gap-2 text-[0.6875rem] font-bold text-[#475569] uppercase tracking-[0.08em] cursor-pointer select-none shrink-0 hover:text-[#0F172A] transition-colors">
            <input type="checkbox" checked={forecast} onChange={(e) => setForecast(e.target.checked)} className="accent-[#2F65D9] w-3.5 h-3.5 cursor-pointer" /> Forecast
          </label>
        </div>
        <p className="text-[0.875rem] text-[#525E70] leading-[1.55] text-pretty mb-5">Mention volume through the selected window, indexed against the peak. Enable Forecast to inspect the six-step outlook.</p>
        
        <TrendChart topic={topic} range={range} region={region} forecast={forecast} />
        
      </section>

      {/* 02 — narrative landscape & emotional signals */}
      <section id="sec-2" className="reveal in scroll-animate border-t border-[#DCE2EE] slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center gap-2.5 mb-2">
          <span className="marker">§2</span>
          <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Narrative landscape</h2>
        </div>
        <NarrativeLandscape
          narratives={topic.narratives || getNarrativesForTopic(topic.id)}
          topicName={topic.name}
          topicId={topic.id}
          topic={topic}
          embedded
        />
        <div className="mt-9 pt-7 border-t border-[#E6EAF2]">
          <h3 className="text-[1.0625rem] font-bold text-[#0F172A] tracking-[-0.01em] mb-2">Emotional signals</h3>
          <TrendEmotions topic={topic} />
        </div>

        {topic?.pressIntel && (
          <div className="mt-9 pt-7 border-t border-[#E6EAF2]" data-testid="press-domain-intelligence">
            <div className="mb-3">
              <h3 className="text-[1.0625rem] font-bold text-[#0F172A] tracking-[-0.01em]">
                Press context
              </h3>
              <p className="text-[0.8125rem] text-[#525E70]">
                Google News India RSS coverage compared against live social sentiment.
              </p>
            </div>

            <div className="trends-paper-card-3d rounded-xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                <p className="text-[0.8125rem] text-[#1E293B] font-medium">
                  {topic.pressIntel.summary}
                </p>
                <div className="flex items-center gap-3 text-[0.75rem] font-semibold tnum shrink-0">
                  {topic.pressIntel.pressToneScore !== null && (
                    <span className="text-[#334155]">
                      Press tone:{" "}
                      <span className={topic.pressIntel.pressToneScore >= 0 ? "text-[#18794E]" : "text-[#B91C1C]"}>
                        {topic.pressIntel.pressToneScore >= 0 ? `+${topic.pressIntel.pressToneScore}` : topic.pressIntel.pressToneScore}
                      </span>
                    </span>
                  )}
                  {topic.pressIntel.socialToneScore !== null && (
                    <span className="text-[#334155]">
                      Social tone:{" "}
                      <span className={topic.pressIntel.socialToneScore >= 0 ? "text-[#2F65D9]" : "text-[#B91C1C]"}>
                        {topic.pressIntel.socialToneScore >= 0 ? `+${topic.pressIntel.socialToneScore}` : topic.pressIntel.socialToneScore}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {Array.isArray(topic.pressIntel.articles) && topic.pressIntel.articles.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 mt-3 pt-3 border-t border-[#E6EAF2]/80">
                  {topic.pressIntel.articles.slice(0, 6).map((art: any, idx: number) => (
                    <a
                      key={`${art.link}-${idx}`}
                      href={art.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group block rounded-lg border border-[#E2E8F0] bg-[#FAFBFD] hover:bg-white hover:border-[#BFD0EC] px-3 py-2.5 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-[0.6875rem] font-bold uppercase tracking-wide text-[#475569] truncate">
                          {art.publisher || "Indian Press"}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="px-1.5 py-0.5 rounded text-[0.625rem] font-semibold bg-[#EEF2F7] text-[#475569] uppercase">
                            {art.lang || "en"}
                          </span>
                          <span
                            title={`Headline tone: ${art.sentimentLabel || "neutral"}`}
                            className={`w-2 h-2 rounded-full ${
                              art.sentimentLabel === "positive"
                                ? "bg-[#16A34A]"
                                : art.sentimentLabel === "negative"
                                  ? "bg-[#DC2626]"
                                  : "bg-[#94A3B8]"
                            }`}
                          />
                        </div>
                      </div>
                      <p className="text-[0.8125rem] font-semibold text-[#0F172A] group-hover:text-[#2F65D9] line-clamp-2 leading-snug">
                        {art.title}
                      </p>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 03 — demographics */}
      <section id="sec-3" className="reveal in scroll-animate border-t border-[#DCE2EE] slide-panel present-demo-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center justify-center lg:justify-start gap-2.5 mb-2 flex-wrap">
          <span className="marker">§3</span>
          <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Who&apos;s talking</h2>
          <span className="text-[0.6875rem] font-semibold text-[#5B6472] bg-[#F4F6FA] border border-[#DCE2EC] px-2.5 py-0.5 rounded-full">
            Inferred audience signals
          </span>
        </div>
        <p className="text-[0.875rem] text-[#525E70] leading-[1.55] text-pretty mb-6">
          Languages are detected directly from collected posts; age, gender, and affinity cohorts are estimated from post context and author bios.
        </p>
        <TrendDemographics topic={topic} />
      </section>

      {/* 04 — map */}
      <section id="sec-4" className="reveal in scroll-animate border-t border-[#DCE2EE] slide-panel present-map-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2 map-header">
          <div className="flex items-center gap-2.5">
            <span className="marker">§4</span>
            <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">Regional distribution</h2>
          </div>
          {selectedState && (
            <button onClick={() => setSelectedState(null)} className="text-[0.6875rem] font-semibold text-red-600 bg-red-50 px-2 py-1 rounded hover:bg-red-100 transition-colors cursor-pointer">
              Clear filter: {selectedState}
            </button>
          )}
        </div>
        <p className="text-[0.875rem] text-[#525E70] leading-[1.55] text-pretty mb-4 map-desc">Relevance score by state for this window. The origin region where the trend primarily started is highlighted in vibrant yellow.</p>
        <TrendMap topic={topic} region={region} selectedState={selectedState} setSelectedState={setSelectedState} />
      </section>

      {/* 05 — network */}
      <section id="sec-5" className="reveal in scroll-animate border-t border-[#DCE2EE] slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <TrendNetwork topic={topic} range={range} sectionPrefix={<span className="marker">§5</span>} />
      </section>

      {/* 06 — feed */}
      <section id="sec-6" className="reveal in scroll-animate border-t border-[#DCE2EE] slide-panel scroll-mt-24">
        <div className="slide-kicker presentation-only items-center gap-2 text-xs uppercase tracking-wider mb-2 select-none">
          <span className="px-2 py-0.5 rounded-md bg-blue-50/90 border border-blue-100/80 font-bold text-blue-700 text-[10px] tracking-widest">{topic.cat}</span>
          <span className="text-gray-900 font-bold tracking-tight text-xs">{topic.name}</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500 font-medium tracking-normal text-[11px] normal-case">Executive Research Briefing</span>
        </div>
        <div className="flex items-center gap-2.5 mb-2">
          <span className="marker">§6</span>
          <h2 className="text-[1.25rem] font-bold text-[#0F172A] tracking-[-0.015em]">What they&apos;re saying</h2>
        </div>
        <div className="flex flex-col gap-3 mb-5">
          <p className="text-[0.875rem] text-[#525E70] leading-[1.55] text-pretty">
            {topic?.realFeed?.length > 0
              ? "Collected social posts across X, Reddit, Telegram, and YouTube for this trend."
              : "Representative quotes capturing the core sentiment breakdown of the selected window."}
          </p>
          {feed.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div
                role="group"
                aria-label="Filter posts by platform"
                className="inline-flex items-center bg-[#F4F6FA]/90 border border-[#DCE2EC] rounded-xl p-0.5 overflow-x-auto shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "x", label: "X" },
                    { id: "reddit", label: "Reddit" },
                    { id: "telegram", label: "Telegram" },
                    { id: "youtube", label: "YouTube" },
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
                      className={`ui-chip-interactive px-3 py-1 rounded-[9px] text-xs whitespace-nowrap cursor-pointer tnum ${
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
                className="inline-flex items-center bg-[#F4F6FA]/90 border border-[#DCE2EC] rounded-xl p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]"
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

        {/* Normal scrollable feed in standard reading mode */}
        {(() => {
          const filtered =
            platformFilter === "all"
              ? feed
              : feed.filter((f) => String(f.plat?.id || "").toLowerCase() === platformFilter);
          const visibleFeed =
            feedSort === "top"
              ? [...filtered].sort(
                  (a, b) =>
                    (Number(b.likes || 0) + Number(b.reposts || 0) * 2 + Number(b.replies || 0) * 1.5) -
                    (Number(a.likes || 0) + Number(a.reposts || 0) * 2 + Number(a.replies || 0) * 1.5)
                )
              : filtered;
          return (
            <div className="normal-feed-box interactive-card trends-plate-3d rounded-2xl overflow-hidden">
              <div key={`${platformFilter}-${feedSort}`} className="max-h-[400px] overflow-y-auto scroll p-2">
                {visibleFeed.length === 0 ? (
                  <div className="p-6 text-center text-sm text-gray-500">
                    {feed.length === 0
                      ? "No collected posts stored for this trend yet."
                      : `No ${platformFilter.toUpperCase()} posts in this sample yet.`}
                  </div>
                ) : visibleFeed.map((f, idx) => {
                  const isExpanded = expandedPostId === f.id;
                  return (
                    <div
                      key={f.id}
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      style={{ animationDelay: `${Math.min(idx, 8) * 30}ms` }}
                      onClick={() => setExpandedPostId(isExpanded ? null : f.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedPostId(isExpanded ? null : f.id);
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
                          <PlatformIcon platform={f.plat.id || f.plat.n} size="sm" />
                          <span className="text-[13px] font-bold text-gray-900 truncate">
                            {f.author || `@user_${f.userId}`}
                          </span>
                          <span className="text-[12px] text-gray-500 font-medium shrink-0">{f.ago}</span>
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
                      <p className={`text-[14px] text-[#3c4043] mb-3 leading-relaxed font-medium ${isExpanded ? "" : "line-clamp-3"}`}>
                        {f.text}
                      </p>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider"
                            style={{
                              color: f.emObj.c,
                              backgroundColor: `${f.emObj.c}15`
                            }}
                          >
                            {f.emObj.label}
                          </span>
                          {(f.isReply || f.conversationId) && (
                            <span className="px-2 py-0.5 rounded-md border border-[#DCE3EF] bg-[#F4F6FA] text-[10px] font-semibold text-[#334155]">
                              {f.isReply
                                ? f.replyToHandle
                                  ? `Reply → ${f.replyToHandle}`
                                  : "Thread reply"
                                : "Thread"}
                            </span>
                          )}
                          {(f.likes > 0 || f.reposts > 0 || f.replies > 0) && (
                            <span className="text-[11px] text-gray-500 font-medium tnum">
                              {fmt(f.likes)} likes · {fmt(f.reposts)} reposts
                              {f.replies > 0 ? ` · ${fmt(f.replies)} replies` : ""}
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
      <PrintDossierAppendix topic={topic} range={range} region={region} selectedState={selectedState} />
      </article>
    </div>
  );
}

"use client";

import { memo, useState, useRef, useEffect, useMemo, useId, useCallback } from "react";
import { createPortal } from "react-dom";
import { EMO } from "@/lib/core-data";
import { Narrative } from "@/lib/types";

interface TrendEmotionsProps {
  topic?: any;
  narrative?: Narrative | null;
  compact?: boolean;
}

function smoothLinePath(points: { x: number; y: number }[], minY: number, maxY: number): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const clampY = (val: number) => Math.max(minY, Math.min(maxY, val));
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export const TrendEmotions = memo(function TrendEmotions({ topic, narrative, compact = false }: TrendEmotionsProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const mixTabId = `${uid}-emo-mix-tab`;
  const timelineTabId = `${uid}-emo-timeline-tab`;

  const [mounted, setMounted] = useState(false);
  const [hoverTip, setHoverTip] = useState<{ e: any; centerX: number; top: number; bottom: number; quote?: string } | null>(null);
  const [pinnedTip, setPinnedTip] = useState<{ e: any; centerX: number; top: number; bottom: number; quote?: string } | null>(null);
  const tip = hoverTip || pinnedTip;
  const [animKey, setAnimKey] = useState(0);
  const [emoTab, setEmoTab] = useState<"mix" | "timeline">("mix");
  const [hoverTimeIdx, setHoverTimeIdx] = useState<number | null>(null);
  const [pinnedTimeIdx, setPinnedTimeIdx] = useState<number | null>(null);
  const [activeSeries, setActiveSeries] = useState<string>("all");
  const [hoveredSeries, setHoveredSeries] = useState<string | null>(null);
  const [timelineSweep, setTimelineSweep] = useState<number>(1);
  const [isPlayingTimeline, setIsPlayingTimeline] = useState<boolean>(false);
  const [replayKey, setReplayKey] = useState<number>(0);
  const sweepRafRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const sentimentTimeline: {
    timestamp: string;
    label: string;
    polarity: number;
    postCount: number;
    emotions: Record<string, number>;
  }[] = useMemo(() => {
    if (narrative) return [];
    return Array.isArray(topic?.sentimentTimeline) ? topic.sentimentTimeline : [];
  }, [narrative, topic?.sentimentTimeline]);

  const showTimelineTab = !compact && !narrative && sentimentTimeline.length >= 1;

  const startTimelineSweep = useCallback(() => {
    if (sweepRafRef.current) cancelAnimationFrame(sweepRafRef.current);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setTimelineSweep(1);
      setIsPlayingTimeline(false);
      return;
    }
    setPinnedTimeIdx(null);
    setHoverTimeIdx(null);
    setTimelineSweep(0.02);
    setIsPlayingTimeline(true);
    setReplayKey((k) => k + 1);
    const start = performance.now();
    const duration = 1250;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setTimelineSweep(eased);
      if (t < 1) {
        sweepRafRef.current = requestAnimationFrame(step);
      } else {
        setIsPlayingTimeline(false);
      }
    };
    sweepRafRef.current = requestAnimationFrame(step);
  }, []);

  useEffect(() => {
    return () => {
      if (sweepRafRef.current) cancelAnimationFrame(sweepRafRef.current);
    };
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setHoverTimeIdx(null);
    setPinnedTimeIdx(null);
    setHoveredSeries(null);
    setHoverTip(null);
    setPinnedTip(null);
    setEmoTab("mix");
    setTimelineSweep(1);
    setIsPlayingTimeline(false);
  }, [topic?.id]);

  useEffect(() => {
    if (!pinnedTip && !hoverTip) return;
    const clearAll = () => {
      setPinnedTip(null);
      setHoverTip(null);
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        clearAll();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") clearAll();
    };
    const openScrollY = typeof window !== "undefined" ? window.scrollY : 0;
    const onScroll = () => {
      if (typeof window !== "undefined" && Math.abs(window.scrollY - openScrollY) > 36) {
        clearAll();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll);
    };
  }, [pinnedTip, hoverTip]);

  useEffect(() => {
    if (emoTab === "timeline" && sentimentTimeline.length >= 2) {
      startTimelineSweep();
    }
  }, [emoTab, sentimentTimeline.length, startTimelineSweep]);

  // Determine emotions from real narrative/topic JEV affect data without synthetic PRNG
  const emo: Record<string, number> = useMemo(() => {
    if (narrative?.emo) return narrative.emo;
    if (topic?.emo) return topic.emo;
    return { excitement: 0, supportive: 0, anxiety: 0, sarcasm: 0, against: 0, neutral: 100 };
  }, [narrative, topic]);

  useEffect(() => {
    setAnimKey((prev) => prev + 1);

    const obs = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setAnimKey((prev) => prev + 1);
      }
    }, { threshold: 0.1 });
    if (containerRef.current) obs.observe(containerRef.current);

    const parentSection = containerRef.current?.closest("section");
    let mutObs: MutationObserver | null = null;
    if (parentSection) {
      mutObs = new MutationObserver(() => {
        if (parentSection.classList.contains("active-slide")) {
          setAnimKey((prev) => prev + 1);
        }
      });
      mutObs.observe(parentSection, { attributes: true, attributeFilter: ["class"] });
    }

    return () => {
      obs.disconnect();
      if (mutObs) mutObs.disconnect();
    };
  }, [topic?.id, narrative?.id]);
  
  const polarity = () => {
    const exc = emo.excitement || 0;
    const sup = emo.supportive || 0;
    const neu = emo.neutral || 0;
    const agn = emo.against || 0;
    const anx = emo.anxiety || 0;
    const s = ((exc + sup + neu * 0.5) / 100) * 5 + ((agn + anx) / 100) * -1.1 + 1.4;
    return Math.max(1, Math.min(5, s)).toFixed(1);
  };
  
  const sc = Number(polarity());

  return (
    <div>
      {/* Subheader with description, view tabs & polarity pill */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3">
        <p className="text-[0.875rem] text-[#525E70] dark:text-zinc-400 leading-[1.55] text-pretty">
          How people feel across sampled posts about this topic.
        </p>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
          {showTimelineTab && (
            <div
              role="tablist"
              aria-label="Emotion view"
              className="inline-flex items-center bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]"
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") {
                  e.preventDefault();
                  setHoverTip(null);
                  setPinnedTip(null);
                  setEmoTab((prev) => (prev === "mix" ? "timeline" : "mix"));
                }
              }}
            >
              <button
                id={mixTabId}
                type="button"
                role="tab"
                aria-selected={emoTab === "mix"}
                tabIndex={emoTab === "mix" ? 0 : -1}
                onClick={() => {
                  setHoverTip(null);
                  setPinnedTip(null);
                  setEmoTab("mix");
                }}
                className={`relative px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-all ${
                  emoTab === "mix"
                    ? "bg-white dark:bg-[#1B1B22] text-[#0F172A] dark:text-zinc-100 shadow-2xs after:content-[''] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[#2F65D9] dark:after:border-[#5B8DF9]"
                    : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-200"
                }`}
              >
                Emotional Mix
              </button>
              <button
                id={timelineTabId}
                type="button"
                role="tab"
                aria-selected={emoTab === "timeline"}
                tabIndex={emoTab === "timeline" ? 0 : -1}
                onClick={() => {
                  setHoverTip(null);
                  setPinnedTip(null);
                  setEmoTab("timeline");
                }}
                className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-all tnum ${
                  emoTab === "timeline"
                    ? "bg-white dark:bg-[#1B1B22] text-[#0F172A] dark:text-zinc-100 shadow-2xs after:content-[''] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[#2F65D9] dark:after:border-[#5B8DF9]"
                    : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-200"
                }`}
              >
                <span>Over Time</span>
                <span className="text-[10px] font-bold text-[#2F65D9] dark:text-[#7AA4FF]">({sentimentTimeline.length})</span>
              </button>
            </div>
          )}

          <div
            title="Overall mood from 1 (mostly critical) to 5 (mostly positive)"
            className="flex items-center gap-2 bg-[#F4F6FA] dark:bg-[#141418] border border-[#DCE2EC] dark:border-[#25252C] rounded-full px-3 py-1 shrink-0 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]"
          >
            <span className="text-[0.75rem] font-bold text-[#0F172A] dark:text-zinc-100 tnum">
              {sc}<span className="text-[#5B6472] dark:text-zinc-400 font-semibold text-[0.6875rem] ml-1 uppercase tracking-[0.06em]">/5 Mood</span>
            </span>
          </div>
        </div>
      </div>

      {/* Tab Panel 1: Emotional Mix (6-Column Waffle Grid) */}
      <div
        role="tabpanel"
        aria-labelledby={showTimelineTab ? mixTabId : undefined}
        hidden={showTimelineTab && emoTab !== "mix"}
      >
      <p className="text-[0.75rem] text-[#64748B] dark:text-zinc-400 mb-3.5">
        Hover or tap a column for excerpt evidence and classifier confidence.
      </p>
      
      {/* 6-Column Waffle Grid */}
      <div ref={containerRef} className="grid grid-cols-3 sm:grid-cols-6 gap-2 sm:gap-2.5 md:gap-3 stagger relative">
        {EMO.map((e, idx) => {
          const pct = emo[e.k] || 0;
          const filled = pct <= 0 ? 0 : Math.min(20, Math.max(1, Math.round(pct / 5)));
          const isSelected = tip?.e?.k === e.k;
          
          return (
            <div
              key={e.k}
              tabIndex={0}
              role="button"
              aria-label={`${e.label} emotion: ${pct} percent`}
              className={`cursor-pointer group p-2.5 sm:p-3 rounded-xl border transition-all duration-200 select-none outline-none focus-visible:ring-2 focus-visible:ring-[#2F65D9] ${
                isSelected 
                  ? "bg-[#EDF2FC] dark:bg-[#1A2236] border-[#C8D8F5] dark:border-[#34508A] shadow-2xs ring-1 ring-[#C8D8F5] dark:ring-[#34508A]" 
                  : "bg-[#F4F6FA]/75 dark:bg-[#121216]/90 hover:bg-[#FFFFFF] dark:hover:bg-[#19191F] hover:border-[#CFD8E6] dark:hover:border-[#344664] hover:shadow-2xs border-[#E2E7F0] dark:border-[#232329]"
              }`}
              onClick={(ev) => {
                if (pinnedTip?.e?.k === e.k) {
                  setPinnedTip(null);
                  setHoverTip(null);
                } else {
                  const rect = ev.currentTarget.getBoundingClientRect();
                  const evData = topic?.emoEvidence?.[e.k];
                  setPinnedTip({
                    e,
                    centerX: rect.left + rect.width / 2,
                    top: rect.top,
                    bottom: rect.bottom,
                    quote: evData?.quote || "Sampled from how people are reacting to this topic.",
                  });
                }
              }}
              onMouseEnter={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect();
                const evData = topic?.emoEvidence?.[e.k];
                setHoverTip({
                  e,
                  centerX: rect.left + rect.width / 2,
                  top: rect.top,
                  bottom: rect.bottom,
                  quote: evData?.quote || "Sampled from how people are reacting to this topic.",
                });
              }}
              onMouseLeave={() => setHoverTip(null)}
            >
              {/* 5 x 4 Waffle dots */}
              <div className="grid grid-cols-5 gap-1 sm:gap-1.5 w-full mb-2">
                {Array.from({ length: 20 }).map((_, k) => {
                  const isFilled = k < filled;
                  const delay = 60 + (idx * 35) + (k * 14);
                  return (
                    <span
                      key={`${animKey}-${k}`}
                      className="w-full aspect-square rounded-[2px] sm:rounded-[3px] waffle-sq"
                      style={{
                        background: isFilled ? e.c : 'var(--waffle-empty)',
                        animation: isFilled ? `popIn 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) ${delay}ms both` : 'none',
                      }}
                    />
                  );
                })}
              </div>
              <p className="text-[1.125rem] font-bold leading-tight text-[#0F172A] dark:text-zinc-100 tnum group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] transition-colors duration-200">
                {pct}%
              </p>
              <p className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 mt-0.5 uppercase tracking-[0.06em] truncate">
                {e.label}
              </p>
            </div>
          );
        })}
      </div>
      
      {/* Floating Excerpt Tooltip mounted in document.body so viewport coordinates stay exact */}
      {mounted &&
        tip &&
        createPortal(
          (() => {
            const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
            const showBelow = tip.top < 175;
            const left = Math.max(152, Math.min(tip.centerX, vw - 152));
            const top = showBelow ? tip.bottom + 10 : tip.top - 10;
            return (
              <div
                role="tooltip"
                className="fixed z-[120] w-[272px] bg-[#0F172A] text-white shadow-2xl rounded-xl px-3.5 py-3 text-xs pointer-events-none border border-white/10"
                style={{
                  left,
                  top,
                  transform: showBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
                }}
              >
                <div className="font-bold mb-1.5 flex items-center justify-between gap-2" style={{ color: tip.e.c }}>
                  <span>{tip.e.label}</span>
                  <span className="text-white font-semibold tnum text-[0.6875rem]">{emo[tip.e.k]}%</span>
                </div>
                <p className="text-gray-200 leading-relaxed">
                  &ldquo;{tip.quote || "Sampled from how people are reacting to this topic."}&rdquo;
                </p>
              </div>
            );
          })(),
          document.body
        )}
      </div>

      {/* Tab Panel 2: Chronological Sentiment & Emotion Fluctuation Timeline */}
      {showTimelineTab && (
        <div
          role="tabpanel"
          aria-labelledby={timelineTabId}
          hidden={emoTab !== "timeline"}
        >
        {sentimentTimeline.length >= 2 ? (() => {
        const w = 720;
        const h = 156;
        const padL = 34;
        const padR = 14;
        const padT = 10;
        const padB = 22;
        const plotW = w - padL - padR;
        const plotH = h - padT - padB;
        const nPts = sentimentTimeline.length;
        const xFor = (i: number) => (nPts <= 1 ? padL + plotW / 2 : padL + (i / (nPts - 1)) * plotW);

        // Auto-scale Y domain to actual emotion range so curves breathe across full height
        const rawPeakPct = Math.max(
          20,
          ...sentimentTimeline.flatMap((pt) => EMO.map((item) => Number(pt.emotions[item.k] || 0)))
        );
        const yMaxPct = Math.min(100, Math.ceil(rawPeakPct / 20) * 20);
        const midTickPct = Math.round(yMaxPct / 2);

        const yForPct = (pct: number) =>
          padT + (1 - Math.max(0, Math.min(yMaxPct, pct)) / Math.max(1, yMaxPct)) * plotH;
        const yForPol = (pol: number) =>
          padT + (1 - (Math.max(1, Math.min(5, pol)) - 1) / 4) * plotH;

        const visibleEmos =
          activeSeries === "all"
            ? EMO.filter((item) => sentimentTimeline.some((pt) => (pt.emotions[item.k] || 0) > 0))
            : activeSeries === "polarity"
              ? []
              : EMO.filter((item) => item.k === activeSeries);
        const showPolarity = activeSeries === "polarity";
        const effectiveHovered = hoveredSeries && hoveredSeries !== "all" ? hoveredSeries : null;
        const sweepIdx = Math.min(nPts - 1, Math.max(0, Math.round(timelineSweep * (nPts - 1))));
        const inspectedIdx =
          hoverTimeIdx !== null
            ? Math.min(nPts - 1, Math.max(0, hoverTimeIdx))
            : pinnedTimeIdx !== null
              ? Math.min(nPts - 1, Math.max(0, pinnedTimeIdx))
              : isPlayingTimeline
                ? sweepIdx
                : nPts - 1;
        const activeSnap = sentimentTimeline[inspectedIdx];
        const firstSnap = sentimentTimeline[0];
        const showCrosshair = hoverTimeIdx !== null || pinnedTimeIdx !== null || isPlayingTimeline;

        const minPlotY = padT;
        const maxPlotY = padT + plotH;
        const polarityCoords = sentimentTimeline.map((pt, idx) => ({
          x: xFor(idx),
          y: yForPol(pt.polarity),
        }));
        const polarityLineD = smoothLinePath(polarityCoords, minPlotY, maxPlotY);
        const polarityAreaD =
          polarityCoords.length >= 2
            ? `${polarityLineD} L ${polarityCoords[polarityCoords.length - 1].x.toFixed(1)} ${maxPlotY.toFixed(1)} L ${polarityCoords[0].x.toFixed(1)} ${maxPlotY.toFixed(1)} Z`
            : "";
        const focusedEmoObj =
          activeSeries !== "all" && activeSeries !== "polarity"
            ? EMO.find((item) => item.k === activeSeries) || null
            : null;
        const areaGradColor = focusedEmoObj ? focusedEmoObj.c : "#2F65D9";
        const emoAreaGradId = `${uid}-emo-area-grad`;
        const sweepClipId = `${uid}-emo-sweep-clip`;

        const activeDelta =
          focusedEmoObj && firstSnap && activeSnap
            ? (activeSnap.emotions[focusedEmoObj.k] ?? 0) - (firstSnap.emotions[focusedEmoObj.k] ?? 0)
            : showPolarity && firstSnap && activeSnap
              ? Number((activeSnap.polarity - firstSnap.polarity).toFixed(1))
              : null;

        const topEmotionsAtSnap = activeSnap
          ? EMO.map((item) => ({ ...item, pct: activeSnap.emotions[item.k] ?? 0 }))
              .filter((e) => e.pct > 0)
              .sort((a, b) => b.pct - a.pct)
              .slice(0, 3)
          : [];

        const hoverCursorPct = (xFor(inspectedIdx) / w) * 100;

        return (
          <div className="rounded-xl border border-[#E2E7F0] dark:border-[#25252C] bg-white dark:bg-[#121216] px-3 sm:px-4 pt-3 pb-2.5">
            {/* Single Calm Legend + Replay & Scrubbed Readout Bar */}
            <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 pb-2.5 mb-2 border-b border-[#E6EAF2] dark:border-[#212127]">
              <div className="flex flex-wrap items-center gap-0.5 min-w-0" role="group" aria-label="Filter emotion series">
                <button
                  type="button"
                  onMouseEnter={() => setHoveredSeries(null)}
                  onClick={() => {
                    setActiveSeries("all");
                    setHoveredSeries(null);
                  }}
                  aria-pressed={activeSeries === "all"}
                  className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer border transition-all duration-150 active:scale-[0.97] ${
                    activeSeries === "all"
                      ? "bg-[#F4F6FA] dark:bg-[#1C1C24] border-[#CFD8E6] dark:border-[#31313B] text-gray-950 dark:text-zinc-100"
                      : "border-transparent text-gray-500 dark:text-zinc-400 hover:text-gray-800 dark:hover:text-zinc-200 hover:bg-[#F4F6FA] dark:hover:bg-[#18181D]"
                  }`}
                >
                  All
                </button>
                {EMO.map((item) => {
                  const active = activeSeries === item.k;
                  const isPreview = hoveredSeries === item.k && activeSeries === "all";
                  return (
                    <button
                      key={item.k}
                      type="button"
                      onMouseEnter={() => setHoveredSeries(item.k)}
                      onMouseLeave={() => setHoveredSeries((prev) => (prev === item.k ? null : prev))}
                      onFocus={() => setHoveredSeries(item.k)}
                      onBlur={() => setHoveredSeries((prev) => (prev === item.k ? null : prev))}
                      onClick={() => {
                        setHoveredSeries(null);
                        setActiveSeries((prev) => (prev === item.k ? "all" : item.k));
                      }}
                      aria-pressed={active}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer border transition-all duration-150 active:scale-[0.97] ${
                        active
                          ? "bg-[#F4F6FA] dark:bg-[#1C1C24] border-[#CFD8E6] dark:border-[#31313B] text-gray-950 dark:text-zinc-100"
                          : isPreview
                            ? "bg-[#F4F6FA]/85 dark:bg-[#18181D] border-[#DCE2EC] dark:border-[#2A2A32] text-gray-950 dark:text-zinc-100"
                            : activeSeries !== "all"
                              ? "border-transparent text-gray-400 dark:text-zinc-500 hover:text-gray-700 dark:hover:text-zinc-300"
                              : "border-transparent text-gray-600 dark:text-zinc-300 hover:bg-[#F4F6FA] dark:hover:bg-[#18181D]"
                      }`}
                    >
                      <span
                        className={`rounded-full shrink-0 transition-all duration-150 ${
                          active || isPreview ? "w-2.5 h-[2.5px]" : "w-2 h-0.5"
                        }`}
                        style={{ backgroundColor: item.c }}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setHoveredSeries(null);
                    setActiveSeries((prev) => (prev === "polarity" ? "all" : "polarity"));
                  }}
                  aria-pressed={activeSeries === "polarity"}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer border transition-all duration-150 active:scale-[0.97] ${
                    activeSeries === "polarity"
                      ? "bg-[#EDF2FC] dark:bg-[#192236] border-[#C8D8F5] dark:border-[#2E477B] text-[#2F65D9] dark:text-[#7AA4FF]"
                      : "border-transparent text-[#2F65D9] dark:text-[#7AA4FF] hover:bg-[#F4F6FA] dark:hover:bg-[#18181D]"
                  }`}
                >
                  <span className="w-2 h-0.5 rounded-full bg-[#2F65D9] dark:bg-[#5B8DF9] shrink-0" aria-hidden="true" />
                  <span>Polarity</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 text-[10.5px] text-[#5B6472] dark:text-zinc-400 tnum whitespace-nowrap shrink-0">
                {activeSnap && (
                  pinnedTimeIdx !== null ? (
                    <button
                      type="button"
                      onClick={() => setPinnedTimeIdx(null)}
                      title="Unpin snapshot"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#EDF2FC] dark:bg-[#192236] border border-[#C8D8F5] dark:border-[#2E477B] text-[#2F65D9] dark:text-[#7AA4FF] hover:bg-[#DCE7FB] dark:hover:bg-[#1F3459] cursor-pointer transition-colors"
                    >
                      <span className="font-semibold text-[#0F172A] dark:text-zinc-100">{activeSnap.label}</span>
                      {activeSnap.postCount > 0 ? `· ${activeSnap.postCount}p` : ""}
                      <span className="font-semibold">· {activeSnap.polarity.toFixed(1)}/5</span>
                      <span aria-hidden="true" className="font-bold ml-0.5">×</span>
                    </button>
                  ) : (
                    <span>
                      <span className="font-semibold text-[#0F172A] dark:text-zinc-100">{activeSnap.label}</span>
                      {activeSnap.postCount > 0 ? ` · ${activeSnap.postCount}p` : ""}
                      <span className="ml-1.5 font-semibold text-[#2F65D9] dark:text-[#7AA4FF]">
                        · {activeSnap.polarity.toFixed(1)}/5
                      </span>
                      {activeDelta !== null && activeDelta !== 0 && (
                        <span
                          className={`ml-1 font-semibold ${
                            activeDelta > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          ({activeDelta > 0 ? `+${activeDelta}` : activeDelta}
                          {focusedEmoObj ? "%" : ""})
                        </span>
                      )}
                    </span>
                  )
                )}
                <button
                  type="button"
                  onClick={startTimelineSweep}
                  title="Replay timeline reveal"
                  aria-label={isPlayingTimeline ? "Replaying timeline" : "Replay timeline animation"}
                  className="w-6 h-6 rounded-full bg-[#F4F6FA] dark:bg-[#1A1A20] hover:bg-[#EDF2FC] dark:hover:bg-[#22304A] border border-[#DCE2EC] dark:border-[#2A2A32] hover:border-[#C8D8F5] text-[#475569] dark:text-zinc-300 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                >
                  {isPlayingTimeline ? (
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1" />
                      <rect x="14" y="5" width="4" height="14" rx="1" />
                    </svg>
                  ) : (
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="6 4 20 12 6 20 6 4" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <div className="relative">
              <svg
                viewBox={`0 0 ${w} ${h}`}
                className="w-full h-[160px] overflow-visible select-none cursor-crosshair"
                role="img"
                aria-label="Interactive multi-line sentiment fluctuation chart; move cursor to inspect or click to pin a snapshot"
                onPointerMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
                  const ratio = (relX - padL) / Math.max(1, plotW);
                  const idx = Math.round(ratio * (nPts - 1));
                  setHoverTimeIdx(Math.max(0, Math.min(nPts - 1, idx)));
                }}
                onPointerLeave={() => setHoverTimeIdx(null)}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
                  const ratio = (relX - padL) / Math.max(1, plotW);
                  const idx = Math.max(0, Math.min(nPts - 1, Math.round(ratio * (nPts - 1))));
                  setPinnedTimeIdx((prev) => (prev === idx ? null : idx));
                }}
              >
                <defs>
                  <linearGradient id={emoAreaGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={areaGradColor} stopOpacity="0.16" />
                    <stop offset="100%" stopColor={areaGradColor} stopOpacity="0.0" />
                  </linearGradient>
                  <clipPath id={sweepClipId}>
                    <rect
                      x={0}
                      y={0}
                      width={Math.max(padL, padL + plotW * timelineSweep + padR)}
                      height={h}
                    />
                  </clipPath>
                </defs>

                {/* Minimal 3 horizontal gridlines */}
                {(showPolarity
                  ? [
                      { y: yForPol(1), label: "1.0" },
                      { y: yForPol(3), label: "3.0" },
                      { y: yForPol(5), label: "5.0" },
                    ]
                  : [
                      { y: yForPct(0), label: "0%" },
                      { y: yForPct(midTickPct), label: `${midTickPct}%` },
                      { y: yForPct(yMaxPct), label: `${yMaxPct}%` },
                    ]
                ).map((tick, idx) => (
                  <g key={tick.label}>
                    <line
                      x1={padL}
                      y1={tick.y}
                      x2={w - padR}
                      y2={tick.y}
                      stroke={idx === 0 ? "var(--chart-axis)" : "var(--chart-grid)"}
                      strokeWidth={idx === 0 ? 1.4 : 1.1}
                    />
                    <text
                      x={padL - 8}
                      y={tick.y + 3}
                      textAnchor="end"
                      fontSize="10"
                      fontWeight="500"
                      fill="var(--chart-axis-text)"
                      className="tnum"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                <g clipPath={`url(#${sweepClipId})`}>
                  {showPolarity ? (
                    <g key={`pol-${activeSeries}-${replayKey}`}>
                      {polarityAreaD && (
                        <path d={polarityAreaD} fill={`url(#${emoAreaGradId})`} className="emo-area-fade" />
                      )}
                      <path
                        d={polarityLineD}
                        pathLength={100}
                        fill="none"
                        stroke="var(--ap-brand)"
                        strokeWidth="2.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="emo-draw-curve"
                      />
                    </g>
                  ) : (
                    visibleEmos.map((item) => {
                      const coords = sentimentTimeline.map((pt, idx) => ({
                        x: xFor(idx),
                        y: yForPct(pt.emotions[item.k] || 0),
                      }));
                      const lineD = smoothLinePath(coords, minPlotY, maxPlotY);
                      const isIsolated = activeSeries === item.k;
                      const isPreviewed = effectiveHovered === item.k;
                      const dimmed = effectiveHovered !== null && effectiveHovered !== item.k;
                      const focusedAreaD =
                        (isIsolated || isPreviewed) && coords.length >= 2
                          ? `${lineD} L ${coords[coords.length - 1].x.toFixed(1)} ${maxPlotY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${maxPlotY.toFixed(1)} Z`
                          : "";
                      return (
                        <g key={`${item.k}-${activeSeries}-${replayKey}`}>
                          {focusedAreaD && (
                            <path
                              d={focusedAreaD}
                              fill={item.c}
                              fillOpacity={isIsolated ? 0.14 : 0.08}
                              className="emo-area-fade"
                            />
                          )}
                          <path
                            d={lineD}
                            pathLength={100}
                            fill="none"
                            stroke={item.c}
                            strokeWidth={isIsolated || isPreviewed ? 2.4 : 1.7}
                            strokeOpacity={dimmed ? 0.2 : isIsolated || isPreviewed ? 1 : 0.88}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="emo-draw-curve transition-[stroke-opacity,stroke-width] duration-150"
                          />
                        </g>
                      );
                    })
                  )}
                </g>

                {/* Active Interactive Crosshair & Pulsing / Highlighted Data Dots */}
                {showCrosshair && activeSnap && (
                  <g>
                    <line
                      x1={xFor(inspectedIdx)}
                      y1={padT}
                      x2={xFor(inspectedIdx)}
                      y2={padT + plotH}
                      stroke="#2F65D9"
                      strokeOpacity="0.32"
                      strokeWidth="1.2"
                      strokeDasharray="3 3"
                    />
                    {showPolarity ? (
                      <circle
                        cx={xFor(inspectedIdx)}
                        cy={yForPol(activeSnap.polarity)}
                        r="4.5"
                        fill="var(--ap-brand)"
                        stroke="var(--chart-dot-ring)"
                        strokeWidth="1.8"
                      />
                    ) : (
                      visibleEmos.map((item) => {
                        const dimmed = effectiveHovered !== null && effectiveHovered !== item.k;
                        if (dimmed) return null;
                        const cy = yForPct(activeSnap.emotions[item.k] || 0);
                        const emphasize = activeSeries === item.k || effectiveHovered === item.k;
                        return (
                          <circle
                            key={`pt-${item.k}`}
                            cx={xFor(inspectedIdx)}
                            cy={cy}
                            r={emphasize ? 4.4 : 3.2}
                            fill={item.c}
                            stroke="var(--chart-dot-ring)"
                            strokeWidth="1.6"
                            className="transition-all duration-100"
                          />
                        );
                      })
                    )}
                  </g>
                )}

                {[0, Math.floor((nPts - 1) / 2), nPts - 1]
                  .filter((idx, i, arr) => arr.indexOf(idx) === i)
                  .map((idx) => (
                    <text
                      key={idx}
                      x={xFor(idx)}
                      y={h - 4}
                      textAnchor={idx === 0 ? "start" : idx === nPts - 1 ? "end" : "middle"}
                      fontSize="10"
                      fontWeight="500"
                      fill="var(--chart-axis-text)"
                      className="tnum"
                    >
                      {sentimentTimeline[idx]?.label}
                    </text>
                  ))}
              </svg>

              {/* Lightweight Floating Inspection Popover Only While Hovering */}
              {hoverTimeIdx !== null && activeSnap && !isPlayingTimeline && (
                <div
                  className="pointer-events-none absolute top-1 z-20 rounded-xl bg-white/95 dark:bg-[#131317]/95 backdrop-blur-xs border border-[#DCE2EC] dark:border-[#282830] px-2.5 py-1.5 shadow-sm dark:shadow-xl text-[10.5px] tnum transition-all duration-75"
                  style={{
                    left: hoverCursorPct > 65 ? undefined : `calc(${Math.min(72, Math.max(8, hoverCursorPct))}% + 10px)`,
                    right: hoverCursorPct > 65 ? `calc(${Math.max(4, 100 - hoverCursorPct)}% + 10px)` : undefined,
                  }}
                >
                  <div className="flex items-center gap-2 font-bold text-[#0F172A] dark:text-zinc-100 mb-0.5">
                    <span>{activeSnap.label}</span>
                    <span className="text-[#2F65D9] dark:text-[#7AA4FF]">{activeSnap.polarity.toFixed(1)}/5</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[#475569] dark:text-zinc-300">
                    {topEmotionsAtSnap.map((e) => (
                      <span key={e.k} className="inline-flex items-center gap-1">
                        <span className="w-2 h-2 rounded-xs" style={{ backgroundColor: e.c }} />
                        <span>{e.label}</span>
                        <strong className="text-[#0F172A] dark:text-zinc-100">{e.pct}%</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })() : (
        <div className="rounded-xl border border-[#E2E7F0] dark:border-[#232329] bg-[#F4F6FA]/75 dark:bg-[#121216]/80 px-4 py-6 text-center text-[12px] text-[#5B6472] dark:text-zinc-400 tnum">
          1 sentiment snapshot recorded ({sentimentTimeline[0]?.label} · Polarity {sentimentTimeline[0]?.polarity.toFixed(1)}/5) — temporal emotion curves plot automatically once 2+ chronological snapshots are collected.
        </div>
      )}
        </div>
      )}
    </div>
  );
});

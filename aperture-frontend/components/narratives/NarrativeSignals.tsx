"use client";

import React, { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EMO } from "@/lib/core-data";
import type {
  BreakdownCounts,
  NarrativeEvidencePost,
  NarrativeGrowthPoint,
  StanceBreakdownCounts,
} from "@/lib/narratives-service";

interface SignalDim {
  k: string;
  label: string;
  c: string;
  pct: number;
  hint: string;
}

function normalizePercentages<T extends object>(raw: T, keys: Array<keyof T>): Record<string, number> {
  const entries = keys.map((k) => [String(k), Math.max(0, Number((raw as Record<string, number>)[String(k)] || 0))] as const);
  const sum = entries.reduce((acc, [, v]) => acc + v, 0);
  const out: Record<string, number> = {};
  if (sum <= 0) {
    for (const [k] of entries) out[k] = 0;
    return out;
  }
  let assigned = 0;
  entries.forEach(([k, v], idx) => {
    if (idx === entries.length - 1) {
      out[k] = Math.max(0, 100 - assigned);
    } else {
      const pct = Math.round((v / sum) * 100);
      out[k] = pct;
      assigned += pct;
    }
  });
  return out;
}

export const NarrativeSignals = memo(function NarrativeSignals({
  clusterId,
  sentimentBreakdown,
  stanceBreakdown,
  emotionMix = null,
  evidencePosts = [],
  growthTimeline = [],
}: {
  clusterId: string;
  sentimentBreakdown: BreakdownCounts;
  stanceBreakdown: StanceBreakdownCounts;
  emotionMix?: Record<string, number> | null;
  evidencePosts?: NarrativeEvidencePost[];
  growthTimeline?: NarrativeGrowthPoint[];
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const hasEmotions = Boolean(emotionMix && Object.values(emotionMix).some((v) => v > 0));
  const [activeTab, setActiveTab] = useState<"mood" | "stance" | "emotions">("mood");
  const [animKey, setAnimKey] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [hoverTip, setHoverTip] = useState<{ dim: SignalDim; centerX: number; top: number; bottom: number; quote: string } | null>(null);
  const [pinnedTip, setPinnedTip] = useState<{ dim: SignalDim; centerX: number; top: number; bottom: number; quote: string } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const tip = hoverTip || pinnedTip;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setHoverTip(null);
    setPinnedTip(null);
    setAnimKey((prev) => prev + 1);
  }, [clusterId, activeTab]);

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
    const el = containerRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setAnimKey((prev) => prev + 1);
      },
      { threshold: 0.15 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [clusterId]);

  const sentPct = useMemo(
    () => normalizePercentages(sentimentBreakdown, ["positive", "mixed", "neutral", "negative"]),
    [sentimentBreakdown]
  );

  const stancePct = useMemo(
    () => normalizePercentages(stanceBreakdown, ["support", "discussing", "neutral", "oppose"]),
    [stanceBreakdown]
  );

  const moodDims: SignalDim[] = useMemo(
    () => [
      { k: "positive", label: "Positive", c: "var(--emo-green, #34a853)", pct: sentPct.positive ?? 0, hint: "Supportive, celebratory, or optimistic framing across linked posts." },
      { k: "mixed", label: "Mixed", c: "var(--emo-yellow, #fbbc04)", pct: sentPct.mixed ?? 0, hint: "Balanced, contested, or multi-sided reactions within the same thread." },
      { k: "neutral", label: "Neutral", c: "var(--emo-grey, #9aa0a6)", pct: sentPct.neutral ?? 0, hint: "Factual reporting, announcements, or informational updates." },
      { k: "negative", label: "Critical", c: "var(--emo-red, #ea4335)", pct: sentPct.negative ?? 0, hint: "Frustration, criticism, warnings, or strong pushback." },
    ],
    [sentPct]
  );

  const stanceDims: SignalDim[] = useMemo(
    () => [
      { k: "support", label: "Supportive", c: "var(--emo-blue, #1a73e8)", pct: stancePct.support ?? 0, hint: "Active endorsement or defense of the narrative's core position." },
      { k: "discussing", label: "Debating", c: "var(--emo-purple, #a142f4)", pct: stancePct.discussing ?? 0, hint: "Open analysis, questions, or active commentary without taking sides." },
      { k: "neutral", label: "Neutral", c: "var(--emo-grey, #9aa0a6)", pct: stancePct.neutral ?? 0, hint: "Straight news relays or passive shares." },
      { k: "oppose", label: "Opposing", c: "var(--emo-red, #ea4335)", pct: stancePct.oppose ?? 0, hint: "Direct disagreement or counter-arguments against the claim." },
    ],
    [stancePct]
  );

  const emotionDims: SignalDim[] = useMemo(() => {
    const src = emotionMix || {};
    const hints: Record<string, string> = {
      excitement: "High-energy enthusiasm, celebration, and anticipation.",
      supportive: "Constructive solidarity, endorsement, or appreciation.",
      anxiety: "Worry, uncertainty, or cautious concern around developments.",
      sarcasm: "Ironic commentary, mockery, or skeptical humor.",
      against: "Sharp disapproval, frustration, or pushback.",
      neutral: "Balanced reporting or informational commentary.",
    };
    return EMO.map((e) => ({
      k: e.k,
      label: e.label,
      c: e.c,
      pct: Math.max(0, Number(src[e.k] || 0)),
      hint: hints[e.k] || "Emotional signal across linked discussions.",
    }));
  }, [emotionMix]);

  const activeDims =
    activeTab === "mood" ? moodDims : activeTab === "stance" ? stanceDims : emotionDims;

  const polarityScore = useMemo(() => {
    const pos = sentPct.positive ?? 0;
    const mix = sentPct.mixed ?? 0;
    const neu = sentPct.neutral ?? 0;
    const neg = sentPct.negative ?? 0;
    const raw = ((pos + mix * 0.6 + neu * 0.5) / 100) * 5 - (neg / 100) * 1.4 + 0.9;
    return Number(Math.max(1, Math.min(5, raw)).toFixed(1));
  }, [sentPct]);

  const sampleQuoteForDim = (dim: SignalDim): string => {
    const matched = evidencePosts.find((p) => {
      if (activeTab === "mood") {
        return String(p.sentimentLabel || "").toLowerCase() === dim.k;
      }
      if (activeTab === "stance") {
        return String(p.stance || "").toLowerCase() === dim.k;
      }
      const sent = String(p.sentimentLabel || "").toLowerCase();
      const stance = String(p.stance || "").toLowerCase();
      if (dim.k === "excitement" || dim.k === "supportive") {
        return sent === "positive" || stance === "support";
      }
      if (dim.k === "anxiety" || dim.k === "against" || dim.k === "sarcasm") {
        return sent === "negative" || stance === "oppose";
      }
      return sent === "neutral" || stance === "neutral";
    });
    if (matched?.text) {
      return matched.text.length > 130 ? `${matched.text.slice(0, 127)}…` : matched.text;
    }
    return dim.hint;
  };

  const windowCount = growthTimeline.length;

  return (
    <div>
      {/* Header Bar matching TrendEmotions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3">
        <p className="text-[0.875rem] text-[#525E70] dark:text-zinc-400 leading-[1.55] text-pretty">
          Sentiment and stance breakdown measured across linked posts{windowCount >= 2 ? ` over ${windowCount} windows` : ""}.
        </p>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
          <div
            role="tablist"
            aria-label="Signal dimension view"
            className="inline-flex items-center bg-[#F4F6FA] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)]"
          >
            <button
              id={`${uid}-mood-tab`}
              type="button"
              role="tab"
              aria-selected={activeTab === "mood"}
              onClick={() => setActiveTab("mood")}
              className={`relative px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-all ${
                activeTab === "mood"
                  ? "bg-white dark:bg-[#16161B] text-[#0F172A] dark:text-zinc-100 shadow-2xs after:content-[''] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[#2F65D9]"
                  : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-100"
              }`}
            >
              Mood Mix
            </button>
            <button
              id={`${uid}-stance-tab`}
              type="button"
              role="tab"
              aria-selected={activeTab === "stance"}
              onClick={() => setActiveTab("stance")}
              className={`relative px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-all ${
                activeTab === "stance"
                  ? "bg-white dark:bg-[#16161B] text-[#0F172A] dark:text-zinc-100 shadow-2xs after:content-[''] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[#2F65D9]"
                  : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-100"
              }`}
            >
              Public Stance
            </button>
            {hasEmotions && (
              <button
                id={`${uid}-emotions-tab`}
                type="button"
                role="tab"
                aria-selected={activeTab === "emotions"}
                onClick={() => setActiveTab("emotions")}
                className={`relative px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-all ${
                  activeTab === "emotions"
                    ? "bg-white dark:bg-[#16161B] text-[#0F172A] dark:text-zinc-100 shadow-2xs after:content-[''] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-[#2F65D9]"
                    : "text-[#5B6472] dark:text-zinc-400 hover:text-[#0F172A] dark:hover:text-zinc-100"
                }`}
              >
                Emotions
              </button>
            )}
          </div>

          <div
            title="Overall mood from 1 (mostly critical) to 5 (mostly positive)"
            className="flex items-center gap-2 bg-[#F4F6FA] dark:bg-[#141419] border border-[#DCE2EC] dark:border-[#27272E] rounded-full px-3 py-1 shrink-0 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)]"
          >
            <span className="text-[0.75rem] font-bold text-[#0F172A] dark:text-zinc-100 tnum">
              {polarityScore}
              <span className="text-[#5B6472] dark:text-zinc-400 font-semibold text-[0.6875rem] ml-1 uppercase tracking-[0.06em]">
                /5 Mood
              </span>
            </span>
          </div>
        </div>
      </div>

      <p className="text-[0.75rem] text-[#64748B] dark:text-zinc-400 mb-3.5">
        Hover or tap a column to inspect sample voices and share.
      </p>

      {/* 4-Column or 6-Column 5x4 Waffle Matrix Grid */}
      <div
        ref={containerRef}
        className={`grid gap-2.5 sm:gap-3 relative ${
          activeTab === "emotions" ? "grid-cols-3 sm:grid-cols-6" : "grid-cols-2 sm:grid-cols-4"
        }`}
      >
        {activeDims.map((dim, idx) => {
          const filled = dim.pct === 0 ? 0 : Math.max(1, Math.round(dim.pct / 5));
          const isSelected = tip?.dim?.k === dim.k;

          return (
            <div
              key={`${activeTab}-${dim.k}`}
              tabIndex={0}
              role="button"
              aria-label={`${dim.label}: ${dim.pct} percent`}
              className={`cursor-pointer group p-3 sm:p-3.5 rounded-xl border transition-all duration-200 select-none outline-none focus-visible:ring-2 focus-visible:ring-[#2F65D9] ${
                isSelected
                  ? "bg-[#EDF2FC] dark:bg-[#1B253B] border-[#C8D8F5] dark:border-[#3B5DA1] shadow-2xs ring-1 ring-[#C8D8F5] dark:ring-[#3B5DA1] -translate-y-0.5"
                  : "bg-[#F4F6FA]/80 dark:bg-[#121216] hover:bg-white dark:hover:bg-[#18181E] hover:border-[#CFD8E6] dark:hover:border-[#32435E] hover:shadow-2xs hover:-translate-y-0.5 border-[#E2E7F0] dark:border-[#232329]"
              }`}
              onClick={(ev) => {
                if (pinnedTip?.dim?.k === dim.k) {
                  setPinnedTip(null);
                  setHoverTip(null);
                } else {
                  const rect = ev.currentTarget.getBoundingClientRect();
                  setPinnedTip({
                    dim,
                    centerX: rect.left + rect.width / 2,
                    top: rect.top,
                    bottom: rect.bottom,
                    quote: sampleQuoteForDim(dim),
                  });
                }
              }}
              onMouseEnter={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect();
                setHoverTip({
                  dim,
                  centerX: rect.left + rect.width / 2,
                  top: rect.top,
                  bottom: rect.bottom,
                  quote: sampleQuoteForDim(dim),
                });
              }}
              onMouseLeave={() => setHoverTip(null)}
            >
              {/* 5 x 4 Waffle squares */}
              <div className="grid grid-cols-5 gap-1.5 w-full mb-2.5">
                {Array.from({ length: 20 }).map((_, k) => {
                  const isFilled = k < filled;
                  const delay = 50 + idx * 45 + k * 14;
                  return (
                    <span
                      key={`${animKey}-${k}`}
                      className="w-full aspect-square rounded-[3px] waffle-sq"
                      style={{
                        background: isFilled ? dim.c : "var(--waffle-empty)",
                        animation: isFilled
                          ? `popIn 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) ${delay}ms both`
                          : "none",
                      }}
                    />
                  );
                })}
              </div>

              <p className="text-[1.125rem] font-bold leading-tight text-[#0F172A] dark:text-zinc-100 tnum group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] transition-colors duration-200">
                {dim.pct}%
              </p>
              <p className="text-[0.6875rem] font-bold text-[#5B6472] dark:text-zinc-400 mt-0.5 uppercase tracking-[0.06em] truncate">
                {dim.label}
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
                className="fixed z-[120] w-[276px] bg-[#0F172A] text-white shadow-2xl rounded-xl px-3.5 py-3 text-xs pointer-events-none border border-white/10"
                style={{
                  left,
                  top,
                  transform: showBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
                }}
              >
                <div className="font-bold mb-1.5 flex items-center justify-between gap-2" style={{ color: tip.dim.c }}>
                  <span>{tip.dim.label}</span>
                  <span className="text-white font-semibold tnum text-[0.6875rem]">{tip.dim.pct}%</span>
                </div>
                <p className="text-gray-200 leading-relaxed">&ldquo;{tip.quote}&rdquo;</p>
              </div>
            );
          })(),
          document.body
        )}
    </div>
  );
});

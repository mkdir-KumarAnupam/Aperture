"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InteractiveDotGrid } from "@/components/InteractiveDotGrid";
import { ThemeToggle } from "@/components/ThemeToggle";
import { fetchLiveTrends, seedLiveTrendsCache } from "@/lib/api";
import { fmt, formatGrowthLabel, seamlessWavePath } from "@/lib/core-data";
import { isModifiedClick, markHomeIntroPlayed, navigateSmooth, shouldSkipHomeDrop } from "@/lib/route-transition";
import type { LiveTrendSummary } from "@/lib/trends-service";

const BOTTOM_WAVE_POINTS = [46, 30, 52, 24, 44, 22, 48, 30, 46];
const BOTTOM_WAVE_ALT_POINTS = [38, 50, 28, 46, 24, 44, 30, 48, 38];

interface FreshnessInfo {
  label: string;
  exactTime: string | null;
  status: "loading" | "live" | "aged" | "offline";
  ratio: number;
}

function getFreshnessInfo(
  topics: LiveTrendSummary[],
  isLoading: boolean,
  hadError: boolean
): FreshnessInfo {
  if (isLoading && topics.length === 0) {
    return { label: "Checking latest snapshot", exactTime: null, status: "loading", ratio: 0.35 };
  }
  if (!topics || topics.length === 0 || hadError) {
    return { label: "Search ready", exactTime: null, status: "offline", ratio: 0.2 };
  }

  let newestMs = 0;
  for (const t of topics) {
    if (!t.lastSeenAt) continue;
    const ms = new Date(t.lastSeenAt).getTime();
    if (Number.isFinite(ms) && ms > newestMs) newestMs = ms;
  }

  if (!newestMs) {
    return { label: "Snapshot active", exactTime: null, status: "aged", ratio: 0.5 };
  }

  const d = new Date(newestMs);
  const exactTime = d.toLocaleString("en-IN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  const diffMin = Math.max(0, Math.round((Date.now() - newestMs) / 60_000));
  if (diffMin < 1) {
    return { label: "Updated just now", exactTime, status: "live", ratio: 1 };
  }
  if (diffMin < 60) {
    const ratio = Math.max(0.22, Number((1 - diffMin / 65).toFixed(2)));
    return { label: `Updated ${diffMin}m ago`, exactTime, status: "live", ratio };
  }

  const formatted = d.toLocaleString("en-IN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return { label: `Snapshot ${formatted}`, exactTime, status: "aged", ratio: 0.25 };
}

export function HomeClient({
  initialTopics = [],
}: {
  initialTopics?: LiveTrendSummary[];
}) {
  const router = useRouter();

  const hasInitialTopics = initialTopics.length > 0;
  const [topics, setTopics] = useState<LiveTrendSummary[]>(() => initialTopics);
  const [loading, setLoading] = useState(!hasInitialTopics);
  const [hadError, setHadError] = useState(false);

  const ssrSeededRef = useRef(false);
  if (!ssrSeededRef.current && hasInitialTopics) {
    ssrSeededRef.current = true;
    seedLiveTrendsCache(initialTopics);
  }

  const [searchTerm, setSearchTerm] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [remoteMatches, setRemoteMatches] = useState<LiveTrendSummary[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [infoModal, setInfoModal] = useState<"methodology" | "about" | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [skipEntryDrop] = useState<boolean>(() => shouldSkipHomeDrop());

  useEffect(() => {
    markHomeIntroPlayed();
  }, []);

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const bottomWaveD = useMemo(() => seamlessWavePath(BOTTOM_WAVE_POINTS), []);
  const bottomWaveAltD = useMemo(() => seamlessWavePath(BOTTOM_WAVE_ALT_POINTS), []);

  const loadSnapshot = useCallback((isManual = false) => {
    if (isManual) setRefreshing(true);
    return fetchLiveTrends()
      .then(({ source, trends, hadError: errFlag }) => {
        if (source === "postgres" && trends.length > 0) {
          setTopics(trends);
          setHadError(false);
        } else {
          setTopics([]);
          setHadError(Boolean(errFlag || trends.length === 0));
        }
      })
      .catch(() => {
        setTopics([]);
        setHadError(true);
      })
      .finally(() => {
        setLoading(false);
        if (isManual) setRefreshing(false);
      });
  }, []);

  // Load reviewed/live trends in background if not SSR hydrated
  useEffect(() => {
    if (hasInitialTopics) return;
    loadSnapshot(false);
  }, [hasInitialTopics, loadSnapshot]);

  // Focus input smoothly once the sky-drop landing finishes (desktop only)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const isDesktop = window.matchMedia?.("(min-width: 768px) and (pointer: fine)")?.matches;
    if (!isDesktop) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, reduced ? 60 : 1360);
    return () => window.clearTimeout(timer);
  }, []);

  // Keyboard shortcut: "/" jumps to search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (infoModal && e.key === "Escape") {
        setInfoModal(null);
        return;
      }
      const tag = document.activeElement?.tagName;
      const inEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !inEditable) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [infoModal]);

  // Close suggestions on outside click
  useEffect(() => {
    const onOutsideClick = (ev: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(ev.target as Node)) {
        setDropdownOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, []);

  // Live backend suggestions while typing
  useEffect(() => {
    const q = searchTerm.trim();
    if (!q) {
      setRemoteMatches(null);
      setSearchingRemote(false);
      return;
    }
    let active = true;
    setSearchingRemote(true);
    const timer = window.setTimeout(() => {
      fetchLiveTrends(q)
        .then(({ source, trends }) => {
          if (active) setRemoteMatches(source === "postgres" ? trends : []);
        })
        .catch(() => {
          if (active) setRemoteMatches([]);
        })
        .finally(() => {
          if (active) setSearchingRemote(false);
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchTerm]);

  // Top chips: up to 4 most popular active trends today
  const risingChips = useMemo(() => {
    const substantial = topics.filter(
      (t) =>
        (t.sampleSize ?? t.vol ?? 0) >= 20 &&
        (t.snapshotCount ?? 1) >= 2 &&
        Array.isArray(t.posts) &&
        t.posts.length >= 1
    );
    const pool = substantial.length > 0 ? substantial : topics;
    const byPopularity = [...pool].sort((a, b) => {
      const volDiff = (b.vol ?? 0) - (a.vol ?? 0);
      if (volDiff !== 0) return volDiff;
      const reachDiff = (b.reach ?? 0) - (a.reach ?? 0);
      if (reachDiff !== 0) return reachDiff;
      const sampleDiff = (b.sampleSize ?? 0) - (a.sampleSize ?? 0);
      if (sampleDiff !== 0) return sampleDiff;
      return (b.growth ?? 0) - (a.growth ?? 0);
    });
    return byPopularity.slice(0, 4);
  }, [topics]);

  const suggestions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase().replace(/^#/, "");
    if (!q) return risingChips.length > 0 ? risingChips : topics.slice(0, 6);
    if (remoteMatches) return remoteMatches.slice(0, 6);
    return topics
      .filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.kw.some((k) => k.toLowerCase().includes(q)) ||
          t.cat.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [remoteMatches, searchTerm, topics, risingChips]);

  useEffect(() => {
    setActiveIdx(-1);
  }, [suggestions.length, searchTerm]);

  const relatedSuggestions = useMemo(() => {
    return (risingChips.length > 0 ? risingChips : topics).slice(0, 4);
  }, [risingChips, topics]);

  const goToTopic = (topicIdOrQuery: string) => {
    const clean = topicIdOrQuery.trim();
    if (!clean) return;
    setDropdownOpen(false);
    router.push(`/trends?topic=${encodeURIComponent(clean)}`);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dropdownOpen && activeIdx >= 0 && suggestions[activeIdx]) {
      goToTopic(suggestions[activeIdx].id);
      return;
    }
    const trimmed = searchTerm.trim();
    if (trimmed) {
      const lower = trimmed.toLowerCase();
      const stripped = lower.replace(/^#/, "");
      const exact = topics.find(
        (t) =>
          t.id === trimmed ||
          t.label.toLowerCase() === lower ||
          t.label.toLowerCase().replace(/^#/, "") === stripped
      );
      goToTopic(exact ? exact.id : trimmed);
    } else if (risingChips[0]) {
      goToTopic(risingChips[0].id);
    } else {
      router.push("/desk");
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdownOpen(true);
      if (suggestions.length > 0) {
        setActiveIdx((prev) => (prev + 1) % suggestions.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setDropdownOpen(true);
      if (suggestions.length > 0) {
        setActiveIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (dropdownOpen && activeIdx >= 0 && suggestions[activeIdx]) {
        goToTopic(suggestions[activeIdx].id);
        return;
      }
      handleSubmit(e);
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
      setActiveIdx(-1);
    }
  };

  const freshness = useMemo(
    () => getFreshnessInfo(topics, loading, hadError),
    [topics, loading, hadError]
  );

  const arcCircumference = 37.7; // 2 * PI * r (r = 6)
  const arcOffset = Number((arcCircumference * (1 - freshness.ratio)).toFixed(2));
  const arcColor =
    freshness.status === "live"
      ? "var(--ap-brand)"
      : freshness.status === "aged"
        ? "#F59E0B"
        : "#94A3B8";

  return (
    <div className="relative min-h-dvh flex flex-col justify-between bg-[#F8F9FB] dark:bg-[#09090B] text-[#111827] dark:text-zinc-100 overflow-x-clip">
      {/* Cursor-Reactive Dotted Backdrop (flat canvas, no gradients) */}
      <InteractiveDotGrid />

      {/* Minimal Header: Aperture + ThemeToggle + Research Desk → */}
      <header className="relative z-10 w-full max-w-[1200px] mx-auto px-6 sm:px-10 py-6 flex items-center justify-between">
        <Link
          href="/"
          className="font-bold text-[19px] tracking-tight text-[#111827] dark:text-zinc-100 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] transition-colors"
        >
          Aperture
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle variant="pill" />
          <Link
            href="/desk"
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              navigateSmooth(router, "/desk", "forward");
            }}
            className="group inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white dark:bg-[#15151A] border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/55 dark:hover:border-white/25 text-[13.5px] font-semibold text-[#374151] dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-white shadow-[inset_0_1px_0_#fff,0_2.5px_0_#E3E8F1,0_8px_16px_-10px_rgba(15,23,42,0.14)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507,0_8px_18px_-10px_rgba(0,0,0,0.65)] hover:-translate-y-px active:translate-y-px active:shadow-[0_1px_0_#E3E8F1] dark:active:shadow-[0_1px_0_#050507] transition-all duration-150"
          >
            <span>Research Desk</span>
            <span aria-hidden="true" className="inline-block transition-transform duration-150 group-hover:translate-x-0.5">→</span>
          </Link>
        </div>
      </header>

      {/* Center Stage: One Screen, One Job */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 pb-10">
        <div className="w-full max-w-[820px] flex flex-col items-center text-center">
          <div className={skipEntryDrop ? "flex flex-col items-center" : "sky-hero-descend flex flex-col items-center"}>
            <h1 className="text-[34px] sm:text-[56px] font-extrabold leading-[1.12] tracking-[-0.03em] text-[#111827] dark:text-zinc-50">
              Listen to what{" "}
              <span
                className="india-text-clip relative inline-block font-black tracking-[-0.02em] drop-shadow-[0_5px_14px_rgba(47,101,217,0.22)] dark:drop-shadow-[0_6px_18px_rgba(91,141,249,0.22)]"
                style={{
                  backgroundImage:
                    'linear-gradient(180deg, rgba(47, 101, 217, 0.58), rgba(29, 78, 216, 0.68)), url("/india-landmarks.jpg")',
                }}
              >
                India
              </span>{" "}
              is posting
            </h1>

            <p className="mt-4 text-[18px] leading-[1.5] text-[#5B6472] dark:text-zinc-400 max-w-[560px]">
              See what&apos;s trending, how people feel, and the posts behind it.
            </p>
          </div>

          {/* Search Capsule Falling Dramatically From Sky */}
          <div ref={searchContainerRef} className="relative w-full max-w-[640px] mt-10">
            {!skipEntryDrop && (
              <>
                {/* Falling Sky Streak Tail */}
                <div
                  aria-hidden="true"
                  className="sky-trail-streak pointer-events-none absolute -top-64 left-1/2 -translate-x-1/2 w-[2.5px] h-64 rounded-full bg-gradient-to-b from-transparent via-[#1a73e8]/45 to-[#1a73e8]/85"
                />

                {/* Expanding Landing Shockwave Ring */}
                <div
                  aria-hidden="true"
                  className="sky-shockwave pointer-events-none absolute -inset-2 rounded-full border border-[#1a73e8]/40 bg-[#1a73e8]/[0.03]"
                />

                {/* Soft Cushion Ground Shadow */}
                <div
                  aria-hidden="true"
                  className="sky-landing-shadow pointer-events-none absolute -bottom-4 left-8 right-8 h-6 rounded-full bg-[#1a73e8]/22 blur-md"
                />
              </>
            )}

            <form
              onSubmit={handleSubmit}
              className={`${skipEntryDrop ? "" : "sky-search-drop "}relative flex items-center w-full h-[60px] rounded-full bg-white dark:bg-[#131317] border border-[#DCE2EC] dark:border-[#27272E] focus-within:border-[#2F65D9] dark:focus-within:border-[#5B8DF9]/75 pl-5 pr-2 shadow-[inset_0_1.5px_0_#fff,0_4px_0_#E2E7F1,0_20px_38px_-16px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507,0_24px_48px_-16px_rgba(0,0,0,0.85)] focus-within:shadow-[inset_0_1.5px_0_#fff,0_4px_0_rgba(47,101,217,0.18),0_22px_42px_-16px_rgba(47,101,217,0.22)] dark:focus-within:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_0_#050507,0_24px_48px_-14px_rgba(91,141,249,0.2)] transition-colors duration-200`}
            >
              <label htmlFor="home-trend-search" className="sr-only">
                Search a topic or hashtag
              </label>
              <svg
                className="w-5 h-5 text-[#5B6472] dark:text-zinc-400 mr-3 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>

              <input
                ref={inputRef}
                id="home-trend-search"
                type="text"
                role="combobox"
                aria-expanded={dropdownOpen}
                aria-controls="home-suggestions-listbox"
                aria-activedescendant={activeIdx >= 0 ? `home-suggestion-${activeIdx}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                placeholder="Search a topic or hashtag"
                value={searchTerm}
                onClick={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setDropdownOpen(true);
                  setSearchTerm(e.target.value);
                }}
                onKeyDown={handleKeyDown}
                className="flex-1 min-w-0 bg-transparent outline-none! text-[16px] text-[#111827] dark:text-zinc-100 placeholder:text-[#5B6472]/75 dark:placeholder:text-zinc-400/75"
              />

              {searchTerm ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchTerm("");
                    inputRef.current?.focus();
                  }}
                  className="text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-white px-2.5 text-[18px] cursor-pointer"
                >
                  ×
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="hidden md:inline-flex items-center justify-center w-7 h-7 mr-2 text-[12px] font-mono text-[#5B6472] dark:text-zinc-400 bg-gradient-to-b from-[#F8FAFC] to-[#EEF2F7] dark:from-[#1C1C23] dark:to-[#131317] border border-[#DCE2EC] dark:border-[#2A2A32] shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] rounded-lg shrink-0"
                >
                  /
                </kbd>
              )}

              <button
                type="submit"
                className="relative overflow-hidden h-[44px] px-6 rounded-full bg-gradient-to-b from-[#3B73EC] to-[#2655C2] hover:from-[#346BE4] hover:to-[#1F4CB6] text-white text-[14.5px] font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_3px_0_#193E96,0_10px_20px_-8px_rgba(47,101,217,0.45)] hover:-translate-y-px active:translate-y-px active:shadow-[0_1px_0_#193E96] transition-all duration-150 cursor-pointer shrink-0"
              >
                <span
                  aria-hidden="true"
                  className="btn-sheen-sweep pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-white/30"
                />
                <span className="relative z-10">Explore</span>
              </button>
            </form>

            {/* Suggestions Dropdown (animates down on open and smoothly retracts on close) */}
            <div
              id="home-suggestions-listbox"
              role="listbox"
              data-open={dropdownOpen ? "true" : "false"}
              aria-hidden={!dropdownOpen}
              className="home-dropdown-pane absolute top-full left-4 right-4 z-30 mt-2.5 bg-white dark:bg-[#131317] border border-[#DCE2EC] dark:border-[#27272E] rounded-2xl overflow-hidden text-left shadow-[inset_0_1px_0_#fff,0_4px_0_#E3E8F1,0_24px_48px_-16px_rgba(15,23,42,0.18)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_4px_0_#050507,0_28px_56px_-16px_rgba(0,0,0,0.72)]"
            >
              <div className="px-4 py-2 bg-[#F8F9FB] dark:bg-[#0E0E12] border-b border-[#E4E7EC] dark:border-[#212127] flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6472] dark:text-zinc-400">
                <span>
                  {searchingRemote
                    ? "Searching..."
                    : searchTerm.trim()
                      ? "Matching topics"
                      : "Suggested topics"}
                </span>
                <span className="tnum">
                  {searchingRemote ? "..." : `${suggestions.length} shown`}
                </span>
              </div>

              <div className="max-h-64 overflow-y-auto overscroll-contain divide-y divide-[#F0F2F5] dark:divide-[#202027]">
                {suggestions.length > 0 ? (
                  suggestions.map((item, idx) => {
                    const active = idx === activeIdx;
                    return (
                      <button
                        key={item.id}
                        id={`home-suggestion-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        tabIndex={dropdownOpen ? 0 : -1}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => goToTopic(item.id)}
                        className={`w-full px-4 py-2.5 flex items-center justify-between text-left transition-colors cursor-pointer ${
                          active
                            ? "bg-[#F3F6FC] dark:bg-[#1C1C24]"
                            : "hover:bg-[#F8F9FB] dark:hover:bg-[#18181D]"
                        }`}
                      >
                        <div className="min-w-0 pr-3">
                          <p className={`text-[14px] font-semibold truncate ${active ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#111827] dark:text-zinc-100"}`}>
                            {item.name}
                          </p>
                          <p className="text-[12px] text-[#5B6472] dark:text-zinc-400 truncate">
                            {item.cat} · {fmt(item.sampleSize ?? item.vol)} posts
                          </p>
                        </div>
                        {item.growthAvailable !== false && typeof item.growth === "number" && (
                          <span
                            title={`Overall recent momentum: ${formatGrowthLabel(item.growth)} (open report to switch 1H–30D windows)`}
                            className={`text-[11.5px] font-semibold tnum shrink-0 px-2 py-0.5 rounded-md ${
                              item.growth >= 0
                                ? "bg-[#ECFDF5] dark:bg-emerald-950/70 text-[#15803D] dark:text-emerald-300"
                                : "bg-[#FEF2F2] dark:bg-rose-950/70 text-[#B91C1C] dark:text-rose-300"
                            }`}
                          >
                            {item.growth >= 0 ? `↑ ${formatGrowthLabel(item.growth)} pace` : `↓ ${formatGrowthLabel(item.growth)} pace`}
                          </span>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <div className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-[14px] text-[#111827] dark:text-zinc-100">
                        No matching trends for &ldquo;{searchTerm.trim()}&rdquo;
                      </p>
                      {searchTerm.trim() && (
                        <button
                          type="button"
                          tabIndex={dropdownOpen ? 0 : -1}
                          onClick={() => goToTopic(searchTerm)}
                          className="text-[13px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:underline shrink-0 cursor-pointer"
                        >
                          Search posts →
                        </button>
                      )}
                    </div>

                    {relatedSuggestions.length > 0 && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6472] dark:text-zinc-400 mb-2">
                          Try related topics
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {relatedSuggestions.map((rel) => (
                            <button
                              key={rel.id}
                              type="button"
                              tabIndex={dropdownOpen ? 0 : -1}
                              onClick={() => goToTopic(rel.id)}
                              className="px-3 py-1 rounded-full border border-[#E4E7EC] dark:border-[#282830] hover:border-[#2F65D9] dark:hover:border-[#5B8DF9] bg-[#F8F9FB] dark:bg-[#1A1A20] text-[13px] text-[#111827] dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] transition-colors cursor-pointer"
                            >
                              {rel.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Popular Today: Floating 3D keyword cards */}
          {(loading || risingChips.length > 0) && (
            <section aria-label="Popular today" className="mt-7 w-full max-w-[780px]">
              <p
                style={skipEntryDrop ? undefined : { animationDelay: "720ms" }}
                className={`${skipEntryDrop ? "" : "sky-follow-rise "}text-[13px] font-medium text-[#5B6472] dark:text-zinc-400 mb-4`}
              >
                Popular today
              </p>

              {loading ? (
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-3">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      aria-hidden="true"
                      className="h-[44px] sm:w-36 rounded-2xl border border-[#DCE2EC] dark:border-[#24242B] bg-white/80 dark:bg-[#131317]/80 skeleton-shimmer shadow-[inset_0_1px_0_#fff,0_2px_0_#E3E8F1] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_2px_0_#050507]"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-3">
                  {risingChips.map((chip, idx) => {
                    const floatClass =
                      idx % 3 === 0 ? "desk-float-a" : idx % 3 === 1 ? "desk-float-b" : "desk-float-c";
                    const hasGrowth =
                      chip.growthAvailable !== false && typeof chip.growth === "number" && chip.growth !== 0;

                    return (
                      <div
                        key={chip.id}
                        style={skipEntryDrop ? undefined : { animationDelay: `${780 + idx * 75}ms` }}
                        className={`${skipEntryDrop ? "" : "sky-chip-parachute "}min-w-0`}
                      >
                        <Link
                          href={`/trends?topic=${encodeURIComponent(chip.id)}`}
                          style={{ animationDelay: `${-(idx * 1.35)}s` }}
                          className={`${floatClass} w-full sm:w-auto inline-flex items-center justify-between sm:justify-center gap-2 px-4 py-2.5 rounded-2xl bg-white dark:bg-[#141419] border border-[#DCE2EC] dark:border-[#26262D] hover:border-[#2F65D9]/65 dark:hover:border-white/25 text-[14px] font-semibold text-[#111827] dark:text-zinc-100 hover:text-[#2F65D9] dark:hover:text-white shadow-[inset_0_1.5px_0_#fff,0_3.5px_0_#DFE5F0,0_14px_24px_-12px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507,0_14px_28px_-12px_rgba(0,0,0,0.75)] hover:shadow-[inset_0_1.5px_0_#fff,0_5px_0_#D2DCF0,0_18px_28px_-12px_rgba(47,101,217,0.22)] dark:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_2px_0_#040406,0_18px_32px_-12px_rgba(0,0,0,0.85)] min-w-0`}
                        >
                          <span className="truncate">{chip.label}</span>
                          {hasGrowth && (
                            <span
                              title={`Post activity change: ${chip.growth >= 0 ? `+${Math.round(chip.growth)}%` : `${Math.round(chip.growth)}%`} vs earlier today`}
                              className={`shrink-0 text-[11.5px] font-semibold tnum px-1.5 py-0.5 rounded-md ${
                                chip.growth >= 0
                                  ? "text-[#18794E] dark:text-emerald-300 bg-[#ECFDF5] dark:bg-emerald-950/75"
                                  : "text-[#C0362C] dark:text-rose-300 bg-[#FEF2F2] dark:bg-rose-950/75"
                              }`}
                            >
                              {chip.growth >= 0 ? `↑ ${formatGrowthLabel(chip.growth)}` : `↓ ${formatGrowthLabel(chip.growth)}`}
                            </span>
                          )}
                        </Link>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 3D Freshness Gauge Pill (circular arc meter instead of pulsing dot) */}
          <div style={{ animationDelay: "1080ms" }} className="sky-follow-rise mt-7 flex justify-center">
            <button
              type="button"
              onClick={() => loadSnapshot(true)}
              disabled={refreshing}
              title={
                freshness.exactTime
                  ? `Last captured at ${freshness.exactTime} — click to refresh`
                  : "Click to check latest snapshot"
              }
              className="group inline-flex items-center justify-center gap-2 px-3.5 py-1.5 rounded-full bg-white dark:bg-[#141419] border border-[#DCE2EC] dark:border-[#26262D] hover:border-[#2F65D9]/55 dark:hover:border-white/25 shadow-[inset_0_1px_0_#fff,0_2.5px_0_#E3E8F1,0_10px_22px_-12px_rgba(15,23,42,0.14)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507,0_10px_24px_-12px_rgba(0,0,0,0.75)] hover:-translate-y-px active:translate-y-px text-[12.5px] font-medium text-[#374151] dark:text-zinc-300 transition-all duration-150 cursor-pointer tnum"
            >
              <svg
                className={`w-4 h-4 shrink-0 ${refreshing ? "animate-spin" : ""}`}
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <g className="-rotate-90 origin-center">
                  <circle cx="8" cy="8" r="6" fill="none" stroke="var(--ap-border)" strokeWidth="2" />
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    fill="none"
                    stroke={arcColor}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={arcCircumference}
                    strokeDashoffset={arcOffset}
                    className="transition-all duration-500"
                  />
                </g>
                <line
                  x1="8"
                  y1="8"
                  x2="8"
                  y2="4.4"
                  stroke={arcColor}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  className="dial-hand-sweep"
                />
              </svg>
              <span>{refreshing ? "Refreshing..." : freshness.label}</span>
            </button>
          </div>
        </div>
      </main>

      {/* Kinetic Multi-Layer Slow Wave */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none fixed inset-x-0 bottom-0 h-[31vh] z-0 overflow-hidden"
      >

        <div className="wave-flow-secondary w-[200%] h-full opacity-80">
          <svg
            viewBox="0 0 2000 400"
            preserveAspectRatio="none"
            className="w-full h-full"
          >
            <path d={bottomWaveAltD} fill="none" stroke="var(--ap-brand)" strokeWidth="1.25" strokeOpacity="0.16" strokeDasharray="6 6" />
          </svg>
        </div>

        <div className="home-wave-slow absolute inset-0 w-[200%] h-full">
          <svg
            viewBox="0 0 2000 400"
            preserveAspectRatio="none"
            className="w-full h-full"
          >
            <path d={`${bottomWaveD} L2000,400 L0,400 Z`} fill="var(--ap-brand)" fillOpacity="0.055" />
            <path d={bottomWaveD} fill="none" stroke="var(--ap-brand)" strokeWidth="1.6" strokeOpacity="0.24" />
            <path
              d={bottomWaveD}
              fill="none"
              stroke="var(--ap-brand)"
              strokeWidth="2.2"
              strokeOpacity="0.48"
              strokeLinecap="round"
              className="wave-tracer"
            />
          </svg>
        </div>
      </div>

      {/* Minimal Footer */}
      <footer className="relative z-10 w-full max-w-[1200px] mx-auto px-6 sm:px-10 pt-5 pb-14 sm:pb-6 flex items-center justify-center gap-3 text-[13px] text-[#5B6472] dark:text-zinc-400">
        <button
          type="button"
          onClick={() => setInfoModal("methodology")}
          className="hover:text-[#111827] dark:hover:text-zinc-100 transition-colors cursor-pointer"
        >
          Methodology
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => setInfoModal("about")}
          className="hover:text-[#111827] dark:hover:text-zinc-100 transition-colors cursor-pointer"
        >
          About
        </button>
        <span aria-hidden="true">·</span>
        <Link
          href="/health"
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            navigateSmooth(router, "/health", "forward");
          }}
          className="hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] font-medium transition-colors"
        >
          Health Report
        </Link>
      </footer>

      {/* Clean Minimal Methodology / About Dialog */}
      {infoModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={infoModal === "methodology" ? "Methodology" : "About Aperture"}
          onClick={() => setInfoModal(null)}
          className="fixed inset-0 z-50 bg-[#111827]/25 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-5"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131317] border border-[#E4E7EC] dark:border-[#27272E] p-6 text-left shadow-lg dark:shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-[18px] font-bold text-[#111827] dark:text-zinc-100">
                {infoModal === "methodology" ? "Methodology & limits" : "About Aperture"}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setInfoModal(null)}
                className="text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-white text-lg leading-none px-1 cursor-pointer"
              >
                ×
              </button>
            </div>
            <p className="text-[14px] text-[#5B6472] dark:text-zinc-300 leading-relaxed">
              {infoModal === "methodology"
                ? "Aperture monitors public posts matching tracked India trends across X, Reddit, Telegram, and YouTube. Summaries, emotion breakdowns, and demographic signals are inferred from sampled posts and do not represent all of India."
                : "Aperture helps analysts go straight from a rising topic or keyword to the underlying public posts, sentiment velocity, and cross-platform narratives in one report."}
            </p>
            <div className="mt-5 flex justify-end">
              <Link
                href="/desk"
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  setInfoModal(null);
                  navigateSmooth(router, "/desk", "forward");
                }}
                className="text-[13px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:underline"
              >
                Open Research Desk →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

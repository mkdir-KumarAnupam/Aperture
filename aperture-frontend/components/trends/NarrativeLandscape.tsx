"use client";

import { useState, useMemo, useEffect, useId, useRef } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { Narrative, Platform, NarrativeSentiment } from "@/lib/types";
import { fmt } from "@/lib/core-data";
import { PlatformIcon } from "./PlatformIcon";
import { TrendEmotions } from "./TrendEmotions";
import { SlantedSignalBadge } from "@/components/ui/SlantedSignalBadge";

interface NarrativeLandscapeProps {
  narratives?: Narrative[];
  topicName?: string;
  topicId?: string;
  topic?: any;
  embedded?: boolean;
  onSelectNarrative?: (narrative: Narrative) => void;
}

type SortOption = "most-active" | "least-active" | "highest-growth" | "most-recent";

/**
 * Generates smooth SVG cubic Bezier curve commands for sparkline
 */
function generateSmoothCurve(data: number[], width = 100, height = 26, padding = 2) {
  if (!data || data.length < 2) return { line: "", area: "" };

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;

  const points = data.map((val, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = height - padding - ((val - min) / range) * (height - padding * 2);
    return { x, y };
  });

  let line = `M ${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;

  for (let i = 0; i < points.length - 1; i++) {
    const curr = points[i];
    const next = points[i + 1];
    const cp1x = curr.x + (next.x - curr.x) / 2;
    const cp1y = curr.y;
    const cp2x = curr.x + (next.x - curr.x) / 2;
    const cp2y = next.y;
    line += ` C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${next.x.toFixed(1)},${next.y.toFixed(1)}`;
  }

  const area = `${line} L ${width.toFixed(1)},${height} L 0,${height} Z`;
  return { line, area };
}

/**
 * Compact blue activity sparkline with subtle gradient fill
 */
function ActivitySparkline({
  series,
  width = 100,
  height = 26,
  responsive = false,
  className = "",
}: {
  series?: number[];
  width?: number;
  height?: number;
  responsive?: boolean;
  className?: string;
}) {
  const gradientId = useId();
  const hasRealVariance =
    Boolean(series) &&
    series!.length >= 2 &&
    Math.max(...series!) > Math.min(...series!) &&
    new Set(series!.map((v) => Math.round(v * 10))).size >= 2;

  if (!hasRealVariance) {
    return (
      <div
        className={`flex items-center justify-center text-[11px] text-gray-500 font-medium select-none ${className}`}
        style={{ width: responsive ? "100%" : width, height }}
        title="Single-window sample — insufficient distinct timestamps for a multi-point curve"
      >
        —
      </div>
    );
  }

  const { line, area } = generateSmoothCurve(series!, width, height, 3);

  return (
    <svg
      width={responsive ? "100%" : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={responsive ? "none" : undefined}
      className={`overflow-visible ${className}`}
      aria-label="Narrative activity sparkline over time"
      role="img"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2F65D9" stopOpacity="0.28" />
          <stop offset="65%" stopColor="#2F65D9" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#2F65D9" stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path
        d={line}
        fill="none"
        stroke="#2F65D9"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Restrained sentiment pill badge matching design requirements
 */
function SentimentBadge({ sentiment }: { sentiment?: NarrativeSentiment }) {
  if (!sentiment) {
    return (
      <span className="text-xs text-gray-300 font-medium select-none" title="Sentiment unavailable">
        —
      </span>
    );
  }

  switch (sentiment) {
    case "Positive":
      return <SlantedSignalBadge label="Positive" variant="positive" size="xs" />;
    case "Negative":
      return <SlantedSignalBadge label="Negative" variant="negative" size="xs" />;
    case "Uncertain":
      return <SlantedSignalBadge label="Mixed" variant="mixed" size="xs" />;
    case "Neutral":
    default:
      return <SlantedSignalBadge label="Neutral" variant="neutral" size="xs" />;
  }
}

export function NarrativeLandscape({
  narratives = [],
  topicName = "this trend",
  topicId,
  topic,
  embedded = false,
  onSelectNarrative,
}: NarrativeLandscapeProps) {
  // State for search, filter and sort
  const [searchQuery, setSearchQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [sentimentFilter, setSentimentFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortOption>("most-active");

  // Selected narrative for detail drawer
  const [selectedNarrative, setSelectedNarrative] = useState<Narrative | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Platform share calculation for active narrative modal
  const platformShares = useMemo(() => {
    if (!selectedNarrative?.platforms || selectedNarrative.platforms.length === 0) return [];
    const total = selectedNarrative.platforms.reduce((sum, p) => sum + p.count, 0) || 1;
    return selectedNarrative.platforms.map((p) => {
      const norm = p.platform.toLowerCase();
      const color = norm.includes("x") || norm.includes("twitter")
        ? "var(--chart-x-stroke)"
        : norm.includes("reddit") || norm === "rd"
        ? "#FF4500"
        : "#24A1DE";
      const pct = Math.round((p.count / total) * 100);
      return {
        ...p,
        color,
        pct,
      };
    });
  }, [selectedNarrative]);

  const topPlatform = useMemo(() => {
    if (!platformShares || platformShares.length === 0) return null;
    return [...platformShares].sort((a, b) => b.count - a.count)[0];
  }, [platformShares]);

  // Filter menu dropdown popover state
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement>(null);

  // Close filter dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (filterMenuRef.current && !filterMenuRef.current.contains(event.target as Node)) {
        setIsFilterMenuOpen(false);
      }
    }
    if (isFilterMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isFilterMenuOpen]);

  // Close drawer on escape key with capture phase to stop propagation to presentation mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (selectedNarrative || isFilterMenuOpen) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          setSelectedNarrative(null);
          setIsFilterMenuOpen(false);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [selectedNarrative, isFilterMenuOpen]);

  // Filter and sort the narratives
  const filteredAndSortedNarratives = useMemo(() => {
    if (!narratives || !Array.isArray(narratives)) return [];

    let result = [...narratives];

    // 1. Text search (matches title and description)
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      result = result.filter(
        (n) =>
          n.title?.toLowerCase().includes(q) ||
          n.description?.toLowerCase().includes(q)
      );
    }

    // 2. Platform filter
    if (platformFilter !== "all") {
      result = result.filter((n) => {
        if (!n.platforms || n.platforms.length === 0) return true;
        return n.platforms.some(
          (p) =>
            p.platform.toLowerCase() === platformFilter.toLowerCase() &&
            p.count > 0
        );
      });
    }

    // 3. Sentiment filter
    if (sentimentFilter !== "all") {
      result = result.filter(
        (n) => n.sentiment?.toLowerCase() === sentimentFilter.toLowerCase()
      );
    }

    // 4. Sorting
    result.sort((a, b) => {
      switch (sortBy) {
        case "least-active":
          return (a.assignedPostsCount ?? 0) - (b.assignedPostsCount ?? 0);
        case "highest-growth":
          return (b.growth ?? 0) - (a.growth ?? 0);
        case "most-recent": {
          const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
          const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
          return timeB - timeA;
        }
        case "most-active":
        default:
          return (b.assignedPostsCount ?? 0) - (a.assignedPostsCount ?? 0);
      }
    });

    return result;
  }, [narratives, searchQuery, platformFilter, sentimentFilter, sortBy]);

  const handleRowClick = (narrative: Narrative) => {
    setSelectedNarrative(narrative);
    if (onSelectNarrative) {
      onSelectNarrative(narrative);
    }
  };

  const handleResetFilters = () => {
    setSearchQuery("");
    setPlatformFilter("all");
    setSentimentFilter("all");
    setSortBy("most-active");
  };

  const hasActiveFilters = Boolean(
    searchQuery ||
    platformFilter !== "all" ||
    sentimentFilter !== "all" ||
    sortBy !== "most-active"
  );

  return (
    <div className="w-full">
      {/* Outer Container (flat when embedded directly inside the research sheet) */}
      <div
        className={
          embedded
            ? "w-full"
            : "bg-white dark:bg-[#121216] rounded-2xl border border-gray-200/80 dark:border-[#25252C] shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-4 sm:p-6 lg:p-7 transition-all duration-300 w-full overflow-hidden"
        }
      >
        {/* Header Bar: Title (Left, hidden when parent §2 provides section heading) | Search Input | Filter Button */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mb-4">
          {!embedded ? (
            <div className="flex items-center gap-2 shrink-0">
              <h2 className="text-lg sm:text-xl font-bold text-gray-900 dark:text-zinc-100 tracking-tight">
                Narrative Landscape
              </h2>
            </div>
          ) : (
            <p className="text-[0.875rem] text-[#525E70] dark:text-zinc-400 leading-[1.55] text-pretty max-w-md">
              Identified narrative storylines ranked by activity volume. Click any row for supporting posts.
            </p>
          )}

          {/* Controls Group: Search + Filter */}
          <div className="flex items-center gap-2 shrink-0">
          <div className="relative flex-1 sm:flex-none sm:w-52 md:w-56">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-500 dark:text-zinc-400">
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </div>
            <input
              id="narrative-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search narratives"
              className="w-full pl-8 sm:pl-9 pr-7 py-1.5 sm:py-2 bg-[#F4F6FA] dark:bg-[#0D0D10] hover:bg-[#FFFFFF] dark:hover:bg-[#131317] focus:bg-[#FFFFFF] dark:focus:bg-[#141419] border border-[#DCE2EC] dark:border-[#25252C] rounded-xl text-xs sm:text-sm text-gray-800 dark:text-zinc-100 placeholder-gray-500 dark:placeholder-zinc-400 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] focus:outline-none focus:border-[#2F65D9] dark:focus:border-[#5B8DF9] focus:ring-2 focus:ring-[#EDF2FC] dark:focus:ring-[#5B8DF9]/20 transition-all"
              aria-label="Search narratives"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-gray-400 dark:text-zinc-500 hover:text-gray-600 dark:hover:text-zinc-200 cursor-pointer"
                aria-label="Clear search"
              >
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>

          {/* Right: Filter Menu Button & Popover */}
          <div className="relative shrink-0 self-end sm:self-auto" ref={filterMenuRef}>
            <button
              id="narrative-filter-menu-btn"
              type="button"
              onClick={() => setIsFilterMenuOpen((prev) => !prev)}
              className={`relative p-2 sm:p-2.5 rounded-xl border transition-all duration-200 flex items-center justify-center cursor-pointer ${
                isFilterMenuOpen || hasActiveFilters
                  ? "bg-[#EDF2FC] dark:bg-[#192236] text-[#2F65D9] dark:text-[#7AA4FF] border-[#C8D8F5] dark:border-[#2E477B] shadow-xs ring-2 ring-[#EDF2FC] dark:ring-[#5B8DF9]/20"
                  : "bg-[#F4F6FA] dark:bg-[#141418] text-gray-600 dark:text-zinc-300 border-[#DCE2EC] dark:border-[#25252C] hover:bg-[#FFFFFF] dark:hover:bg-[#1A253B] hover:text-gray-900 dark:hover:text-white shadow-2xs"
              }`}
              aria-label="Filter narratives"
              aria-expanded={isFilterMenuOpen}
              title="Filter options"
            >
              <svg
                className="w-4 h-4 sm:w-4.5 sm:h-4.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
              {hasActiveFilters && (
                <span className="sr-only">Filters active</span>
              )}
            </button>

            {/* Filter Dropdown Popover */}
            {isFilterMenuOpen && (
              <div className="absolute right-0 top-full mt-2 w-72 bg-white dark:bg-[#131317] rounded-2xl shadow-xl dark:shadow-2xl border border-gray-200/90 dark:border-[#27272E] p-4 z-40 animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between pb-2.5 border-b border-gray-100 dark:border-[#212127] mb-3">
                  <span className="text-xs font-bold text-gray-900 dark:text-zinc-100 uppercase tracking-wider">
                    Filter Options
                  </span>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="text-[11px] font-bold text-blue-600 dark:text-[#7AA4FF] hover:text-blue-800 dark:hover:text-blue-300 underline cursor-pointer"
                    >
                      Reset all
                    </button>
                  )}
                </div>

                <div className="space-y-3.5">
                  {/* Platform Filter */}
                  <div>
                    <label className="block text-[11px] font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider mb-1.5">
                      Platform
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(["all", "X", "Reddit", "Telegram", "YouTube"] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setPlatformFilter(p)}
                          className={`text-xs py-1.5 px-2.5 rounded-lg border text-center transition-all cursor-pointer ${
                            platformFilter === p
                              ? "bg-blue-50 dark:bg-[#192236] text-blue-700 dark:text-[#7AA4FF] border-blue-200 dark:border-[#2E477B] font-bold shadow-2xs"
                              : "bg-gray-50/70 dark:bg-[#16161B] text-gray-600 dark:text-zinc-300 border-gray-200/70 dark:border-[#25252C] hover:bg-gray-100 dark:hover:bg-[#1D283E] hover:text-gray-900 dark:hover:text-white font-medium"
                          }`}
                        >
                          {p === "all" ? "All Platforms" : p}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Sentiment Filter */}
                  <div>
                    <label className="block text-[11px] font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider mb-1.5">
                      Sentiment
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(["all", "Positive", "Negative", "Uncertain"] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setSentimentFilter(s)}
                          className={`text-xs py-1.5 px-2.5 rounded-lg border text-center transition-all cursor-pointer ${
                            sentimentFilter === s
                              ? "bg-blue-50 dark:bg-[#192236] text-blue-700 dark:text-[#7AA4FF] border-blue-200 dark:border-[#2E477B] font-bold shadow-2xs"
                              : "bg-gray-50/70 dark:bg-[#16161B] text-gray-600 dark:text-zinc-300 border-gray-200/70 dark:border-[#25252C] hover:bg-gray-100 dark:hover:bg-[#1D283E] hover:text-gray-900 dark:hover:text-white font-medium"
                          }`}
                        >
                          {s === "all" ? "All Moods" : s === "Uncertain" ? "Mixed" : s}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Sort Filter */}
                  <div>
                    <label className="block text-[11px] font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider mb-1.5">
                      Sort By
                    </label>
                    <div className="relative">
                      <select
                        id="narrative-sort-filter"
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as SortOption)}
                        className="w-full appearance-none bg-gray-50/80 dark:bg-[#0D0D10] border border-gray-200 dark:border-[#27272E] rounded-lg px-2.5 py-1.5 pr-7 text-xs font-medium text-gray-700 dark:text-zinc-200 hover:border-gray-300 dark:hover:border-[#363641] focus:outline-none focus:border-blue-500 cursor-pointer"
                        aria-label="Sort narratives"
                      >
                        <option value="most-active">Most Active</option>
                        <option value="least-active">Least Active</option>
                        <option value="highest-growth">Highest Growth</option>
                        <option value="most-recent">Most Recent</option>
                      </select>
                      <div className="absolute inset-y-0 right-0 pr-2 flex items-center pointer-events-none text-gray-400 dark:text-zinc-500">
                        <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
          </div>
        </div>

        {/* Active Filters Pill Bar (when filters applied) */}
        {hasActiveFilters && (
          <div className="flex items-center gap-1.5 mb-3 flex-wrap text-xs">
            <span className="text-gray-400 dark:text-zinc-500 font-medium text-[11px]">Filtered:</span>
            {searchQuery && (
              <span className="inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-md font-medium text-[11px]">
                &ldquo;{searchQuery}&rdquo;
                <button type="button" onClick={() => setSearchQuery("")} className="hover:text-blue-900 dark:hover:text-white cursor-pointer">×</button>
              </span>
            )}
            {platformFilter !== "all" && (
              <span className="inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-md font-medium text-[11px]">
                {platformFilter}
                <button type="button" onClick={() => setPlatformFilter("all")} className="hover:text-blue-900 dark:hover:text-white cursor-pointer">×</button>
              </span>
            )}
            {sentimentFilter !== "all" && (
              <span className="inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-md font-medium text-[11px]">
                {sentimentFilter}
                <button type="button" onClick={() => setSentimentFilter("all")} className="hover:text-blue-900 dark:hover:text-white cursor-pointer">×</button>
              </span>
            )}
            {sortBy !== "most-active" && (
              <span className="inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-md font-medium text-[11px]">
                {sortBy.replace("-", " ")}
                <button type="button" onClick={() => setSortBy("most-active")} className="hover:text-blue-900 dark:hover:text-white cursor-pointer">×</button>
              </span>
            )}
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-gray-400 dark:text-zinc-400 hover:text-gray-600 dark:hover:text-zinc-200 underline ml-auto text-[11px] cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}

        {/* Unified Ranked List Container - NO HORIZONTAL SCROLLBAR */}
        <div className="rounded-xl overflow-hidden border border-gray-100 dark:border-[#222228] bg-white dark:bg-[#111115] w-full">
          {filteredAndSortedNarratives.length === 0 ? (
            /* Empty State */
            <div className="py-12 px-6 text-center">
              <div className="w-10 h-10 rounded-full bg-blue-50 dark:bg-[#192236] text-blue-600 dark:text-[#7AA4FF] flex items-center justify-center mx-auto mb-2.5">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-zinc-100 mb-1">
                {narratives.length === 0
                  ? "No narratives discovered for this trend yet"
                  : "No narratives match your criteria"}
              </h3>
              <p className="text-xs text-gray-500 dark:text-zinc-400 max-w-sm mx-auto mb-3">
                {narratives.length === 0
                  ? "Narrative clustering will appear once the sentiment pipeline discovers sub-narratives for this topic."
                  : "Try clearing search or adjusting the platform and sentiment filters."}
              </p>
              {narratives.length > 0 && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-blue-50 dark:bg-[#192236] hover:bg-blue-100 dark:hover:bg-[#1F3459] text-blue-600 dark:text-[#7AA4FF] rounded-lg text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-gray-100/90 dark:divide-[#202027] w-full">
              {filteredAndSortedNarratives.map((narrative, index) => {
                const rankNumber = index + 1;
                const postCount = narrative.assignedPostsCount;
                const formattedPosts =
                  postCount !== undefined
                    ? `${fmt(postCount)} ${Number(postCount) === 1 ? "post" : "posts"}`
                    : "—";

                return (
                  <div
                    key={narrative.id || `nar-${index}`}
                    id={`narrative-row-${narrative.id || index}`}
                    data-narrative-id={narrative.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleRowClick(narrative)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleRowClick(narrative);
                      }
                    }}
                    style={{ animationDelay: `${index * 55}ms` }}
                    className="ui-rise group narrative-row grid grid-cols-[24px_minmax(0,1.2fr)_auto_minmax(0,1.4fr)_auto_16px] sm:grid-cols-[28px_minmax(130px,200px)_70px_1fr_76px_16px] md:grid-cols-[28px_minmax(140px,210px)_72px_1fr_78px_16px] lg:grid-cols-[28px_minmax(150px,220px)_75px_1fr_80px_16px] items-center gap-2 sm:gap-3 md:gap-4 lg:gap-5 py-2.5 px-2.5 sm:px-3.5 hover:bg-[#F4F5F7]/85 dark:hover:bg-[#18181D] cursor-pointer transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset w-full"
                    aria-label={`Narrative rank ${rankNumber}: ${narrative.title}. ${formattedPosts}. Mood: ${narrative.sentiment === "Uncertain" ? "Mixed" : narrative.sentiment || "unspecified"}. Click to view details.`}
                  >
                    {/* 1. Rank Number */}
                    <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-md bg-[#EEF4FF] dark:bg-[#182033] text-[#2F65D9] dark:text-[#7AA4FF] font-bold text-xs flex items-center justify-center shrink-0 border border-blue-100/60 dark:border-[#2A3E6B] shadow-2xs">
                      {rankNumber}
                    </div>

                    {/* 2. Compact Narrative Title */}
                    <div className="min-w-0 pr-1">
                      <span
                        className="text-xs sm:text-[13px] font-semibold text-gray-900 dark:text-zinc-100 group-hover:text-blue-600 dark:group-hover:text-[#7AA4FF] transition-colors truncate block leading-snug"
                        title={narrative.title}
                      >
                        {narrative.title}
                      </span>
                    </div>

                    {/* 3. Assigned-Post Count (Shifted further left, strictly aligned) */}
                    <div className="text-left font-medium text-gray-500 dark:text-zinc-400 text-xs sm:text-[13px] tabular-nums whitespace-nowrap">
                      {formattedPosts}
                    </div>

                    {/* 4. Activity / Lifecycle Sparkline (Maximized chart width from reclaimed space) */}
                    <div className="w-full flex items-center justify-center px-1 sm:px-2 md:px-3 min-w-0">
                      <ActivitySparkline
                        series={narrative.activitySeries}
                        width={280}
                        height={24}
                        responsive={true}
                        className="w-full max-w-[380px] h-6"
                      />
                    </div>

                    {/* 5. Sentiment Badge (Strict columnar alignment) */}
                    <div className="flex items-center justify-center shrink-0">
                      <SentimentBadge sentiment={narrative.sentiment} />
                    </div>

                    {/* 6. Chevron Action */}
                    <div className="w-4 flex items-center justify-end text-gray-400 dark:text-zinc-500 group-hover:text-blue-600 dark:group-hover:text-[#7AA4FF] group-hover:translate-x-0.5 transition-all shrink-0">
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Narrative Detail / Assigned-Post Slide-over Modal */}
      {mounted && selectedNarrative && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="narrative-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 md:p-6 bg-gray-900/40 dark:bg-black/70 backdrop-blur-xs transition-opacity duration-300"
          onClick={() => setSelectedNarrative(null)}
        >
          <div
            className="relative w-full max-w-3xl lg:max-w-4xl bg-white dark:bg-[#121216] rounded-2xl sm:rounded-3xl shadow-2xl border border-gray-100 dark:border-[#26262D] overflow-hidden max-h-[92vh] sm:max-h-[88vh] flex flex-col animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header (Sticky) */}
            <div className="sticky top-0 z-20 bg-white/95 dark:bg-[#121216]/95 backdrop-blur-md px-5 sm:px-7 py-4 sm:py-5 border-b border-gray-100 dark:border-[#212127] flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-[#7AA4FF] bg-blue-50/80 dark:bg-[#192236] border border-blue-100/60 dark:border-[#2E477B] px-2.5 py-0.5 rounded-full">
                    Narrative Detail
                  </span>
                  <SentimentBadge sentiment={selectedNarrative.sentiment} />
                  {selectedNarrative.growth !== undefined && (
                    <span className="text-[11px] sm:text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/70 border border-blue-100/60 dark:border-blue-800/60 px-2.5 py-0.5 rounded-full">
                      +{selectedNarrative.growth}% growth
                    </span>
                  )}
                  {selectedNarrative.clusterId && (
                    <Link
                      href={`/narratives/${selectedNarrative.clusterId}`}
                      className="inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-[#1D4ED8] dark:text-[#7AA4FF] bg-[#EEF4FF] dark:bg-[#192236] hover:bg-[#DCE8FF] dark:hover:bg-[#1F3459] border border-[#C7DAFF] dark:border-[#2E477B] px-2.5 py-0.5 rounded-full transition-colors"
                    >
                      <span>Cluster: {selectedNarrative.clusterLabel || "View theme"}</span>
                      {selectedNarrative.clusterNarrativeCount && selectedNarrative.clusterNarrativeCount > 1 ? (
                        <span className="text-[10px] opacity-80">({selectedNarrative.clusterNarrativeCount})</span>
                      ) : null}
                    </Link>
                  )}
                </div>
                <h3
                  id="narrative-modal-title"
                  className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-zinc-100 leading-snug tracking-tight"
                >
                  {selectedNarrative.title}
                </h3>
                {selectedNarrative.description && (
                  <p className="text-xs sm:text-sm text-gray-600 dark:text-zinc-300 mt-1.5 leading-relaxed max-w-2xl">
                    {selectedNarrative.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedNarrative(null)}
                className="p-2 text-gray-400 dark:text-zinc-400 hover:text-gray-700 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#1D283E] active:bg-gray-200 rounded-full transition-all cursor-pointer shrink-0"
                aria-label="Close modal"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Modal Body / Assigned Posts & Metrics */}
            <div className="px-5 sm:px-7 py-5 sm:py-6 overflow-y-auto scroll space-y-6 sm:space-y-7">
              {/* Metrics Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
                {/* 1. Assigned Posts */}
                <div className="group bg-gray-50/70 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1A253A] border border-gray-100 dark:border-[#25252C] hover:border-gray-200/90 dark:hover:border-[#344664] rounded-xl sm:rounded-2xl p-3 sm:p-3.5 transition-all duration-200 shadow-2xs hover:shadow-xs flex flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] sm:text-[11px] font-bold text-gray-400 dark:text-zinc-400 uppercase tracking-wider truncate">
                      Assigned Posts
                    </p>
                    {selectedNarrative.growth !== undefined && (
                      <span className="text-[10px] font-bold text-blue-700 dark:text-blue-300 bg-blue-50/80 dark:bg-blue-950/70 border border-blue-100/60 dark:border-blue-800/60 px-1.5 py-0.5 rounded shadow-2xs shrink-0 whitespace-nowrap">
                        +{selectedNarrative.growth}%
                      </span>
                    )}
                  </div>
                  <div className="my-1.5 flex items-baseline gap-1.5 min-h-[36px]">
                    <span className="text-2xl sm:text-[26px] font-extrabold text-gray-900 dark:text-zinc-100 tracking-tight leading-none">
                      {selectedNarrative.assignedPostsCount
                        ? fmt(selectedNarrative.assignedPostsCount)
                        : "—"}
                    </span>
                    <span className="text-xs font-semibold text-gray-500 dark:text-zinc-400">
                      {Number(selectedNarrative.assignedPostsCount) === 1 ? "post" : "posts"}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-400 dark:text-zinc-400 font-medium truncate">
                    Estimated volume
                  </p>
                </div>

                {/* 2. Trend Context */}
                <div className="group bg-gray-50/70 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1A253A] border border-gray-100 dark:border-[#25252C] hover:border-gray-200/90 dark:hover:border-[#344664] rounded-xl sm:rounded-2xl p-3 sm:p-3.5 transition-all duration-200 shadow-2xs hover:shadow-xs flex flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] sm:text-[11px] font-bold text-gray-400 dark:text-zinc-400 uppercase tracking-wider truncate">
                      Trend Context
                    </p>
                    {topic?.cat && (
                      <span className="text-[10px] font-bold text-gray-700 dark:text-zinc-300 bg-white dark:bg-[#111115] border border-gray-200/80 dark:border-[#282830] px-1.5 py-0.5 rounded shadow-2xs shrink-0 whitespace-nowrap">
                        {topic.cat}
                      </span>
                    )}
                  </div>
                  <div className="my-1.5 min-h-[36px] flex flex-col justify-center">
                    <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-zinc-100 truncate leading-snug" title={topicName}>
                      {topicName}
                    </p>
                  </div>
                  <div className="text-[11px] font-medium text-[#5B6472] dark:text-zinc-400 truncate">
                    <span className="truncate">Active topic</span>
                  </div>
                </div>

                {/* 3. Activity */}
                <div className="group bg-gray-50/70 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1A253A] border border-gray-100 dark:border-[#25252C] hover:border-gray-200/90 dark:hover:border-[#344664] rounded-xl sm:rounded-2xl p-3 sm:p-3.5 transition-all duration-200 shadow-2xs hover:shadow-xs flex flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] sm:text-[11px] font-bold text-gray-400 dark:text-zinc-400 uppercase tracking-wider truncate">
                      Activity
                    </p>
                    <span className="text-[10px] font-bold text-gray-700 dark:text-zinc-300 bg-white dark:bg-[#111115] border border-gray-200/80 dark:border-[#282830] px-1.5 py-0.5 rounded shadow-2xs shrink-0 whitespace-nowrap">
                      30 days
                    </span>
                  </div>
                  <div className="my-1.5 min-h-[36px] w-full flex items-center">
                    <ActivitySparkline
                      series={selectedNarrative.activitySeries}
                      width={120}
                      height={26}
                      responsive={true}
                      className="w-full"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1 text-[11px] text-gray-400 dark:text-zinc-400 font-medium">
                    <span className="truncate">30-day velocity</span>
                    <span className="text-gray-500 dark:text-zinc-300 font-semibold shrink-0">Active curve</span>
                  </div>
                </div>

                {/* 4. Platform Share */}
                <div className="group bg-gray-50/70 dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1A253A] border border-gray-100 dark:border-[#25252C] hover:border-gray-200/90 dark:hover:border-[#344664] rounded-xl sm:rounded-2xl p-3 sm:p-3.5 transition-all duration-200 shadow-2xs hover:shadow-xs flex flex-col justify-between overflow-hidden">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] sm:text-[11px] font-bold text-gray-400 dark:text-zinc-400 uppercase tracking-wider whitespace-nowrap">
                      Platforms
                    </p>
                    {topPlatform ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-gray-700 dark:text-zinc-300 bg-white dark:bg-[#111115] border border-gray-200/80 dark:border-[#282830] px-1.5 py-0.5 rounded shadow-2xs shrink-0 whitespace-nowrap">
                        <PlatformIcon platform={topPlatform.platform} size="xs" shape="circle" />
                        <span>{topPlatform.pct}%</span>
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-gray-700 dark:text-zinc-300 bg-white dark:bg-[#111115] border border-gray-200/80 dark:border-[#282830] px-1.5 py-0.5 rounded shadow-2xs shrink-0 whitespace-nowrap">
                        {platformShares.length} channels
                      </span>
                    )}
                  </div>

                  <div className="my-1.5 min-h-[36px] w-full flex flex-col justify-center gap-1.5">
                    {/* Proportional Segmented Bar */}
                    <div className="w-full h-1.5 rounded-full overflow-hidden flex bg-gray-200/60 dark:bg-[#0D0D10] gap-0.5">
                      {platformShares.map((p) => (
                        <div
                          key={p.platform}
                          className="h-full rounded-full transition-all"
                          style={{ width: `${Math.max(8, p.pct)}%`, backgroundColor: p.color }}
                          title={`${p.platform}: ${fmt(p.count)} (${p.pct}%)`}
                        />
                      ))}
                    </div>

                    {/* 3 Micro-Tiles with Social Logos */}
                    <div className="grid grid-cols-3 gap-1.5 w-full text-center">
                      {platformShares.map((p) => (
                        <div
                          key={p.platform}
                          className="bg-white/95 dark:bg-[#111115] hover:bg-white dark:hover:bg-[#1A1A21] rounded-lg py-1 px-1 border border-gray-200/70 dark:border-[#25252C] shadow-2xs flex items-center justify-center gap-1.5 min-w-0 transition-all"
                          title={`${p.platform}: ${fmt(p.count)} (${p.pct}%)`}
                        >
                          <PlatformIcon platform={p.platform} size="xs" shape="circle" />
                          <span className="text-xs font-bold text-gray-900 dark:text-zinc-100 leading-none">
                            {fmt(p.count)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1 text-[11px] text-gray-400 dark:text-zinc-400 font-medium">
                    <span className="truncate">Cross-channel spread</span>
                    <span className="text-gray-500 dark:text-zinc-300 font-semibold shrink-0">
                      {selectedNarrative.assignedPostsCount
                        ? `${fmt(selectedNarrative.assignedPostsCount)} ${Number(selectedNarrative.assignedPostsCount) === 1 ? "post" : "posts"}`
                        : "— posts"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Emotion Mix Component */}
              <div className="pt-5 sm:pt-6 border-t border-gray-100 dark:border-[#212127]">
                <div className="flex items-center gap-2 mb-2.5">
                  <h4 className="text-xs sm:text-sm font-bold text-gray-900 dark:text-zinc-100 uppercase tracking-wider">
                    Emotion Mix
                  </h4>
                  <span className="text-[10px] font-semibold text-slate-600 dark:text-zinc-300 bg-slate-100 dark:bg-[#1A1A20] px-2 py-0.5 rounded-full border border-slate-200/80 dark:border-[#292931]">
                    Post Classifier
                  </span>
                </div>
                <TrendEmotions narrative={selectedNarrative} topic={topic} />
              </div>

              {/* Assigned Evidence Posts */}
              <div className="pt-5 sm:pt-6 border-t border-gray-100 dark:border-[#212127]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-3.5 pb-2 border-b border-gray-100 dark:border-[#212127]">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs sm:text-sm font-bold text-gray-900 dark:text-zinc-100 uppercase tracking-wider">
                      Representative Assigned Posts
                    </h4>
                    {selectedNarrative.posts && (
                      <span className="text-[10px] font-bold text-gray-600 dark:text-zinc-300 bg-gray-100 dark:bg-[#1B1B22] px-2 py-0.5 rounded-full">
                        {selectedNarrative.posts.length}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-gray-400 dark:text-zinc-400 font-medium">
                    Evidence-linked posts · Derived per narrative
                  </span>
                </div>

                {selectedNarrative.posts && selectedNarrative.posts.length > 0 ? (
                  <div className="space-y-3">
                    {selectedNarrative.posts.map((post) => (
                      <div
                        key={post.id}
                        className="p-3.5 sm:p-4 rounded-xl border border-gray-100/90 dark:border-[#24242B] bg-white dark:bg-[#16161B] hover:border-blue-200/80 dark:hover:border-[#3E5E96] hover:shadow-2xs transition-all duration-200"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <PlatformIcon
                              platform={post.platform}
                              size="sm"
                              shape="circle"
                            />
                            <span className="text-xs font-bold text-gray-900 dark:text-zinc-100">
                              {post.author}
                            </span>
                            <span className="text-[11px] text-gray-400 dark:text-zinc-400 font-medium">
                              · {post.timestamp}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-medium text-gray-500 dark:text-zinc-400 tnum">
                            {post.likes && (
                              <span className="bg-[#F4F6FA] dark:bg-[#111115] border border-[#DCE2EC] dark:border-[#27272E] text-gray-700 dark:text-zinc-300 px-2 py-0.5 rounded text-[11px] font-semibold">
                                {post.likes} {Number(post.likes) === 1 ? "like" : "likes"}
                              </span>
                            )}
                            {post.reposts && (
                              <span className="bg-[#EDF2FC] dark:bg-[#192236] border border-[#C8D8F5] dark:border-[#2E477B] text-[#2F65D9] dark:text-[#7AA4FF] px-2 py-0.5 rounded text-[11px] font-semibold">
                                {post.reposts} {Number(post.reposts) === 1 ? "repost" : "reposts"}
                              </span>
                            )}
                          </div>
                        </div>
                        <p className="text-xs sm:text-sm text-gray-700 dark:text-zinc-200 leading-relaxed font-medium">
                          &ldquo;{post.text}&rdquo;
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-6 text-center bg-gray-50/70 dark:bg-[#141419] rounded-xl border border-gray-100 dark:border-[#24242B]">
                    <p className="text-xs sm:text-sm text-gray-500 dark:text-zinc-400">
                      No individual post samples assigned to this narrative yet.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer (Sticky) */}
            <div className="sticky bottom-0 z-20 px-5 sm:px-7 py-3 sm:py-3.5 border-t border-gray-100 dark:border-[#212127] bg-white/95 dark:bg-[#121216]/95 backdrop-blur-md flex items-center justify-between">
              <span className="text-[11px] text-gray-400 dark:text-zinc-400 hidden sm:inline-block">
                Press <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-[#1B1B22] border border-gray-200 dark:border-[#2A2A32] rounded text-[10px] font-mono text-gray-600 dark:text-zinc-300">Esc</kbd> to close
              </span>
              <button
                type="button"
                onClick={() => setSelectedNarrative(null)}
                className="px-4 py-1.5 sm:py-2 bg-gray-900 dark:bg-[#2F65D9] hover:bg-gray-800 dark:hover:bg-[#3A72E8] text-white rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer ml-auto shadow-2xs hover:shadow-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
export default NarrativeLandscape;

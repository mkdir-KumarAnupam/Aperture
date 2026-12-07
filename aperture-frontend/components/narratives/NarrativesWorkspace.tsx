"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { NavBar } from "@/components/NavBar";
import { InteractiveDotGrid } from "@/components/InteractiveDotGrid";
import { narrativeClusterToReportTopic } from "@/lib/narrative-report";
import { NarrativesWaveBackdrop } from "./NarrativesWaveBackdrop";
import { NarrativesSidebar } from "./NarrativesSidebar";
import { NarrativeArticle } from "./NarrativeArticle";
import { NarrativeSkeleton } from "./NarrativeSkeleton";
import { fmt } from "@/lib/core-data";

const ReportPrinter = dynamic(
  () => import("@/components/trends/ReportPrinter").then((m) => m.ReportPrinter),
  { ssr: false }
);
import type {
  NarrativeClusterDetail,
  NarrativeClusterSummary,
  NarrativeExplorerSummary,
  NarrativeTimeRange,
} from "@/lib/narratives-service";
import { CoordinationInlineBadge } from "@/components/coordination/CoordinationPanel";
import { SlantedSignalBadge, sentimentToSlantedVariant } from "@/components/ui/SlantedSignalBadge";

type WorkspaceSort = "cross-trend" | "most-active" | "most-narratives" | "most-recent" | "most-coordinated";
type AuthenticityFilter = "all" | "coordinated" | "mixed" | "organic";

const NARRATIVE_RANGES: Array<{ value: NarrativeTimeRange; label: string }> = [
  { value: "6H", label: "6H" },
  { value: "1D", label: "1D" },
  { value: "7D", label: "7D" },
  { value: "30D", label: "30D" },
  { value: "all", label: "All" },
];

function FilterDropdown<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (val: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeLabel = options.find((o) => o.value === value)?.label || options[0]?.label;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center justify-between gap-2.5 pl-3.5 pr-3 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${
          open
            ? "bg-white dark:bg-[#1B1B22] border-[#2F65D9] dark:border-[#4F86F7] text-[#0F172A] dark:text-zinc-100 shadow-2xs"
            : "bg-white dark:bg-[#16161B] border-[#DCE2EC] dark:border-[#27272E] hover:border-[#BFD0EC] dark:hover:border-[#363641] text-gray-700 dark:text-zinc-200"
        }`}
      >
        <span>{activeLabel}</span>
        <svg
          className={`w-3.5 h-3.5 text-[#5B6472] dark:text-zinc-400 transition-transform duration-150 ${open ? "rotate-180 text-[#2F65D9] dark:text-[#7AA4FF]" : ""}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute right-0 mt-1.5 min-w-[168px] z-50 rounded-xl border border-[#DCE2EC] dark:border-[#282830] bg-white dark:bg-[#141419] p-1.5 shadow-[0_12px_28px_-10px_rgba(15,23,42,0.18)] dark:shadow-[0_14px_32px_-10px_rgba(0,0,0,0.7)]"
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  active
                    ? "bg-[#EDF2FC] dark:bg-[#1B253B] text-[#2F65D9] dark:text-[#7AA4FF]"
                    : "text-[#334155] dark:text-zinc-300 hover:bg-[#F4F6FA] dark:hover:bg-[#1B1B22]"
                }`}
              >
                <span>{opt.label}</span>
                {active && <span aria-hidden="true" className="text-[11px]">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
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

function CardSparkline({ series }: { series: number[] }) {
  const gradId = useId();
  const valid =
    Array.isArray(series) && series.length >= 2 && Math.max(...series) > Math.min(...series);
  const data = valid ? series : [18, 24, 21, 29, 26, 33];
  const width = 88;
  const height = 26;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => ({
    x: (i / (data.length - 1)) * width,
    y: height - 3 - ((v - min) / span) * (height - 6),
  }));
  let line = `M ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const cx = (pts[i].x + pts[i + 1].x) / 2;
    line += ` C ${cx.toFixed(1)},${pts[i].y.toFixed(1)} ${cx.toFixed(1)},${pts[i + 1].y.toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  const area = `${line} L ${width},${height} L 0,${height} Z`;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={valid ? "#2F65D9" : "#94A3B8"} stopOpacity="0.20" />
          <stop offset="100%" stopColor={valid ? "#2F65D9" : "#94A3B8"} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradId})`} />
      <path
        d={line}
        fill="none"
        stroke={valid ? "#2F65D9" : "#CBD5E1"}
        strokeWidth="1.8"
        strokeDasharray={valid ? undefined : "3 2"}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NarrativesWorkspace({
  initialClusterId = null,
  initialListData = null,
  initialDetail = null,
}: {
  initialClusterId?: string | null;
  initialListData?: {
    summary: NarrativeExplorerSummary;
    clusters: NarrativeClusterSummary[];
    totalMatched: number;
  } | null;
  initialDetail?: NarrativeClusterDetail | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const querySelectedId = searchParams.get("story");

  const resolvedInitialId = initialClusterId || querySelectedId || initialDetail?.id || null;

  const [viewMode, setViewMode] = useState<"story" | "browse">(
    initialClusterId || querySelectedId ? "story" : "browse"
  );
  const [browseLayout, setBrowseLayout] = useState<"cards" | "table">("cards");

  const [clusters, setClusters] = useState<NarrativeClusterSummary[]>(
    () => initialListData?.clusters || []
  );
  const [summary, setSummary] = useState<NarrativeExplorerSummary | null>(
    () => initialListData?.summary || null
  );
  const [totalMatched, setTotalMatched] = useState(
    () => initialListData?.totalMatched || 0
  );
  const [loadingList, setLoadingList] = useState(!initialListData);

  const [activeId, setActiveId] = useState<string | null>(resolvedInitialId);
  const [activeCluster, setActiveCluster] = useState<NarrativeClusterDetail | null>(
    () => initialDetail || null
  );
  const [loadingDetail, setLoadingDetail] = useState(!initialDetail);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [navSearch, setNavSearch] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [crossTrendOnly, setCrossTrendOnly] = useState(false);
  const [sentimentFilter, setSentimentFilter] = useState("all");
  const [authenticityFilter, setAuthenticityFilter] = useState<AuthenticityFilter>("all");
  const [sortBy, setSortBy] = useState<WorkspaceSort>("cross-trend");
  const [limit, setLimit] = useState(12);
  const [range, setRange] = useState<NarrativeTimeRange>("all");
  const [region, setRegion] = useState<string>("All India");
  const [selectedState, setSelectedState] = useState<string | null>(null);

  const [isPresentation, setIsPresentation] = useState(false);
  const [curSlide, setCurSlide] = useState(0);
  const [totalSlides, setTotalSlides] = useState(8);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const detailCacheRef = useRef<Map<string, NarrativeClusterDetail>>(
    (() => {
      const m = new Map<string, NarrativeClusterDetail>();
      if (initialDetail) m.set(`${initialDetail.id}::all`, initialDetail);
      return m;
    })()
  );
  const skipInitialListFetchRef = useRef(Boolean(initialListData));

  const [tableSortCol, setTableSortCol] = useState<"label" | "trends" | "angles" | "events">("trends");
  const [tableSortDir, setTableSortDir] = useState<"ascending" | "descending">("descending");
  const tableCaptionId = useId();

  useEffect(() => {
    if (initialClusterId) {
      setActiveId(initialClusterId);
      setViewMode("story");
    } else if (querySelectedId) {
      setActiveId(querySelectedId);
      setViewMode("story");
    } else {
      setViewMode("browse");
    }
  }, [initialClusterId, querySelectedId]);

  const fetchList = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingList(true);
      setErrorMsg(null);
      try {
        const qs = new URLSearchParams();
        if (searchQuery) qs.set("q", searchQuery);
        if (crossTrendOnly) qs.set("minTrends", "2");
        if (sentimentFilter !== "all") qs.set("sentiment", sentimentFilter);
        if (authenticityFilter !== "all") qs.set("authenticity", authenticityFilter);
        if (range !== "all") qs.set("range", range);
        qs.set("sort", sortBy);
        qs.set("limit", String(limit));

        const res = await fetch(`/api/narratives?${qs.toString()}`, {
          signal,
        });
        const data = await res.json();
        if (!res.ok || data.source === "error") {
          throw new Error(data.error || "Unable to load narratives");
        }
        const rows: NarrativeClusterSummary[] = Array.isArray(data.clusters) ? data.clusters : [];
        setSummary(data.summary || null);
        setClusters(rows);
        setTotalMatched(Number(data.totalMatched || 0));
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : "Unable to load narratives");
      } finally {
        if (!signal?.aborted) setLoadingList(false);
      }
    },
    [searchQuery, crossTrendOnly, sentimentFilter, authenticityFilter, range, sortBy, limit]
  );

  useEffect(() => {
    if (skipInitialListFetchRef.current) {
      skipInitialListFetchRef.current = false;
      return;
    }
    const controller = new AbortController();
    void fetchList(controller.signal);
    return () => controller.abort();
  }, [fetchList]);

  useEffect(() => {
    if (viewMode !== "story" || !activeId) {
      setLoadingDetail(false);
      return;
    }
    const cacheKey = `${activeId}::${range}`;
    const cached = detailCacheRef.current.get(cacheKey);
    if (cached) {
      setActiveCluster(cached);
      setLoadingDetail(false);
      return;
    }

    const controller = new AbortController();
    setLoadingDetail(true);
    const qs = range !== "all" ? `?range=${encodeURIComponent(range)}` : "";
    fetch(`/api/narratives/${encodeURIComponent(activeId)}${qs}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !data.cluster) {
          throw new Error(data.error || "Story not found");
        }
        if (detailCacheRef.current.size >= 25) {
          const oldest = detailCacheRef.current.keys().next().value;
          if (oldest) detailCacheRef.current.delete(oldest);
        }
        detailCacheRef.current.set(cacheKey, data.cluster);
        setActiveCluster(data.cluster);
      })
      .catch((err) => {
        if ((err as Error)?.name === "AbortError") return;
        setErrorMsg(err instanceof Error ? err.message : "Unable to load story details");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingDetail(false);
      });

    return () => controller.abort();
  }, [viewMode, activeId, range]);

  useEffect(() => {
    setSelectedState(null);
  }, [activeId]);

  const reportTopic = useMemo(
    () => (activeCluster ? narrativeClusterToReportTopic(activeCluster, range) : null),
    [activeCluster, range]
  );

  // Sync body.presentation-mode class & slide-panel classes
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isPresentation) {
      document.body.classList.add("presentation-mode");
    } else {
      document.body.classList.remove("presentation-mode");
    }
    return () => {
      document.body.classList.remove("presentation-mode");
    };
  }, [isPresentation]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const slides = Array.from(document.querySelectorAll("article > section.slide-panel"));
    const count = Math.max(1, slides.length);
    setTotalSlides(count);
    const clamped = Math.min(curSlide, count - 1);
    if (clamped !== curSlide) setCurSlide(clamped);

    slides.forEach((s, idx) => {
      if (!isPresentation) {
        s.classList.remove("active-slide", "past-slide");
        return;
      }
      if (idx === clamped) {
        s.classList.add("active-slide");
        s.classList.remove("past-slide");
      } else {
        s.classList.remove("active-slide");
        if (idx < clamped) s.classList.add("past-slide");
        else s.classList.remove("past-slide");
      }
    });
  }, [isPresentation, curSlide, activeCluster, viewMode]);

  useEffect(() => {
    const onFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => document.removeEventListener("fullscreenchange", onFullscreen);
  }, []);

  const exitPresentation = useCallback(() => {
    setIsPresentation(false);
    setCurSlide(0);
    if (typeof document !== "undefined" && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!isPresentation) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        exitPresentation();
      } else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        setCurSlide((prev) => Math.min(totalSlides - 1, prev + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setCurSlide((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isPresentation, totalSlides, exitPresentation]);

  const handleSelectStory = useCallback(
    (id: string) => {
      const cached = detailCacheRef.current.get(`${id}::${range}`);
      if (!cached) {
        setLoadingDetail(true);
      } else {
        setActiveCluster(cached);
        setLoadingDetail(false);
      }
      setActiveId(id);
      setViewMode("story");
      if (initialClusterId) {
        router.push(`/narratives/${encodeURIComponent(id)}`);
      } else if (typeof window !== "undefined") {
        window.history.replaceState(null, "", `/narratives?story=${encodeURIComponent(id)}`);
      } else {
        router.replace(`/narratives?story=${encodeURIComponent(id)}`);
      }
    },
    [initialClusterId, range, router]
  );

  const handleSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSearchQuery(navSearch.trim());
    setViewMode("browse");
  };

  const handleTagClick = (tag: string) => {
    setNavSearch(tag);
    setSearchQuery(tag);
    setViewMode("browse");
  };

  const tableSorted = useMemo(() => {
    const copy = [...clusters];
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    copy.sort((a, b) => {
      let diff = 0;
      if (tableSortCol === "label") diff = collator.compare(a.label, b.label);
      else if (tableSortCol === "trends") diff = a.trendCount - b.trendCount;
      else if (tableSortCol === "angles") diff = a.narrativeCount - b.narrativeCount;
      else diff = a.totalEvents - b.totalEvents;
      return tableSortDir === "ascending" ? diff : -diff;
    });
    return copy;
  }, [clusters, tableSortCol, tableSortDir]);

  const toggleTableSort = (col: typeof tableSortCol) => {
    if (tableSortCol === col) {
      setTableSortDir((prev) => (prev === "ascending" ? "descending" : "ascending"));
    } else {
      setTableSortCol(col);
      setTableSortDir(col === "label" ? "ascending" : "descending");
    }
  };

  return (
    <div className="research-desk-bg trends-table-surface overflow-x-clip">
      <InteractiveDotGrid />
      <NarrativesWaveBackdrop />

      <div id="presentProgress" aria-hidden={!isPresentation}>
        <div
          id="presentProgressBar"
          style={{ width: `${((curSlide + 1) / Math.max(1, totalSlides)) * 100}%` }}
        />
      </div>

      <button
        id="exitPresentBtn"
        type="button"
        onClick={exitPresentation}
        title="Exit Presentation Mode (Esc)"
        aria-label="Exit slideshow presentation"
        className="top-6 right-6 z-40 fixed flex items-center gap-2 bg-white/95 dark:bg-[#141419]/95 hover:bg-white dark:hover:bg-[#1B273C] shadow-md hover:shadow-lg px-4 py-2 border border-gray-200/80 dark:border-[#282830] rounded-full font-bold text-gray-700 dark:text-zinc-200 hover:text-red-600 dark:hover:text-rose-400 text-xs uppercase tracking-wider transition-all cursor-pointer backdrop-blur-xs"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
        <span>Exit</span>
        <kbd className="hidden sm:inline-block ml-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-gray-400 dark:text-zinc-400 bg-gray-100 dark:bg-[#1C1C23] rounded border border-gray-200 dark:border-[#2C2C34]">
          ESC
        </kbd>
      </button>

      <NavBar
        activeTab="Narratives"
        variant="research"
        surface="paper"
        rightSlot={
          <>
            <form
              onSubmit={handleSearchSubmit}
              className="hidden lg:flex items-center bg-[#F4F6FA] dark:bg-[#141419] focus-within:bg-white dark:focus-within:bg-[#1B1B22] border border-[#DCE2EC] dark:border-[#25252C] focus-within:border-[#2F65D9] dark:focus-within:border-[#4F86F7] rounded-xl px-3 py-1.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] transition-colors duration-200"
            >
              <label htmlFor="narratives-nav-search" className="sr-only">
                Search narratives
              </label>
              <input
                id="narratives-nav-search"
                type="text"
                value={navSearch}
                onChange={(e) => setNavSearch(e.target.value)}
                placeholder="Search narratives..."
                className="bg-transparent text-xs text-gray-800 dark:text-zinc-100 placeholder:text-gray-500 dark:placeholder:text-zinc-400 outline-none w-28 xl:w-36 focus:outline-none!"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:text-[#2453B8] dark:hover:text-[#A3C4FF] ml-1.5 cursor-pointer"
              >
                {loadingList ? (
                  <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                  </svg>
                ) : (
                  "Go"
                )}
              </button>
            </form>

            {viewMode === "story" && reportTopic && (
              <>
                <ReportPrinter
                  topic={reportTopic}
                  range={range}
                  region={region}
                  selectedState={selectedState}
                />
                <button
                  id="presentBtn"
                  type="button"
                  onClick={() => {
                    setCurSlide(0);
                    setIsPresentation(true);
                  }}
                  className="hidden sm:flex items-center gap-1.5 text-[12.5px] font-semibold text-gray-800 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] bg-[#F4F6FA] dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] px-3 py-1.5 rounded-xl transition-all duration-200 border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-[#4F86F7]/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1.5px_0_#D8E0EE] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] active:translate-y-px cursor-pointer whitespace-nowrap"
                >
                  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="3" width="20" height="14" rx="2" />
                    <path d="M8 21h8M12 17v4" />
                  </svg>
                  Present
                </button>
                <div className="hidden sm:block w-px h-4 bg-[#DCE2EC] dark:bg-[#25252C]" />
              </>
            )}

            {/* Time-Window Selector matching Trends page */}
            <div
              role="group"
              aria-label="Time window"
              className="hidden sm:flex items-center bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#24242B] rounded-xl p-0.5 text-xs font-medium text-gray-600 dark:text-zinc-400 shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1.5px_3px_rgba(0,0,0,0.45)]"
            >
              {NARRATIVE_RANGES.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={range === r.value}
                  onClick={() => setRange(r.value)}
                  className={`px-2.5 py-1 rounded-[9px] cursor-pointer transition-all duration-150 whitespace-nowrap ${
                    range === r.value
                      ? "bg-white dark:bg-[#1A1A20] shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] font-bold text-gray-900 dark:text-zinc-100"
                      : "hover:text-gray-900 dark:hover:text-zinc-200 hover:bg-white/60 dark:hover:bg-[#16161B]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </>
        }
      />

      <main id="mainLayout" className="relative z-10 max-w-[1180px] mx-auto w-full px-4 sm:px-6 py-8 sm:py-10">
        {/* Mobile Time-Window Bar */}
        <div className="sm:hidden flex items-center justify-between gap-2 pb-3">
          <div
            role="group"
            aria-label="Time window"
            className="flex items-center bg-[#EEF1F6] dark:bg-[#0D0D10] border border-[#DCE2EC] dark:border-[#24242B] rounded-xl p-0.5 text-[11px] font-medium text-gray-600 dark:text-zinc-400"
          >
            {NARRATIVE_RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                aria-pressed={range === r.value}
                onClick={() => setRange(r.value)}
                className={`px-2 py-1 rounded-[9px] cursor-pointer ${
                  range === r.value ? "bg-white dark:bg-[#1A1A20] font-bold text-gray-900 dark:text-zinc-100 shadow-2xs" : ""
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          {viewMode === "story" && reportTopic && (
            <button
              type="button"
              onClick={() => {
                setCurSlide(0);
                setIsPresentation(true);
              }}
              className="px-3 py-1.5 rounded-xl bg-[#2F65D9] text-white text-xs font-semibold cursor-pointer"
            >
              Present
            </button>
          )}
        </div>
        {/* Top Action & Summary Strip */}
        <div className={`${isPresentation ? "hidden" : "flex"} flex-wrap items-center justify-between gap-3 pb-1`}>
          {viewMode === "story" ? (
            <button
              type="button"
              onClick={() => {
                setActiveId(null);
                setLoadingDetail(false);
                setViewMode("browse");
                if (initialClusterId) {
                  router.push("/narratives");
                } else if (typeof window !== "undefined") {
                  window.history.replaceState(null, "", "/narratives");
                } else {
                  router.replace("/narratives", { scroll: false });
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#16161B] hover:bg-[#F4F6FA] dark:hover:bg-[#1E1E26] border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-[#4F86F7]/60 text-xs font-semibold text-gray-800 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] shadow-2xs transition-colors cursor-pointer"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
              All Narratives
            </button>
          ) : (
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[#0F172A] dark:text-zinc-100">
              Narratives
            </h1>
          )}

          {summary && (
            <p className="text-xs font-medium text-[#5B6472] dark:text-zinc-400 tnum">
              <strong className="font-semibold text-[#2F65D9] dark:text-[#7AA4FF]">{fmt(summary.crossTrendClusters)}</strong> cross-trend
              {" · "}
              <strong className="font-semibold text-[#0F172A] dark:text-zinc-100">{fmt(summary.totalClusters)}</strong> stories
            </p>
          )}
        </div>

        {errorMsg && (
          <div className="mt-4 rounded-2xl border border-[#FECDCA] dark:border-rose-500/35 bg-[#FEF3F2] dark:bg-rose-950/35 px-4 py-3 text-sm text-[#B42318] dark:text-rose-200">
            {errorMsg}
          </div>
        )}

        {viewMode === "story" ? (
          (loadingList && clusters.length === 0) || (loadingDetail && (!activeCluster || activeCluster.id !== activeId)) ? (
            <NarrativeSkeleton
              queryLabel={clusters.find((c) => c.id === activeId)?.label || null}
              clusters={clusters}
              onSelectCluster={handleSelectStory}
              onBrowseAll={() => {
                setActiveId(null);
                setLoadingDetail(false);
                setViewMode("browse");
                if (!initialClusterId) {
                  if (typeof window !== "undefined") {
                    window.history.replaceState(null, "", "/narratives");
                  } else {
                    router.replace("/narratives", { scroll: false });
                  }
                }
              }}
            />
          ) : (
            <div id="splitLayout" className="flex flex-col lg:flex-row gap-8 lg:gap-9 mt-6">
              <NarrativesSidebar
                activeCluster={activeCluster}
                clusters={clusters}
                activeId={activeId}
                range={range}
                selectedState={selectedState}
                onSelectCluster={handleSelectStory}
                onOpenBrowse={() => setViewMode("browse")}
              />

              {activeCluster ? (
                <NarrativeArticle
                  cluster={activeCluster}
                  range={range}
                  region={region}
                  setRegion={setRegion}
                  selectedState={selectedState}
                  setSelectedState={setSelectedState}
                  onSelectCluster={handleSelectStory}
                  onTagClick={handleTagClick}
                />
              ) : (
                <div className="flex-1 min-w-0 trends-paper-card-3d rounded-2xl p-10 text-center">
                  <h2 className="text-lg font-bold text-gray-900 dark:text-zinc-100">Select a narrative to inspect</h2>
                  <p className="text-sm text-gray-500 dark:text-zinc-400 mt-1">
                    Pick any story from the directory or switch to Browse All.
                  </p>
                </div>
              )}
            </div>
          )
        ) : (
          <div className="mt-6 space-y-5">
            {/* Clean Filter Bar */}
            <section
              style={{ overflow: "visible" }}
              className="trends-paper-card-3d z-20 rounded-2xl p-4 sm:p-5 space-y-3.5"
            >
              <form
                role="search"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSearchQuery(navSearch.trim());
                }}
                className="flex flex-col gap-3"
              >
                <label htmlFor="browse-narrative-search" className="sr-only">
                  Search narratives, topics, or linked trends
                </label>
                <div className="relative w-full">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    id="browse-narrative-search"
                    type="search"
                    value={navSearch}
                    onChange={(e) => {
                      setNavSearch(e.target.value);
                      setSearchQuery(e.target.value.trim());
                      setLimit(12);
                    }}
                    placeholder="Search narratives, topics, or trends…"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[#DCE2EC] dark:border-[#25252C] bg-[#FAFBFD] dark:bg-[#0E0E12] focus:bg-white dark:focus:bg-[#141419] focus:border-[#2F65D9] dark:focus:border-[#4F86F7] focus:outline-none text-sm text-gray-900 dark:text-zinc-100 placeholder:text-gray-400 dark:placeholder:text-zinc-500 transition-colors"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={crossTrendOnly}
                    onClick={() => setCrossTrendOnly((v) => !v)}
                    className={`px-3 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                      crossTrendOnly
                        ? "bg-[#EDF2FC] dark:bg-[#1B253B] text-[#2F65D9] dark:text-[#7AA4FF] border-[#BFD3F5] dark:border-[#3A5A9E]"
                        : "bg-white dark:bg-[#16161B] text-gray-700 dark:text-zinc-200 border-[#DCE2EC] dark:border-[#27272E] hover:bg-[#F6F8FC] dark:hover:bg-[#1C1C24]"
                    }`}
                  >
                    Across 2+ Trends
                  </button>

                  <FilterDropdown
                    label="Filter by mood"
                    value={sentimentFilter}
                    onChange={setSentimentFilter}
                    options={[
                      { value: "all", label: "All Moods" },
                      { value: "positive", label: "Positive" },
                      { value: "mixed", label: "Mixed" },
                      { value: "neutral", label: "Neutral" },
                      { value: "negative", label: "Critical" },
                    ]}
                  />

                  <FilterDropdown<AuthenticityFilter>
                    label="Filter by campaign authenticity"
                    value={authenticityFilter}
                    onChange={setAuthenticityFilter}
                    options={[
                      { value: "all", label: "All Authenticity" },
                      { value: "organic", label: "Organic Only" },
                      { value: "mixed", label: "Mixed & Pushed" },
                      { value: "coordinated", label: "Coordinated Push" },
                    ]}
                  />

                  <FilterDropdown<WorkspaceSort>
                    label="Sort narratives"
                    value={sortBy}
                    onChange={setSortBy}
                    options={[
                      { value: "cross-trend", label: "Widest Spread" },
                      { value: "most-active", label: "Most Posts" },
                      { value: "most-narratives", label: "Most Viewpoints" },
                      { value: "most-recent", label: "Most Recent" },
                      { value: "most-coordinated", label: "Most Pushed" },
                    ]}
                  />

                  <div className="inline-flex rounded-xl border border-[#DCE2EC] dark:border-[#24242B] bg-[#EEF1F6] dark:bg-[#0D0D10] p-0.5 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setBrowseLayout("cards")}
                      className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                        browseLayout === "cards" ? "bg-white dark:bg-[#1A1A20] text-gray-900 dark:text-zinc-100 shadow-2xs" : "text-gray-500 dark:text-zinc-400"
                      }`}
                    >
                      Cards
                    </button>
                    <button
                      type="button"
                      onClick={() => setBrowseLayout("table")}
                      className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                        browseLayout === "table" ? "bg-white dark:bg-[#1A1A20] text-gray-900 dark:text-zinc-100 shadow-2xs" : "text-gray-500 dark:text-zinc-400"
                      }`}
                    >
                      Table
                    </button>
                  </div>
                </div>
              </form>
            </section>

            {loadingList && clusters.length === 0 ? (
              <section aria-busy="true" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div key={idx} className="trends-paper-card-3d rounded-2xl p-5 space-y-4">
                    <div className="flex justify-between">
                      <div className="h-5 w-16 rounded-full skeleton-shimmer" />
                      <div className="h-4 w-14 rounded skeleton-shimmer" />
                    </div>
                    <div className="h-6 w-4/5 rounded-lg skeleton-shimmer" />
                    <div className="space-y-2">
                      <div className="h-3.5 w-full rounded skeleton-shimmer" />
                      <div className="h-3.5 w-2/3 rounded skeleton-shimmer" />
                    </div>
                    <div className="pt-3 border-t border-[#E6EAF2] dark:border-[#212127] flex justify-between items-center">
                      <div className="h-4 w-16 rounded skeleton-shimmer" />
                      <div className="h-7 w-20 rounded-lg skeleton-shimmer" />
                    </div>
                  </div>
                ))}
              </section>
            ) : browseLayout === "cards" ? (
              <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {clusters.map((c, idx) => (
                  <article
                    key={c.id}
                    style={{ animationDelay: `${Math.min(idx, 11) * 35}ms` }}
                    className="ui-rise trends-paper-card-3d rounded-2xl p-5 flex flex-col justify-between gap-4 hover:-translate-y-0.5 transition-all duration-150"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <SlantedSignalBadge
                          label={friendlyTone(c.dominantSentiment)}
                          variant={sentimentToSlantedVariant(c.dominantSentiment)}
                          size="xs"
                        />
                        <span className="font-bold text-[#2F65D9] dark:text-[#7AA4FF] tnum">
                          {c.trendCount} {c.trendCount === 1 ? "trend" : "trends"}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectStory(c.id)}
                        className="text-left group cursor-pointer block w-full"
                      >
                        <h2 className="text-base font-bold text-[#0F172A] dark:text-zinc-100 group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF] leading-snug line-clamp-2 transition-colors">
                          {c.label}
                        </h2>
                      </button>

                      <p className="text-xs text-[#475569] dark:text-zinc-300 leading-relaxed line-clamp-3">
                        {c.description}
                      </p>

                      {c.topTrends.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {c.topTrends.slice(0, 3).map((tr) => (
                            <Link
                              key={tr.trendId}
                              href={`/trends?topic=${encodeURIComponent(tr.trendKey || tr.trendLabel)}`}
                              className="ui-chip-interactive px-2 py-0.5 rounded-lg bg-[#F4F6FA] dark:bg-[#141419] hover:bg-[#EDF2FC] dark:hover:bg-[#1B2B4A] border border-[#DCE2EC] dark:border-[#25252C] text-[11px] font-medium text-[#334155] dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] max-w-[160px] truncate"
                            >
                              {tr.trendLabel}
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-[#E6EAF2] dark:border-[#212127] flex items-center justify-between gap-2">
                      <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="text-xs font-bold text-[#0F172A] dark:text-zinc-100 tnum">
                          {fmt(c.totalEvents)}{" "}
                          <span className="text-[11px] font-medium text-[#64748B] dark:text-zinc-400">posts</span>
                        </span>
                        {c.coordination && c.coordination.label !== "Organic" && (
                          <>
                            <span className="text-[#CBD5E1] dark:text-zinc-600 text-xs" aria-hidden="true">·</span>
                            <CoordinationInlineBadge coordination={c.coordination} compact />
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5">
                        <CardSparkline series={c.activitySeries} />
                        <button
                          type="button"
                          onClick={() => handleSelectStory(c.id)}
                          className="px-3 py-1 rounded-lg bg-[#EDF2FC] dark:bg-[#1B253B] hover:bg-[#2F65D9] dark:hover:bg-[#3A75F5] text-[11px] font-bold text-[#2F65D9] dark:text-[#7AA4FF] hover:text-white transition-colors cursor-pointer"
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </section>
            ) : (
              <section className="trends-paper-card-3d rounded-2xl overflow-hidden">
                <div
                  tabIndex={0}
                  role="region"
                  aria-labelledby={tableCaptionId}
                  className="overflow-auto max-h-[70vh] focus:outline-none focus:ring-2 focus:ring-[#2F65D9]"
                >
                  <table className="w-full text-left border-collapse text-sm">
                    <caption id={tableCaptionId} className="sr-only">
                      Narratives directory table
                    </caption>
                    <thead className="sticky top-0 z-10 bg-[#F4F6FA] dark:bg-[#0E0E12] border-b border-[#DCE2EC] dark:border-[#212127] text-[11px] uppercase tracking-wider text-[#5B6472] dark:text-zinc-400">
                      <tr>
                        <th
                          scope="col"
                          aria-sort={tableSortCol === "label" ? tableSortDir : undefined}
                          className="sticky left-0 z-20 bg-[#F4F6FA] dark:bg-[#0E0E12] border-r border-[#E4E9F2] dark:border-[#212127]"
                        >
                          <button
                            type="button"
                            aria-description="Sortable"
                            onClick={() => toggleTableSort("label")}
                            className="w-full text-left px-4 py-3 font-semibold flex items-center justify-between gap-2 hover:text-[#2F65D9] cursor-pointer"
                          >
                            <span>Story</span>
                            {tableSortCol === "label" && <span aria-hidden="true">{tableSortDir === "ascending" ? "↑" : "↓"}</span>}
                          </button>
                        </th>
                        <th scope="col" aria-sort={tableSortCol === "trends" ? tableSortDir : undefined}>
                          <button
                            type="button"
                            aria-description="Sortable"
                            onClick={() => toggleTableSort("trends")}
                            className="w-full text-right px-3 py-3 font-semibold flex items-center justify-end gap-1 hover:text-[#2F65D9] cursor-pointer"
                          >
                            <span>Trends</span>
                            {tableSortCol === "trends" && <span aria-hidden="true">{tableSortDir === "ascending" ? "↑" : "↓"}</span>}
                          </button>
                        </th>
                        <th scope="col" aria-sort={tableSortCol === "angles" ? tableSortDir : undefined}>
                          <button
                            type="button"
                            aria-description="Sortable"
                            onClick={() => toggleTableSort("angles")}
                            className="w-full text-right px-3 py-3 font-semibold flex items-center justify-end gap-1 hover:text-[#2F65D9] cursor-pointer"
                          >
                            <span>Angles</span>
                            {tableSortCol === "angles" && <span aria-hidden="true">{tableSortDir === "ascending" ? "↑" : "↓"}</span>}
                          </button>
                        </th>
                        <th scope="col" aria-sort={tableSortCol === "events" ? tableSortDir : undefined}>
                          <button
                            type="button"
                            aria-description="Sortable"
                            onClick={() => toggleTableSort("events")}
                            className="w-full text-right px-3 py-3 font-semibold flex items-center justify-end gap-1 hover:text-[#2F65D9] cursor-pointer"
                          >
                            <span>Posts</span>
                            {tableSortCol === "events" && <span aria-hidden="true">{tableSortDir === "ascending" ? "↑" : "↓"}</span>}
                          </button>
                        </th>
                        <th scope="col" className="px-3 py-3 font-semibold">Mood</th>
                        <th scope="col" className="px-3 py-3 font-semibold">Authenticity</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Trend</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EDF1F7] dark:divide-[#202027]">
                      {tableSorted.map((c) => (
                        <tr key={c.id} className="hover:bg-[#F9FBFF] dark:hover:bg-[#18181D] transition-colors">
                          <th
                            scope="row"
                            className="sticky left-0 bg-white dark:bg-[#101014] px-4 py-3 font-semibold text-[#0F172A] dark:text-zinc-100 border-r border-[#F1F5F9] dark:border-[#202027] max-w-xs"
                          >
                            <button
                              type="button"
                              onClick={() => handleSelectStory(c.id)}
                              className="text-left hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] line-clamp-2 cursor-pointer"
                            >
                              {c.label}
                            </button>
                          </th>
                          <td className="px-3 py-3 text-right tnum font-semibold text-[#2F65D9] dark:text-[#7AA4FF]">{c.trendCount}</td>
                          <td className="px-3 py-3 text-right tnum font-medium dark:text-zinc-200">{c.narrativeCount}</td>
                          <td className="px-3 py-3 text-right tnum font-semibold dark:text-zinc-100">{fmt(c.totalEvents)}</td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <SlantedSignalBadge
                              label={friendlyTone(c.dominantSentiment)}
                              variant={sentimentToSlantedVariant(c.dominantSentiment)}
                              size="xs"
                            />
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            {c.coordination ? (
                              <CoordinationInlineBadge coordination={c.coordination} compact />
                            ) : (
                              <span className="text-xs text-[#94A3B8]">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <CardSparkline series={c.activitySeries} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {!loadingList && clusters.length < totalMatched && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setLimit((prev) => prev + 12)}
                  className="px-5 py-2.5 rounded-xl trends-plate-3d text-xs font-bold text-[#0F172A] dark:text-zinc-100 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] cursor-pointer transition-colors"
                >
                  Load more stories ({clusters.length} of {fmt(totalMatched)})
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Floating Navigation Capsule during Presentation Mode */}
      <div
        id="presentNav"
        role="navigation"
        aria-label="Presentation slide controls"
        className="bottom-6 left-1/2 z-40 fixed flex items-center gap-2.5 bg-gray-900/90 shadow-2xl backdrop-blur-md px-3.5 py-2 rounded-full text-white -translate-x-1/2 transform border border-white/10"
      >
        <button
          id="pPrev"
          type="button"
          disabled={curSlide === 0}
          onClick={() => setCurSlide((prev) => Math.max(0, prev - 1))}
          className="hover:bg-white/15 disabled:opacity-30 disabled:pointer-events-none p-1.5 rounded-full transition-colors cursor-pointer text-gray-200 hover:text-white"
          title="Previous slide (Left Arrow)"
          aria-label="Previous slide"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>

        <span id="pCount" className="w-14 font-bold text-[12px] text-gray-300 text-center tracking-wider tnum select-none">
          {curSlide + 1} / {Math.max(1, totalSlides)}
        </span>

        <button
          id="pNext"
          type="button"
          disabled={curSlide >= totalSlides - 1}
          onClick={() => setCurSlide((prev) => Math.min(totalSlides - 1, prev + 1))}
          className="hover:bg-white/15 disabled:opacity-30 disabled:pointer-events-none p-1.5 rounded-full transition-colors cursor-pointer text-gray-200 hover:text-white"
          title="Next slide (Right Arrow, Space)"
          aria-label="Next slide"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>

        <div className="w-px h-4 bg-white/20 mx-0.5" />

        <button
          id="presentFullscreen"
          type="button"
          onClick={toggleFullscreen}
          title={isFullscreen ? "Exit Fullscreen" : "Fullscreen presentation"}
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          className="hover:bg-white/15 p-1.5 rounded-full transition-colors cursor-pointer text-gray-300 hover:text-white"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            {isFullscreen ? (
              <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
            ) : (
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            )}
          </svg>
        </button>
      </div>
    </div>
  );
}

"use client";
// @refresh reset

import { Suspense, useState, useEffect, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { useSearchParams, useRouter } from "next/navigation";
import { NavBar } from "@/components/NavBar";
import { InteractiveDotGrid } from "@/components/InteractiveDotGrid";
import { NarrativesWaveBackdrop } from "@/components/narratives/NarrativesWaveBackdrop";
import { REGIONS, RANGES } from "@/lib/core-data";
import { TOPICS } from "@/lib/data";
import { fetchLiveTrends, fetchLiveTrendDetail, seedLiveTrendsCache } from "@/lib/api";
import type { LiveTrendDetail, LiveTrendSummary } from "@/lib/trends-service";
import { TrendSidebar } from "@/components/trends/TrendSidebar";
import { TrendArticle } from "@/components/trends/TrendArticle";
import { TrendSkeleton } from "@/components/trends/TrendSkeleton";

const ReportPrinter = dynamic(
  () => import("@/components/trends/ReportPrinter").then((m) => m.ReportPrinter),
  { ssr: false }
);

const FALLBACK_TOPICS = TOPICS.map((t) => ({
  ...t,
  trendKey: `demo:${t.id}`,
  lastSeenAt: null,
  status: "demo",
  isRealData: false,
})) as unknown as LiveTrendSummary[];

function RegionDropdown({
  region,
  onSelect,
  variant = "desktop",
}: {
  region: string;
  onSelect: (nextRegion: string) => void;
  variant?: "desktop" | "mobile";
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const isDesktop = variant === "desktop";

  return (
    <div
      ref={rootRef}
      className={`relative shrink-0 ${isDesktop ? "hidden md:block" : "block"}`}
    >
      <button
        type="button"
        aria-label={isDesktop ? "Region filter" : "Mobile region filter"}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 whitespace-nowrap text-xs font-medium rounded-xl cursor-pointer transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] ${
          isDesktop
            ? "h-8 px-3 bg-[#F4F6FA] dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-white/25 text-gray-800 dark:text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1.5px_0_#D8E0EE] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507]"
            : "px-2.5 py-1.5 bg-white dark:bg-[#131317] border border-[#DCE2EC] dark:border-[#25252C] text-gray-800 dark:text-zinc-200"
        }`}
      >
        <span>{region}</span>
        <svg
          className={`w-3.5 h-3.5 text-gray-500 dark:text-zinc-400 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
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
          aria-label="Select region"
          style={{ transformOrigin: "top right" }}
          className="settings-popover-enter absolute right-0 mt-1.5 min-w-[168px] rounded-xl bg-white dark:bg-[#141419] border border-[#DCE2EC] dark:border-[#27272E] p-1 shadow-[0_12px_28px_-10px_rgba(15,23,42,0.18)] dark:shadow-[0_16px_36px_-10px_rgba(0,0,0,0.8)] z-50"
        >
          {REGIONS.map((r) => {
            const active = region === r;
            return (
              <button
                key={r}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onSelect(r);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? "bg-[#EEF3FD] dark:bg-[#1B243A] text-[#2F65D9] dark:text-[#7AA4FF] font-semibold"
                    : "text-gray-700 dark:text-zinc-300 hover:bg-[#F4F6FA] dark:hover:bg-[#1C1C23] hover:text-gray-900 dark:hover:text-white font-medium"
                }`}
              >
                <span>{r}</span>
                {active && (
                  <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface TrendsWorkspaceProps {
  initialTrends?: LiveTrendSummary[] | null;
  initialTopicDetail?: LiveTrendDetail | null;
  initialTargetKey?: string | null;
  initialRange?: string;
}

function TrendsContent({
  initialTrends = null,
  initialTopicDetail = null,
  initialTargetKey = null,
  initialRange: ssrRange,
}: TrendsWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTopic = searchParams.get("topic");
  const rawRange = searchParams.get("range");
  const rawRegion = searchParams.get("region");
  const rawPresent = searchParams.get("present") === "true";
  const rawSlide = parseInt(searchParams.get("slide") || "0", 10);

  const initialRange =
    rawRange && RANGES.some((r) => r.id === rawRange)
      ? rawRange
      : ssrRange && RANGES.some((r) => r.id === ssrRange)
      ? ssrRange
      : RANGES[0].id;
  const initialRegion =
    rawRegion && REGIONS.includes(rawRegion) ? rawRegion : "All India";

  const hasInitialTrends = Array.isArray(initialTrends) && initialTrends.length > 0;
  const resolvedInitTarget = rawTopic || initialTargetKey || (hasInitialTrends ? initialTrends![0].id : "");

  const [allTopics, setAllTopics] = useState<LiveTrendSummary[]>(
    () => (hasInitialTrends ? initialTrends! : FALLBACK_TOPICS)
  );
  const [topicId, setTopicId] = useState<string>(resolvedInitTarget);
  const [activeTopic, setActiveTopic] = useState<LiveTrendDetail | LiveTrendSummary>(
    () =>
      initialTopicDetail ||
      ((TOPICS.find((t) => t.id === rawTopic) || TOPICS[0]) as unknown as LiveTrendSummary)
  );
  const [loadingDetail, setLoadingDetail] = useState<boolean>(!initialTopicDetail);
  const [loadedTargetKey, setLoadedTargetKey] = useState<string | null>(
    initialTopicDetail ? resolvedInitTarget : null
  );
  const [notFoundQuery, setNotFoundQuery] = useState<string | null>(null);
  const [headerSearch, setHeaderSearch] = useState<string>("");

  const [range, setRange] = useState<string>(initialRange);
  const [region, setRegion] = useState<string>(initialRegion);
  const [forecast, setForecast] = useState<boolean>(false);
  const [selectedState, setSelectedState] = useState<string | null>(null);
  const [isPresentation, setIsPresentation] = useState<boolean>(rawPresent);
  const [curSlide, setCurSlide] = useState<number>(isNaN(rawSlide) ? 0 : rawSlide);
  const [totalSlides, setTotalSlides] = useState<number>(7);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const ssrSeededRef = useRef(false);
  if (!ssrSeededRef.current && (hasInitialTrends || initialTopicDetail)) {
    ssrSeededRef.current = true;
    seedLiveTrendsCache(initialTrends, initialTopicDetail, resolvedInitTarget, initialRange);
  }
  const skipInitialDetailFetchRef = useRef(Boolean(initialTopicDetail));

  // Fetch list of all real tracked trends for sidebar + default selection (skip if SSR hydrated)
  useEffect(() => {
    if (hasInitialTrends) return;
    let active = true;
    fetchLiveTrends().then(({ trends }) => {
      if (!active || trends.length === 0) return;
      setAllTopics(trends);
      if (!rawTopic) {
        setTopicId(trends[0].id);
      }
    });
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync URL query param -> topicId / range
  useEffect(() => {
    if (rawTopic && rawTopic !== topicId) {
      setTopicId(rawTopic);
    }
  }, [rawTopic]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (rawRange && RANGES.some((r) => r.id === rawRange)) {
      setRange(rawRange);
    } else if (!rawRange) {
      setRange(RANGES[0].id);
    }
  }, [rawRange]);

  // Fetch full detail from /api/trends/[id] whenever topicId / range / region changes
  useEffect(() => {
    const target = topicId || rawTopic;
    if (!target) return;
    if (
      skipInitialDetailFetchRef.current &&
      target === resolvedInitTarget &&
      range === initialRange
    ) {
      skipInitialDetailFetchRef.current = false;
      return;
    }
    skipInitialDetailFetchRef.current = false;

    let active = true;
    setLoadingDetail(true);
    setNotFoundQuery(null);

    fetchLiveTrendDetail(target, range).then(({ source, trend }) => {
      if (!active) return;
      if (trend) {
        setActiveTopic(trend);
        setLoadedTargetKey(target);
        setNotFoundQuery(null);
      } else if (source === "postgres") {
        setLoadedTargetKey(target);
        setNotFoundQuery(target);
      }
      setLoadingDetail(false);
    });

    return () => {
      active = false;
    };
  }, [topicId, rawTopic, range]);

  // Keep URL in sync with presentation state and slide index
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);

    if (!isPresentation) {
      if (url.searchParams.has("present") || url.searchParams.has("slide")) {
        url.searchParams.delete("present");
        url.searchParams.delete("slide");
        window.history.replaceState(null, "", url.toString());
      }
      return;
    }

    url.searchParams.set("present", "true");
    url.searchParams.set("slide", curSlide.toString());
    window.history.replaceState(null, "", url.toString());
  }, [isPresentation, curSlide]);

  // Listen to fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn("Fullscreen request failed", err);
    }
  };

  useEffect(() => {
    if (isPresentation) {
      document.body.classList.add("presentation-mode");
      window.scrollTo({ top: 0, behavior: "smooth" });
      const slides = document.querySelectorAll(".slide-panel");
      if (slides.length > 0) {
        setTotalSlides(slides.length);
      }
    } else {
      document.body.classList.remove("presentation-mode");
      const slides = document.querySelectorAll(".slide-panel");
      slides.forEach((s) => s.classList.remove("active-slide", "past-slide"));
    }
    return () => {
      document.body.classList.remove("presentation-mode");
    };
  }, [isPresentation]);

  useEffect(() => {
    if (!isPresentation) return;
    const slides = document.querySelectorAll(".slide-panel");
    slides.forEach((s, i) => {
      s.classList.remove("active-slide", "past-slide");
      if (i === curSlide) {
        s.classList.add("active-slide");
      } else if (i < curSlide) {
        s.classList.add("past-slide");
      }
    });
  }, [isPresentation, curSlide]);

  const exitPresentation = () => {
    setIsPresentation(false);
    if (typeof document !== "undefined" && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  };

  // Keyboard navigation with input safety & modal escape handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isPresentation) return;

      const target = e.target as HTMLElement;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) {
        if (e.key === "Escape") {
          target.blur();
        }
        return;
      }

      if (document.querySelector("[role='dialog']")) {
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        exitPresentation();
        return;
      }

      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
        e.preventDefault();
        setCurSlide((prev) => Math.min(totalSlides - 1, prev + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setCurSlide((prev) => Math.max(0, prev - 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        setCurSlide(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setCurSlide(totalSlides - 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPresentation, totalSlides]);

  // Touch swipe support for mobile & tablet presentation
  useEffect(() => {
    if (!isPresentation) return;

    let touchStartX = 0;
    let touchStartY = 0;

    const handleTouchStart = (e: TouchEvent) => {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (!touchStartX) return;
      const touchEndX = e.changedTouches[0].clientX;
      const touchEndY = e.changedTouches[0].clientY;
      const diffX = touchStartX - touchEndX;
      const diffY = touchStartY - touchEndY;

      if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY)) {
        if (diffX > 0) {
          setCurSlide((prev) => Math.min(totalSlides - 1, prev + 1));
        } else {
          setCurSlide((prev) => Math.max(0, prev - 1));
        }
      }
      touchStartX = 0;
      touchStartY = 0;
    };

    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchend", handleTouchEnd, { passive: true });

    return () => {
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchend", handleTouchEnd);
    };
  }, [isPresentation, totalSlides]);

  const setTopicWithUrl = (id: string) => {
    setTopicId(id);
    setSelectedState(null);
    router.replace(`/trends?topic=${encodeURIComponent(id)}`);
  };

  const handleHeaderSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const val = headerSearch.trim();
    if (!val) return;
    setTopicWithUrl(val);
  };

  const topic = activeTopic;
  const activeTarget = topicId || rawTopic || "";
  const matchedKnownLabel =
    allTopics.find((t) => t.id === activeTarget || t.label.toLowerCase() === activeTarget.toLowerCase())?.name ||
    (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(activeTarget) ? null : activeTarget || null);

  const showFullSkeleton = Boolean(
    !notFoundQuery && (loadingDetail && (!loadedTargetKey || loadedTargetKey !== activeTarget))
  );

  return (
    <div className="research-desk-bg trends-table-surface overflow-x-clip">
      {/* Cursor-Reactive Dotted Studio Backdrop */}
      <div className="no-print">
        <InteractiveDotGrid />
      </div>

      {/* Viewport-gated animated wave backdrop */}
      <NarrativesWaveBackdrop />
      {/* Presentation Mode Elements */}
      <div id="presentProgress">
        <div
          id="presentProgressBar"
          style={{ width: `${((curSlide + 1) / totalSlides) * 100}%` }}
        ></div>
      </div>
      <button
        id="exitPresentBtn"
        onClick={exitPresentation}
        className="top-6 right-6 z-40 fixed flex items-center gap-2 bg-white/95 dark:bg-[#141419]/95 hover:bg-white dark:hover:bg-[#1B1B22] shadow-md hover:shadow-lg px-4 py-2 border border-gray-200/80 dark:border-[#282830] rounded-full font-bold text-gray-700 dark:text-zinc-200 hover:text-red-600 dark:hover:text-rose-400 text-xs uppercase tracking-wider transition-all cursor-pointer backdrop-blur-xs"
        title="Exit Presentation Mode (Esc)"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
        <span>Exit</span>
        <kbd className="hidden sm:inline-block ml-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-gray-400 dark:text-zinc-400 bg-gray-100 dark:bg-[#202027] rounded border border-gray-200 dark:border-[#2A2A32]">ESC</kbd>
      </button>
      <div
        id="presentNav"
        className="bottom-6 left-1/2 z-40 fixed flex items-center gap-2.5 bg-gray-900/90 shadow-2xl backdrop-blur-md px-3.5 py-2 rounded-full text-white -translate-x-1/2 transform border border-white/10"
      >
        <button
          id="pPrev"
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
          {curSlide + 1} / {totalSlides}
        </span>
        <button
          id="pNext"
          disabled={curSlide === totalSlides - 1}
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
          onClick={toggleFullscreen}
          title={isFullscreen ? "Exit Fullscreen" : "Fullscreen presentation"}
          aria-label="Toggle Fullscreen"
          className="hover:bg-white/15 p-1.5 rounded-full transition-colors cursor-pointer text-gray-300 hover:text-white"
        >
          {isFullscreen ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          )}
        </button>
      </div>

      <NavBar
        activeTab="Trends"
        variant="research"
        surface="paper"
        rightSlot={
          <>
            <form onSubmit={handleHeaderSearchSubmit} className="hidden md:flex items-center bg-[#F4F6FA] dark:bg-[#0D0D10] focus-within:bg-white dark:focus-within:bg-[#15151A] border border-[#DCE2EC] dark:border-[#25252C] focus-within:border-[#2F65D9] dark:focus-within:border-[#5B8DF9] rounded-xl px-3 py-1.5 shadow-[inset_0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] transition-colors duration-200">
              <label htmlFor="trends-nav-search" className="sr-only">Search trend or keyword</label>
              <input
                id="trends-nav-search"
                type="text"
                value={headerSearch}
                onChange={(e) => setHeaderSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                    return;
                  }
                }}
                placeholder="Search trends..."
                className="bg-transparent text-xs text-gray-800 dark:text-zinc-100 placeholder:text-gray-500 dark:placeholder:text-zinc-400 outline-none w-24 2xl:w-36 focus:outline-none!"
              />
              <button
                type="submit"
                disabled={loadingDetail}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:text-[#2453B8] dark:hover:text-blue-300 disabled:opacity-60 ml-1.5 cursor-pointer"
              >
                {loadingDetail ? (
                  <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                  </svg>
                ) : (
                  "Go"
                )}
              </button>
            </form>
            <ReportPrinter
              topic={topic}
              range={range}
              region={region}
              selectedState={selectedState}
            />
            <button
              id="presentBtn"
              onClick={() => {
                setCurSlide(0);
                setIsPresentation(true);
                if (typeof document !== "undefined" && !document.fullscreenElement && document.documentElement.requestFullscreen) {
                  document.documentElement.requestFullscreen().catch(() => {});
                }
              }}
              className="hidden sm:flex items-center gap-1.5 whitespace-nowrap shrink-0 text-[12.5px] font-semibold text-gray-800 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] bg-[#F4F6FA] dark:bg-[#16161B] hover:bg-white dark:hover:bg-[#1E1E26] px-2.5 xl:px-3 py-1.5 rounded-xl transition-all duration-200 border border-[#DCE2EC] dark:border-[#27272E] hover:border-[#2F65D9]/45 dark:hover:border-[#5B8DF9]/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1.5px_0_#D8E0EE] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] active:translate-y-px cursor-pointer"
            >
              <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              Present
            </button>
            <div className="hidden md:block w-px h-4 bg-[#DCE2EC] dark:bg-[#25252C]"></div>
            <RegionDropdown
              region={region}
              variant="desktop"
              onSelect={(r) => {
                setRegion(r);
                setSelectedState(null);
              }}
            />
            <div
              role="group"
              aria-label="Timeline window"
              className="hidden md:flex items-center shrink-0 bg-[#EEF1F6] dark:bg-[#0B0B0E] border border-[#DCE2EC] dark:border-[#232329] rounded-xl p-0.5 text-xs font-medium text-gray-600 dark:text-zinc-400 shadow-[inset_0_1.5px_3px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1.5px_3px_rgba(0,0,0,0.45)]"
            >
              {RANGES.map((r) => {
                const isActive = range === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={isActive}
                    className={`px-1.5 2xl:px-2.5 py-1 rounded-[9px] whitespace-nowrap cursor-pointer active:scale-[0.96] transition-[background-color,color,box-shadow,transform] duration-150 ${
                      isActive
                        ? "bg-white dark:bg-[#1B1B22] shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1.5px_0_#050507] font-bold text-gray-900 dark:text-zinc-100"
                        : "hover:text-gray-900 dark:hover:text-zinc-200 hover:bg-white/60 dark:hover:bg-[#18181D]"
                    }`}
                    onClick={() => setRange(r.id)}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>
          </>
        }
      />

      <main className="relative z-10 max-w-[1180px] mx-auto w-full px-4 sm:px-6 py-6 sm:py-12 pb-20 md:pb-12 transition-all duration-500" id="mainLayout">
        <div className="md:hidden mb-4 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <form onSubmit={handleHeaderSearchSubmit} className="flex-1 min-w-0 flex items-center bg-white dark:bg-[#131317] border border-[#DCE2EC] dark:border-[#25252C] focus-within:border-[#2F65D9] dark:focus-within:border-[#5B8DF9] rounded-xl px-3 py-1.5 shadow-2xs">
              <label htmlFor="trends-mobile-search" className="sr-only">Search trend or keyword</label>
              <input
                id="trends-mobile-search"
                type="text"
                value={headerSearch}
                onChange={(e) => setHeaderSearch(e.target.value)}
                placeholder="Search trends..."
                className="bg-transparent text-xs text-gray-800 dark:text-zinc-100 placeholder:text-gray-500 dark:placeholder:text-zinc-400 outline-none w-full min-w-0"
              />
              <button
                type="submit"
                disabled={loadingDetail}
                className="text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] disabled:opacity-60 ml-1.5 shrink-0 cursor-pointer"
              >
                {loadingDetail ? "…" : "Go"}
              </button>
            </form>
            <RegionDropdown
              region={region}
              variant="mobile"
              onSelect={(r) => {
                setRegion(r);
                setSelectedState(null);
              }}
            />
          </div>
          <div
            role="group"
            aria-label="Mobile timeline window"
            className="flex items-center justify-between bg-[#EEF1F6] dark:bg-[#0B0B0E] border border-[#DCE2EC] dark:border-[#232329] rounded-xl p-0.5 text-xs font-medium text-gray-600 dark:text-zinc-400"
          >
            {RANGES.map((r) => {
              const isActive = range === r.id;
              return (
                <button
                  key={`mobile-${r.id}`}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setRange(r.id)}
                  className={`flex-1 py-1 rounded-[9px] whitespace-nowrap cursor-pointer transition-colors ${
                    isActive
                      ? "bg-white dark:bg-[#1B1B22] shadow-2xs font-bold text-gray-900 dark:text-zinc-100"
                      : "hover:text-gray-900 dark:hover:text-zinc-200"
                  }`}
                >
                  {r.label}
                </button>
              );
            })}
          </div>
        </div>
        {notFoundQuery ? (
          <div className="trends-paper-card-3d rounded-2xl p-8 max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-widest text-amber-700 dark:text-amber-400 mb-2">No exact database match</p>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-zinc-100 mb-2">
              No tracked trends or posts matched &ldquo;{notFoundQuery}&rdquo;
            </h1>
            <p className="text-sm text-gray-600 dark:text-zinc-400 mb-6">
              Select one of your active trends stored in PostgreSQL below:
            </p>
            <div className="flex flex-wrap gap-2">
              {allTopics.slice(0, 12).map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTopicWithUrl(t.id)}
                  className="px-3 py-1.5 rounded-full bg-[#EBF1FC] dark:bg-[#192236] hover:bg-[#DCE7FB] dark:hover:bg-[#1F3459] border border-[#C8D8F5] dark:border-[#2E477B] text-[#2F65D9] dark:text-[#7AA4FF] text-xs font-semibold transition-colors cursor-pointer"
                >
                  {t.name} ({t.vol})
                </button>
              ))}
            </div>
          </div>
        ) : showFullSkeleton ? (
          <TrendSkeleton
            queryLabel={matchedKnownLabel}
            allTopics={allTopics}
            onExploreBack={() => router.push("/")}
            onSelectTopic={setTopicWithUrl}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-1 pb-2">
              <button
                onClick={() => router.push("/desk")}
                className="explore-link inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/95 dark:bg-[#141419]/95 hover:bg-white dark:hover:bg-[#1B1B22] border border-[#D8DFEC] dark:border-[#282830] hover:border-[#2F65D9]/45 dark:hover:border-[#5B8DF9]/55 text-xs font-semibold text-gray-700 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1.5px_0_#D4DCEB] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] transition-all duration-200 w-fit cursor-pointer"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
                Explore All Trends
              </button>
            </div>

            <div className="flex flex-col lg:flex-row gap-8 lg:gap-9 mt-7" id="splitLayout">
              <TrendSidebar
                topic={topic}
                allTopics={allTopics}
                range={range}
                region={region}
                selectedState={selectedState}
                onSelectTopic={setTopicWithUrl}
              />
              <TrendArticle
                topic={topic}
                range={range}
                region={region}
                forecast={forecast}
                setForecast={setForecast}
                selectedState={selectedState}
                setSelectedState={setSelectedState}
              />
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export function TrendsWorkspace(props: TrendsWorkspaceProps) {
  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500 dark:text-zinc-400">Loading trends...</div>}>
      <TrendsContent {...props} />
    </Suspense>
  );
}

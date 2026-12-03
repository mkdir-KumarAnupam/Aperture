"use client";

import { Suspense, useState, useEffect } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { NavBar } from "@/components/NavBar";
import { TOPICS, REGIONS, RANGES } from "@/lib/data";
import { fetchLiveTrends, fetchLiveTrendDetail } from "@/lib/api";
import type { LiveTrendDetail, LiveTrendSummary } from "@/lib/trends-service";
import { TrendSidebar } from "@/components/trends/TrendSidebar";
import { TrendArticle } from "@/components/trends/TrendArticle";
import { TrendSkeleton } from "@/components/trends/TrendSkeleton";

const FALLBACK_TOPICS = TOPICS.map((t) => ({
  ...t,
  trendKey: `demo:${t.id}`,
  lastSeenAt: null,
  status: "demo",
  isRealData: false,
})) as unknown as LiveTrendSummary[];

function formatSyncLabel(lastSeenAt?: string | null, isRealData?: boolean): string {
  if (!isRealData) return "DEMO SNAPSHOT";
  if (!lastSeenAt) return "LIVE DB";
  const d = new Date(lastSeenAt);
  if (Number.isNaN(d.getTime())) return "LIVE DB";
  return `LIVE DB · LAST SEEN ${d.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" }).toUpperCase()}`;
}

function TrendsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTopic = searchParams.get("topic");
  const rawPresent = searchParams.get("present") === "true";
  const rawSlide = parseInt(searchParams.get("slide") || "0", 10);

  const [allTopics, setAllTopics] = useState<LiveTrendSummary[]>(FALLBACK_TOPICS);
  const [topicId, setTopicId] = useState<string>(rawTopic || "");
  const [activeTopic, setActiveTopic] = useState<LiveTrendDetail | LiveTrendSummary>(
    (TOPICS.find((t) => t.id === rawTopic) || TOPICS[0]) as unknown as LiveTrendSummary
  );
  const [loadingDetail, setLoadingDetail] = useState<boolean>(true);
  const [loadedTargetKey, setLoadedTargetKey] = useState<string | null>(null);
  const [notFoundQuery, setNotFoundQuery] = useState<string | null>(null);
  const [headerSearch, setHeaderSearch] = useState<string>("");

  const [range, setRange] = useState<string>("30D");
  const [region, setRegion] = useState<string>("All India");
  const [forecast, setForecast] = useState<boolean>(false);
  const [selectedState, setSelectedState] = useState<string | null>(null);
  const [isPresentation, setIsPresentation] = useState<boolean>(rawPresent);
  const [curSlide, setCurSlide] = useState<number>(isNaN(rawSlide) ? 0 : rawSlide);
  const [totalSlides, setTotalSlides] = useState<number>(7);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Fetch list of all real tracked trends for sidebar + default selection
  useEffect(() => {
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

  // Sync URL query param -> topicId
  useEffect(() => {
    if (rawTopic && rawTopic !== topicId) {
      setTopicId(rawTopic);
    }
  }, [rawTopic]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch full detail from /api/trends/[id] whenever topicId / range / region changes
  useEffect(() => {
    const target = topicId || rawTopic;
    if (!target) return;

    let active = true;
    setLoadingDetail(true);
    setNotFoundQuery(null);

    fetchLiveTrendDetail(target, range, region).then(({ source, trend }) => {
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
  }, [topicId, rawTopic, range, region]);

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
    <>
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
        className="top-6 right-6 z-40 fixed flex items-center gap-2 bg-white/95 hover:bg-white shadow-md hover:shadow-lg px-4 py-2 border border-gray-200/80 rounded-full font-bold text-gray-700 hover:text-red-600 text-xs uppercase tracking-wider transition-all cursor-pointer backdrop-blur-xs"
        title="Exit Presentation Mode (Esc)"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
        <span>Exit</span>
        <kbd className="hidden sm:inline-block ml-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-gray-400 bg-gray-100 rounded border border-gray-200">ESC</kbd>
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
        rightSlot={
          <>
            <form onSubmit={handleHeaderSearchSubmit} className="hidden md:flex items-center bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1">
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
                placeholder="Search any trend..."
                className="bg-transparent text-xs text-gray-700 placeholder:text-gray-400 outline-none w-36"
              />
              <button
                type="submit"
                disabled={loadingDetail}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700 disabled:opacity-60 ml-1.5 cursor-pointer"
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
            <button
              id="presentBtn"
              onClick={() => {
                setCurSlide(0);
                setIsPresentation(true);
                if (typeof document !== "undefined" && !document.fullscreenElement && document.documentElement.requestFullscreen) {
                  document.documentElement.requestFullscreen().catch(() => {});
                }
              }}
              className="flex items-center gap-1.5 text-[13px] font-medium text-gray-500 hover:text-gray-900 bg-gray-50 hover:bg-gray-100 px-3 py-1.5 rounded-lg transition-all duration-300 border border-gray-200/60 cursor-pointer"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              Present
            </button>
            <div className="w-px h-4 bg-gray-200"></div>
            <select
              value={region}
              onChange={(e) => {
                setRegion(e.target.value);
                setSelectedState(null);
              }}
              className="bg-white border border-gray-200 text-sm rounded-md px-3 py-1.5 text-gray-600 focus:border-blue-500 cursor-pointer transition-all duration-300 hover:border-gray-300"
            >
              {REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <div className="flex items-center bg-gray-50 border border-gray-100 rounded-lg p-1 text-sm font-medium text-gray-600">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  className={`px-3 py-1.5 rounded-md transition-all ease-in-out duration-300 ${
                    range === r.id ? "bg-white shadow-sm font-bold text-gray-900" : "hover:bg-gray-100"
                  }`}
                  onClick={() => setRange(r.id)}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </>
        }
      />

      <main className="max-w-[1180px] mx-auto w-full px-6 py-12 transition-all duration-500" id="mainLayout">
        {notFoundQuery ? (
          <div className="bg-white border border-gray-100 rounded-2xl p-8 shadow-sm max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-widest text-amber-600 mb-2">No exact database match</p>
            <h1 className="text-2xl font-bold text-gray-900 mb-2">
              No tracked trends or posts matched &ldquo;{notFoundQuery}&rdquo;
            </h1>
            <p className="text-sm text-gray-500 mb-6">
              Select one of your active trends stored in PostgreSQL below:
            </p>
            <div className="flex flex-wrap gap-2">
              {allTopics.slice(0, 12).map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTopicWithUrl(t.id)}
                  className="px-3 py-1.5 rounded-full bg-blue-50 hover:bg-blue-100 text-[#1a73e8] text-xs font-semibold transition-colors cursor-pointer"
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
            <header className="max-w-[720px] reveal in">
              <button onClick={() => router.push("/")} className="explore-link text-xs font-medium text-gray-400 hover:text-blue-600 transition-colors duration-300 flex items-center gap-1 w-fit mb-2 cursor-pointer">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
                Explore
              </button>
              <div className="header-meta flex items-center mt-4 mb-3">
                <p className="text-[11px] font-bold text-[#98a1a9] uppercase tracking-[0.1em] leading-none flex items-center gap-1.5">
                  <span>{topic.cat}</span>
                  <span className="mx-1 text-[#e8eaed]">|</span>
                  {loadingDetail ? (
                    <span className="inline-flex items-center gap-1.5 text-[#1a73e8]">
                      <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                        <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                      </svg>
                      REFRESHING WINDOW...
                    </span>
                  ) : (
                    <span>{formatSyncLabel((topic as LiveTrendSummary).lastSeenAt, (topic as LiveTrendSummary).isRealData)}</span>
                  )}
                </p>
              </div>
              <h1 className="text-[2.8rem] leading-tight font-bold text-gray-900 mb-4 tracking-tight">
                {topic.name}
              </h1>
              <p className="text-lg text-gray-600 leading-relaxed">{topic.desc}</p>
            </header>

            <div className="flex flex-col lg:flex-row gap-16 mt-14" id="splitLayout">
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
    </>
  );
}

export default function TrendsPage() {
  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500">Loading trends...</div>}>
      <TrendsContent />
    </Suspense>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NavBar } from "@/components/NavBar";
import { TOPICS, wavePath, fmt } from "@/lib/data";
import { fetchLiveTrends } from "@/lib/api";
import type { LiveTrendSummary } from "@/lib/trends-service";
import { PlatformIcon } from "@/components/trends/PlatformIcon";

const FALLBACK_TOPICS = TOPICS.map((t) => ({
  ...t,
  trendKey: `demo:${t.id}`,
  lastSeenAt: null,
  status: "demo",
  isRealData: false,
})) as unknown as LiveTrendSummary[];

export default function Home() {
  const router = useRouter();
  const [topics, setTopics] = useState<LiveTrendSummary[]>(FALLBACK_TOPICS);
  const [dataSource, setDataSource] = useState<"loading" | "postgres" | "demo">("loading");
  const [topicIndex, setTopicIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [userTyping, setUserTyping] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [swapState, setSwapState] = useState<"in" | "out">("in");
  const [remoteMatches, setRemoteMatches] = useState<LiveTrendSummary[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [navigatingTarget, setNavigatingTarget] = useState<string | null>(null);

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const topicIndexRef = useRef(0);

  // Load real trends from Postgres via /api/trends
  useEffect(() => {
    let active = true;
    fetchLiveTrends().then(({ source, trends }) => {
      if (!active) return;
      if (trends.length > 0) {
        setTopics(trends);
        setTopicIndex(0);
        topicIndexRef.current = 0;
        if (!userTyping) {
          setSearchTerm(trends[0].label);
        }
      }
      setDataSource(source);
    });
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const featuredTopics = useMemo(() => topics.slice(0, 8), [topics]);
  const topic = featuredTopics[topicIndex] || topics[0] || FALLBACK_TOPICS[0];

  // Live backend search as the user types
  useEffect(() => {
    if (!userTyping) {
      setRemoteMatches(null);
      setSearchingRemote(false);
      return;
    }
    const q = searchTerm.trim();
    if (!q) {
      setRemoteMatches(topics.slice(0, 8));
      setSearchingRemote(false);
      return;
    }
    let active = true;
    setSearchingRemote(true);
    const timer = setTimeout(() => {
      fetchLiveTrends(q)
        .then(({ trends }) => {
          if (active) setRemoteMatches(trends);
        })
        .finally(() => {
          if (active) setSearchingRemote(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchTerm, userTyping, topics]);

  // Close search dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (ev: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(ev.target as Node)) {
        setIsSearchFocused(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Handlers for manual index change
  const handleSetTopic = (index: number) => {
    const target = featuredTopics[index];
    if (!target) return;
    topicIndexRef.current = index;
    setUserTyping(false);
    setSwapState("out");
    setTimeout(() => {
      setTopicIndex(index);
      setSearchTerm(target.label);
      setSwapState("in");
    }, 220);
  };

  // Timer logic for topic rotation
  useEffect(() => {
    if (!playing || featuredTopics.length <= 1 || isSearchFocused || userTyping) return;
    const timer = setInterval(() => {
      setSwapState("out");
      setTimeout(() => {
        const next = (topicIndexRef.current + 1) % featuredTopics.length;
        topicIndexRef.current = next;
        setTopicIndex(next);
        setSearchTerm(featuredTopics[next].label);
        setSwapState("in");
      }, 250);
    }, 7000);
    return () => clearInterval(timer);
  }, [playing, featuredTopics, isSearchFocused, userTyping]);

  // Initial reveal sync
  useEffect(() => {
    setRevealed(true);
    setSearchTerm(topic.label);
    const obs = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) e.target.classList.add("in");
        });
      },
      { threshold: 0.05, rootMargin: "0px 0px -50px 0px" }
    );
    document.querySelectorAll(".reveal").forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredDropdownTopics = useMemo(() => {
    if (remoteMatches) return remoteMatches.slice(0, 8);
    const q = searchTerm.trim().toLowerCase().replace(/^#/, "");
    if (!userTyping || !q) return topics.slice(0, 8);
    return topics
      .filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.kw.some((k) => k.toLowerCase().includes(q)) ||
          t.cat.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [remoteMatches, searchTerm, userTyping, topics]);

  const resolveDestinationTopic = (val: string): string => {
    const trimmed = val.trim();
    if (!trimmed) return topic.id;
    const lower = trimmed.toLowerCase();
    const stripped = lower.replace(/^#/, "");

    const exact = topics.find(
      (t) =>
        t.id === trimmed ||
        t.q === lower ||
        t.label.toLowerCase() === lower ||
        t.label.toLowerCase().replace(/^#/, "") === stripped
    );
    if (exact) return exact.id;

    const partial = topics.find(
      (t) =>
        t.label.toLowerCase().includes(stripped) ||
        t.kw.some((k) => k.toLowerCase().includes(stripped))
    );
    if (partial) return partial.id;

    return trimmed;
  };

  const navigateToSearch = (val: string) => {
    const target = resolveDestinationTopic(val);
    setNavigatingTarget(target);
    setIsSearchFocused(false);
    router.push(`/trends?topic=${encodeURIComponent(target)}`);
  };

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    navigateToSearch(searchTerm);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }
      e.preventDefault();
      navigateToSearch(searchTerm);
    } else if (e.key === "Escape") {
      setIsSearchFocused(false);
    }
  };

  const dPath = wavePath(topic.shape);
  const leadingEmotion = useMemo(() => {
    const emo = (topic.emo || { neutral: 100 }) as Record<string, number>;
    const keys = Object.keys(emo);
    if (keys.length === 0) return "Neutral";
    const maxKey = keys.reduce((a, b) => (emo[a] > emo[b] ? a : b));
    return `${maxKey.charAt(0).toUpperCase() + maxKey.slice(1)} ${emo[maxKey] ?? 0}%`;
  }, [topic.emo]);

  return (
    <div className="research-desk-bg min-h-screen flex flex-col">
      <NavBar activeTab="Overview" variant="research" showScrollProgress />

      {/* ── Hero ────────────────────────────────────────── */}
      <main className="relative z-10 flex flex-col flex-grow justify-between pt-16 sm:pt-20 pb-6 overflow-hidden">
        <div className="z-0 absolute inset-0 flex items-end pointer-events-none">
          <svg id="wave" viewBox="0 0 1000 400" preserveAspectRatio="none" className="w-full h-[360px]">
            <path id="wFill" d={`${dPath} L1000,400 L0,400 Z`} fill="rgba(26,115,232,.07)" />
            <path id="wLine" d={dPath} fill="none" stroke="#1a73e8" strokeWidth="2.2" strokeOpacity=".55" />
          </svg>
          <div className="bottom-0 left-0 absolute bg-gray-200/80 w-full h-px"></div>
        </div>

        <div className="z-30 relative flex md:flex-row flex-col flex-grow justify-between items-start md:items-center mx-auto px-6 w-full max-w-[1180px] gap-10">
          <div className={`w-full md:w-[46%] reveal ${revealed ? "in" : ""}`}>
            <div className="flex flex-wrap items-center gap-2.5 mb-3.5">
              <p className="font-bold text-gray-600 text-[11px] uppercase tracking-[0.1em]">
                Real-time social listening
              </p>
              {dataSource === "postgres" && (
                <span className="inline-flex items-center gap-1.5 bg-white border border-gray-200/90 px-2.5 py-0.5 rounded-full font-semibold text-[10.5px] text-gray-700 shadow-2xs tnum">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#1a73e8] animate-pulse" />
                  Live · {topics.length} Trends
                </span>
              )}
            </div>
            <h1 className="font-bold text-[2.5rem] sm:text-[2.75rem] text-gray-900 leading-[1.14] tracking-tight">
              Listen to what
              <br />
              <span
                id="heroCountry"
                className="inline-block bg-white border border-blue-200/80 shadow-2xs my-1.5 px-2.5 py-0.5 rounded-lg text-[#1a73e8]"
              >
                India
              </span>
              <br />
              is posting about
              <br />
              right now
            </h1>
            <p className="mt-5 max-w-sm text-[15px] text-gray-600 leading-relaxed">
              Mentions, emotion and influence across X, Reddit, and Telegram — read together, in one place.
            </p>
          </div>

          <div ref={searchContainerRef} className={`relative flex flex-col items-center md:items-end w-full md:w-[54%] reveal ${revealed ? "in" : ""}`}>
            <form
              onSubmit={handleFormSubmit}
              className="relative flex items-center bg-white shadow-[0_8px_28px_-12px_rgba(15,23,42,0.14)] p-2 pl-6 border border-gray-200/90 focus-within:border-[#1a73e8] focus-within:ring-2 focus-within:ring-blue-100 rounded-full w-full max-w-lg transition-all duration-200"
            >
              <label htmlFor="q" className="sr-only">
                Search live trend or keyword
              </label>
              <div className="flex-shrink-0 bg-[#1a73e8] mr-4 rounded-full w-2 h-2 pulse-dot"></div>
              <input
                id="q"
                type="text"
                autoComplete="off"
                placeholder="Search trends, hashtags, keywords..."
                className={`flex-grow bg-transparent outline-none focus:outline-none! min-w-0 text-gray-900 placeholder:text-gray-500 text-lg swap ${swapState}`}
                value={searchTerm}
                onFocus={() => {
                  setIsSearchFocused(true);
                  setPlaying(false);
                }}
                onChange={(e) => {
                  setUserTyping(true);
                  setIsSearchFocused(true);
                  setSearchTerm(e.target.value);
                }}
                onKeyDown={handleInputKeyDown}
              />
              {userTyping && searchTerm && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchTerm("");
                    setUserTyping(true);
                  }}
                  className="text-gray-500 hover:text-gray-800 px-2 text-sm cursor-pointer"
                >
                  ×
                </button>
              )}
              <button
                type="submit"
                disabled={Boolean(navigatingTarget)}
                className="inline-flex items-center gap-2 bg-[#1a73e8] hover:bg-blue-700 disabled:opacity-80 ml-2 px-6 py-2.5 rounded-full font-semibold text-white text-sm whitespace-nowrap transition-all active:scale-[0.98] cursor-pointer shadow-xs"
              >
                {navigatingTarget ? (
                  <>
                    <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                    </svg>
                    <span>Loading...</span>
                  </>
                ) : (
                  "Explore"
                )}
              </button>
            </form>

            {/* Interactive Quick Topic Switcher Pills */}
            {featuredTopics.length > 0 && (
              <div className="flex flex-wrap items-center justify-center md:justify-end gap-1.5 mt-3.5 max-w-lg">
                {featuredTopics.slice(0, 5).map((item, idx) => {
                  const isActive = idx === topicIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSetTopic(idx)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-all duration-200 cursor-pointer border ${
                        isActive
                          ? "bg-white border-[#1a73e8]/50 text-[#1a73e8] font-semibold shadow-2xs"
                          : "bg-white/70 hover:bg-white border-gray-200/80 text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            )}

            {isSearchFocused && (
              <div className="top-full right-0 left-0 md:left-auto z-50 absolute bg-white shadow-xl mt-2 border border-gray-200/90 rounded-2xl w-full max-w-lg overflow-hidden">
                <div className="flex justify-between items-center bg-[#F4F5F7] px-4 py-2 border-gray-200/80 border-b font-bold text-[10.5px] text-gray-600 uppercase tracking-wider">
                  <span className="inline-flex items-center gap-1.5">
                    {searchingRemote && (
                      <svg className="w-3 h-3 text-[#1a73e8] animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                        <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                      </svg>
                    )}
                    {searchingRemote
                      ? "Searching tracked trends..."
                      : userTyping && searchTerm.trim()
                        ? "Matching trends in database"
                        : "Active tracked trends"}
                  </span>
                  <span className="tnum">{searchingRemote ? "..." : `${filteredDropdownTopics.length} results`}</span>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-gray-100">
                  {searchingRemote && filteredDropdownTopics.length === 0 ? (
                    <div className="p-4 space-y-3">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="flex items-center justify-between">
                          <div className="space-y-1.5">
                            <div className="h-3.5 w-36 rounded skeleton-shimmer" />
                            <div className="h-2.5 w-24 rounded skeleton-shimmer" />
                          </div>
                          <div className="h-4 w-16 rounded-full skeleton-shimmer" />
                        </div>
                      ))}
                    </div>
                  ) : filteredDropdownTopics.length > 0 ? (
                    filteredDropdownTopics.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setNavigatingTarget(item.id);
                          setIsSearchFocused(false);
                          router.push(`/trends?topic=${encodeURIComponent(item.id)}`);
                        }}
                        className="flex justify-between items-center hover:bg-[#F4F5F7] px-4 py-2.5 w-full text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0 pr-3">
                          <p className="font-semibold text-gray-900 text-sm truncate">{item.name}</p>
                          <p className="text-[11px] text-gray-500 truncate">
                            {item.cat} · {item.kw.slice(0, 3).map((k) => `#${k}`).join(" ")}
                          </p>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-bold text-gray-700 text-xs tnum">{fmt(item.vol)} posts</span>
                          <span className="bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full font-bold text-[#1a73e8] text-[10px] tnum">
                            {item.growth >= 0 ? `+${item.growth}%` : `${item.growth}%`}
                          </span>
                        </div>
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigateToSearch(searchTerm)}
                      className="flex justify-between items-center hover:bg-[#F4F5F7] px-4 py-3 w-full text-left transition-colors cursor-pointer"
                    >
                      <div>
                        <p className="font-semibold text-gray-800 text-sm">
                          Search posts for &ldquo;{searchTerm}&rdquo;
                        </p>
                        <p className="text-[11px] text-gray-500">
                          Query collected X, Reddit &amp; Telegram posts directly
                        </p>
                      </div>
                      <span className="font-bold text-[#1a73e8] text-xs">Search →</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="z-10 relative flex justify-end items-center mx-auto mt-20 mb-2 px-6 w-full max-w-[1180px]">
          <div className="flex items-center space-x-2 bg-white/90 border border-gray-200/80 rounded-full px-3 py-1 shadow-2xs">
            <div className="flex items-center space-x-1.5">
              {featuredTopics.map((t, k) => (
                <button
                  key={t.id}
                  aria-label={`Show ${t.label}`}
                  title={t.label}
                  onClick={() => handleSetTopic(k)}
                  className={`rounded-full transition-all duration-200 cursor-pointer ${
                    k === topicIndex ? "w-6 h-1.5 bg-[#1a73e8]" : "w-1.5 h-1.5 bg-gray-300 hover:bg-gray-400"
                  }`}
                />
              ))}
            </div>
            <button
              onClick={() => setPlaying(!playing)}
              className="ml-1 text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
              aria-label={playing ? "Pause rotation" : "Resume rotation"}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {playing ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664zM21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                )}
              </svg>
            </button>
          </div>
        </div>
      </main>

      {/* ── Why trending: Framed White Research Preview Sheet ── */}
      <section className={`relative z-10 reveal ${revealed ? "in" : ""} px-6 pt-10 pb-14`}>
        <div className="mx-auto max-w-[1180px] bg-white rounded-2xl border border-gray-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03),0_14px_34px_-20px_rgba(15,23,42,0.08)] p-6 sm:p-8 lg:p-10">
          <div className="flex flex-wrap justify-between items-center gap-3 pb-6 mb-7 border-b border-gray-100">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-[0.12em] mb-1">
                Live Snapshot · {topic.cat}
              </p>
              <h2 className="font-bold text-gray-900 text-xl sm:text-2xl tracking-tight">
                Why is <span className={`text-[#1a73e8] swap ${swapState}`}>{topic.label}</span> trending?
              </h2>
            </div>
            <Link
              href={`/trends?topic=${encodeURIComponent(topic.id)}`}
              className="inline-flex items-center gap-2 bg-[#F4F5F7] hover:bg-white border border-gray-200/90 hover:border-[#1a73e8]/45 px-4 py-2 rounded-xl font-semibold text-gray-800 hover:text-[#1a73e8] text-xs sm:text-sm transition-all duration-200 shadow-2xs active:scale-[0.98]"
            >
              <svg className="w-4 h-4 text-[#1a73e8]" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
                <circle cx="12" cy="12" r="3" fill="currentColor" />
              </svg>
              <span>Open Full Report</span>
            </Link>
          </div>

          <div className={`swap ${swapState}`}>
            <div id="cards" className="gap-4 grid grid-cols-1 md:grid-cols-3">
              {topic.posts.map((p, i) => (
                <Link
                  key={i}
                  href={`/trends?topic=${encodeURIComponent(topic.id)}`}
                  style={{ animationDelay: `${i * 55}ms` }}
                  className="ui-rise group bg-[#F4F5F7]/70 hover:bg-white rounded-xl border border-gray-200/80 hover:border-[#1a73e8]/40 hover:-translate-y-0.5 hover:shadow-xs p-4 flex items-start space-x-3.5 transition-all duration-200 cursor-pointer"
                >
                  <PlatformIcon
                    platform={p.tag || p.src}
                    size="xl"
                    shape="rounded"
                    customBg={p.c}
                    className="shadow-xs shrink-0"
                  />
                  <div className="flex flex-col justify-between pt-0.5 pb-0.5 min-w-0">
                    <h3 className="font-medium text-gray-900 group-hover:text-[#1a73e8] text-sm leading-snug card-title transition-colors">
                      {p.t}
                    </h3>
                    <p className="mt-2 text-gray-500 text-[11.5px] font-medium">
                      {p.ago} · {p.src}
                    </p>
                  </div>
                </Link>
              ))}
            </div>

            {/* Unified Headline Key Figures Strip */}
            <div id="stats" className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-[#F4F5F7] border border-gray-200/80 rounded-xl px-5 py-4 mt-6">
              {[
                ["Mentions", fmt(topic.vol), false],
                ["Reach", fmt(topic.reach), false],
                ["Growth", (topic.growth >= 0 ? "+" : "") + topic.growth + "%", true],
                ["Leading emotion", leadingEmotion, false],
              ].map(([k, v, accent], idx) => (
                <div
                  key={k as string}
                  style={{ animationDelay: `${idx * 45}ms` }}
                  className={`ui-rise rounded-lg px-2 py-1 transition-all duration-200 hover:-translate-y-0.5 hover:bg-white hover:shadow-2xs ${
                    idx > 0 ? "md:border-l md:border-gray-200/80 md:pl-4" : ""
                  }`}
                >
                  <p className="text-[11px] font-semibold text-gray-600">{k as string}</p>
                  <p className={`text-lg font-bold tnum mt-0.5 ${accent ? "text-[#1a73e8]" : "text-gray-900"}`}>
                    {v as React.ReactNode}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-center mt-10 mb-2">
          <div
            className="relative flex items-center bg-white border border-gray-200/80 shadow-xs px-4 py-2 font-medium text-[#1a73e8] text-sm floating"
            style={{ clipPath: "polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%)" }}
          >
            Made with Love
          </div>
        </div>
      </section>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { NavBar } from "@/components/NavBar";
import { fmt, formatGrowthLabel, seamlessWavePath } from "@/lib/core-data";
import { TOPICS } from "@/lib/data";
import { fetchLiveTrends, seedLiveTrendsCache } from "@/lib/api";
import type { LiveTrendSummary } from "@/lib/trends-service";
import { PlatformIcon } from "@/components/trends/PlatformIcon";
import { CoordinationInlineBadge } from "@/components/coordination/CoordinationPanel";

const DESK_WAVE_CONTOURS: number[][] = [
  [58, 42, 68, 28, 52, 22, 62, 38, 58],
  [50, 68, 30, 56, 20, 48, 66, 32, 50],
  [62, 34, 58, 24, 66, 36, 22, 48, 62],
  [44, 24, 54, 68, 34, 20, 52, 64, 44],
];

const DESK_WAVE_HARMONICS: number[][] = [
  [68, 52, 36, 58, 42, 64, 30, 48, 68],
  [60, 38, 62, 44, 28, 56, 40, 66, 60],
  [54, 66, 42, 30, 58, 46, 64, 36, 54],
  [64, 44, 28, 54, 66, 38, 26, 50, 64],
];

const FALLBACK_TOPICS = TOPICS.map((t) => ({
  ...t,
  trendKey: `demo:${t.id}`,
  lastSeenAt: null,
  status: "demo",
  isRealData: false,
  sampleSize: t.vol,
  uniqueAuthors: 0,
  snapshotCount: 1,
  timeWindowLabel: "Sample window",
  growthAvailable: false,
  emotionAvailable: false,
})) as unknown as LiveTrendSummary[];

function formatSnapshotIsoDate(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function isSameLocalDay(iso?: string | null): boolean {
  if (!iso) return true;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

export function DeskWorkspace({
  initialTopics = [],
}: {
  initialTopics?: LiveTrendSummary[];
}) {
  const router = useRouter();
  const hasInitial = initialTopics.length > 0;
  const [topics, setTopics] = useState<LiveTrendSummary[]>(() =>
    hasInitial ? initialTopics : FALLBACK_TOPICS
  );
  const [loadingInitial, setLoadingInitial] = useState(!hasInitial);
  const [loadError, setLoadError] = useState(false);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(() =>
    hasInitial ? initialTopics[0]?.id || null : null
  );

  const ssrSeededRef = useRef(false);
  if (!ssrSeededRef.current && hasInitial) {
    ssrSeededRef.current = true;
    seedLiveTrendsCache(initialTopics);
  }
  const [searchTerm, setSearchTerm] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [remoteMatches, setRemoteMatches] = useState<LiveTrendSummary[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [navigatingTarget, setNavigatingTarget] = useState<string | null>(null);
  const [activeDropdownIdx, setActiveDropdownIdx] = useState(-1);
  const [spotlightFilter, setSpotlightFilter] = useState<"today" | "all" | "pushed" | "organic">("today");
  const [hoveredChipId, setHoveredChipId] = useState<string | null>(null);
  const [deskHovered, setDeskHovered] = useState(false);
  const [manualHoldUntil, setManualHoldUntil] = useState<number>(0);
  const [briefTilt, setBriefTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const [spotlightTilt, setSpotlightTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const [descExpanded, setDescExpanded] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const briefRef = useRef<HTMLElement>(null);
  const spotlightRef = useRef<HTMLElement>(null);

  const loadTrends = useCallback(() => {
    setLoadingInitial(true);
    setLoadError(false);
    return fetchLiveTrends()
      .then(({ source, trends, hadError }) => {
        const usable = trends.length > 0 ? trends : FALLBACK_TOPICS;
        setTopics(usable);
        setLoadError(Boolean(hadError && source === "demo"));
        setSelectedTopicId((prev) => (prev && usable.some((t) => t.id === prev) ? prev : usable[0]?.id || null));
      })
      .finally(() => {
        setLoadingInitial(false);
      });
  }, []);

  useEffect(() => {
    if (hasInitial) return;
    loadTrends();
  }, [hasInitial, loadTrends]);

  const substantialTopics = useMemo(() => {
    const strong = topics.filter(
      (t) =>
        (t.sampleSize ?? t.vol ?? 0) >= 30 &&
        (t.snapshotCount ?? 1) >= 2 &&
        Array.isArray(t.posts) &&
        t.posts.length >= 2
    );
    return strong.length >= 3 ? strong : topics;
  }, [topics]);

  const topic = useMemo(() => {
    if (substantialTopics.length === 0) return null;
    return substantialTopics.find((t) => t.id === selectedTopicId) || substantialTopics[0];
  }, [substantialTopics, selectedTopicId]);

  useEffect(() => {
    setDescExpanded(false);
  }, [topic?.id]);

  const quickTopicShortcuts = useMemo(() => substantialTopics.slice(0, 4), [substantialTopics]);

  const rotatableTopics = useMemo(() => substantialTopics.slice(0, 8), [substantialTopics]);

  const selectTopicManually = useCallback((id: string) => {
    setSelectedTopicId(id);
    setManualHoldUntil(Date.now() + 20_000);
  }, []);

  // Automatically rotate Featured Brief across the most recently captured trends when idle
  useEffect(() => {
    if (rotatableTopics.length <= 1 || isSearchFocused || searchTerm.trim() || hoveredChipId || deskHovered) {
      return;
    }
    const timer = window.setInterval(() => {
      if (Date.now() < manualHoldUntil) return;
      setSelectedTopicId((prev) => {
        const idx = rotatableTopics.findIndex((t) => t.id === prev);
        const nextIdx = idx >= 0 ? (idx + 1) % rotatableTopics.length : 0;
        return rotatableTopics[nextIdx]?.id || prev;
      });
    }, 6500);
    return () => window.clearInterval(timer);
  }, [rotatableTopics, isSearchFocused, searchTerm, hoveredChipId, deskHovered, manualHoldUntil]);

  const updateTilt = (
    el: HTMLElement | null,
    e: React.PointerEvent<HTMLElement>,
    setter: (v: { rx: number; ry: number }) => void
  ) => {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setter({
      rx: Number((-ny * 2.1).toFixed(2)),
      ry: Number((nx * 2.1).toFixed(2)),
    });
  };

  const todaySpotlightTopics = useMemo(() => {
    const todays = substantialTopics.filter((t) => isSameLocalDay(t.lastSeenAt));
    const base = todays.length > 0 ? todays : substantialTopics;
    return [...base].sort((a, b) => (b.vol ?? 0) - (a.vol ?? 0));
  }, [substantialTopics]);

  const visibleSpotlightTopics = useMemo(() => {
    if (spotlightFilter === "today") return todaySpotlightTopics;
    if (spotlightFilter === "pushed") {
      return substantialTopics
        .filter((t) => t.coordination && t.coordination.score >= 28)
        .sort((a, b) => (b.coordination?.score || 0) - (a.coordination?.score || 0));
    }
    if (spotlightFilter === "organic") {
      return substantialTopics.filter((t) => !t.coordination || t.coordination.label === "Organic");
    }
    return substantialTopics;
  }, [spotlightFilter, todaySpotlightTopics, substantialTopics]);

  // Live backend search as the user types
  useEffect(() => {
    const q = searchTerm.trim();
    if (!q) {
      setRemoteMatches(null);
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
  }, [searchTerm]);

  // Close search dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (ev: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(ev.target as Node)) {
        setIsSearchFocused(false);
        setActiveDropdownIdx(-1);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Keyboard shortcut: "/" focuses search when on Research Desk
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName;
      const inEditable = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !inEditable) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredDropdownTopics = useMemo(() => {
    if (remoteMatches) return remoteMatches.slice(0, 8);
    const q = searchTerm.trim().toLowerCase().replace(/^#/, "");
    if (!q) return topics.slice(0, 8);
    return topics
      .filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.kw.some((k) => k.toLowerCase().includes(q)) ||
          t.cat.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [remoteMatches, searchTerm, topics]);

  useEffect(() => {
    setActiveDropdownIdx(-1);
  }, [filteredDropdownTopics.length, searchTerm]);

  const resolveDestinationTopic = (val: string): string => {
    const trimmed = val.trim();
    if (!trimmed) return topic?.id || topics[0]?.id || "";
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
    if (!target) {
      router.push("/trends");
      return;
    }
    setNavigatingTarget(target);
    setIsSearchFocused(false);
    router.push(`/trends?topic=${encodeURIComponent(target)}`);
  };

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSearchFocused && activeDropdownIdx >= 0 && filteredDropdownTopics[activeDropdownIdx]) {
      const picked = filteredDropdownTopics[activeDropdownIdx];
      setNavigatingTarget(picked.id);
      setIsSearchFocused(false);
      router.push(`/trends?topic=${encodeURIComponent(picked.id)}`);
      return;
    }
    navigateToSearch(searchTerm);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIsSearchFocused(true);
      if (filteredDropdownTopics.length > 0) {
        setActiveDropdownIdx((prev) => (prev + 1) % filteredDropdownTopics.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIsSearchFocused(true);
      if (filteredDropdownTopics.length > 0) {
        setActiveDropdownIdx((prev) => (prev <= 0 ? filteredDropdownTopics.length - 1 : prev - 1));
      }
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (isSearchFocused && activeDropdownIdx >= 0 && filteredDropdownTopics[activeDropdownIdx]) {
        const picked = filteredDropdownTopics[activeDropdownIdx];
        setNavigatingTarget(picked.id);
        setIsSearchFocused(false);
        router.push(`/trends?topic=${encodeURIComponent(picked.id)}`);
        return;
      }
      navigateToSearch(searchTerm);
    } else if (e.key === "Escape") {
      setIsSearchFocused(false);
      setActiveDropdownIdx(-1);
    }
  };

  const emotionBreakdown = useMemo(() => {
    const palette: Record<string, string> = {
      excitement: "#2F65D9",
      supportive: "#18794E",
      anxiety: "#D97706",
      sarcasm: "#7C3AED",
      against: "#C0362C",
      neutral: "#64748B",
    };
    const emo = (topic?.emo || {}) as Record<string, number>;
    const entries = Object.entries(emo)
      .filter(([, val]) => Number(val) > 0)
      .map(([k, v]) => ({
        key: k,
        label: k.charAt(0).toUpperCase() + k.slice(1),
        pct: Number(v),
        color: palette[k.toLowerCase()] || "#64748B",
      }));
    const total = entries.reduce((acc, e) => acc + e.pct, 0) || 1;
    return entries.map((e) => ({ ...e, widthPct: (e.pct / total) * 100 }));
  }, [topic]);

  const leadingEmotion = useMemo(() => {
    if (!topic) return "Not enough data";
    if (topic.emotionAvailable === false) return "Not enough data";
    const emo = (topic.emo || {}) as Record<string, number>;
    const keys = Object.keys(emo);
    if (keys.length === 0) return "Not enough data";
    const maxKey = keys.reduce((a, b) => (emo[a] > emo[b] ? a : b));
    return `${maxKey.charAt(0).toUpperCase() + maxKey.slice(1)} ${emo[maxKey] ?? 0}%`;
  }, [topic]);

  const platformMix = useMemo(() => {
    if (!topic || !topic.platformMix) return { X: 0, Reddit: 0, Telegram: 0, YouTube: 0 };
    return {
      X: Number(topic.platformMix.X ?? 0),
      Reddit: Number(topic.platformMix.Reddit ?? 0),
      Telegram: Number(topic.platformMix.Telegram ?? 0),
      YouTube: Number(topic.platformMix.YouTube ?? 0),
    };
  }, [topic]);

  const hasLowVolume = !topic || (topic.sampleSize ?? topic.vol ?? 0) < 10;
  const showGrowthMetric = Boolean(topic && topic.growthAvailable !== false && (topic.sampleSize ?? topic.vol ?? 0) >= 10);
  const sampleSizeCount = topic ? (topic.sampleSize ?? topic.vol ?? 0) : 0;
  const timeWindowText = topic?.timeWindowLabel || "Active window";
  const snapshotIsoDate = formatSnapshotIsoDate(topic?.lastSeenAt);

  const cycleToNextTrend = () => {
    if (rotatableTopics.length <= 1) return;
    const idx = rotatableTopics.findIndex((t) => t.id === topic?.id);
    const next = rotatableTopics[(idx + 1) % rotatableTopics.length];
    if (next) selectTopicManually(next.id);
  };

  const activeTopicIndex = useMemo(() => {
    if (!topic) return 0;
    const idx = topics.findIndex((t) => t.id === topic.id);
    return idx >= 0 ? idx : 0;
  }, [topics, topic]);

  const dWavePath = useMemo(
    () => seamlessWavePath(DESK_WAVE_CONTOURS[activeTopicIndex % DESK_WAVE_CONTOURS.length]),
    [activeTopicIndex]
  );
  const dWaveHarmonicPath = useMemo(
    () => seamlessWavePath(DESK_WAVE_HARMONICS[activeTopicIndex % DESK_WAVE_HARMONICS.length]),
    [activeTopicIndex]
  );

  return (
    <div className="min-h-dvh flex flex-col bg-gradient-to-b from-[#F8FAFE] via-[#F2F5FA] to-[#EBEEF5] dark:from-[#09090C] dark:via-[#0D0D10] dark:to-[#070709] text-[#111827] dark:text-zinc-100 overflow-x-clip">
      <NavBar
        activeTab="Overview"
        variant="research"
        rightSlot={
          <Link
            href="/trends"
            className="inline-flex items-center gap-1.5 bg-gradient-to-b from-white to-[#F7F9FD] dark:from-[#19191F] dark:to-[#121216] hover:from-white hover:to-[#F0F4FB] dark:hover:from-[#1D283E] dark:hover:to-[#151F31] border border-[#E4E7EC] dark:border-[#282830] hover:border-[#2F65D9]/55 dark:hover:border-[#5B8DF9]/60 px-3 py-1.5 rounded-lg text-[#2F65D9] dark:text-[#7AA4FF] text-[12px] font-semibold transition-all duration-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_3px_0_#E3E8F1,0_8px_16px_-8px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_8px_16px_-8px_rgba(0,0,0,0.5)] hover:-translate-y-px active:translate-y-px active:shadow-[inset_0_1px_0_#fff,0_1px_0_#E3E8F1] dark:active:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_1px_0_#050507]"
          >
            <span>Explore Reports</span>
            <span aria-hidden="true">→</span>
          </Link>
        }
      />

      <main className="relative flex-grow w-full overflow-x-clip">
        {/* Soft 3D Room Ambient Lighting Wash */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-x-0 top-0 h-[420px] z-0 opacity-75"
          style={{
            background:
              "radial-gradient(68% 58% at 22% 10%, rgba(47,101,217,0.08), transparent 70%), radial-gradient(52% 48% at 84% 6%, rgba(99,145,244,0.09), transparent 72%)",
          }}
        />
        {/* Seamless Animated Signal Wave in Background */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-x-0 top-[68px] sm:top-[74px] h-[175px] sm:h-[205px] z-0 overflow-hidden"
        >
          <div className="wave-flow-secondary w-[200%] h-full">
            <svg
              viewBox="0 0 2000 400"
              preserveAspectRatio="none"
              className="w-full h-full wave-harmonic"
            >
              <defs>
                <linearGradient id="deskWaveHarmonicFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--ap-brand)" stopOpacity="0.05" />
                  <stop offset="100%" stopColor="var(--ap-brand)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`${dWaveHarmonicPath} L2000,400 L0,400 Z`} fill="url(#deskWaveHarmonicFill)" />
              <path
                d={dWaveHarmonicPath}
                fill="none"
                stroke="var(--ap-brand)"
                strokeWidth="1.25"
                strokeOpacity="0.2"
                strokeDasharray="6 6"
              />
            </svg>
          </div>

          <div className="wave-flow-primary absolute inset-0 w-[200%] h-full">
            <svg
              id="wave"
              viewBox="0 0 2000 400"
              preserveAspectRatio="none"
              className="w-full h-full"
            >
              <defs>
                <linearGradient id="deskWaveFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--ap-brand)" stopOpacity="0.09" />
                  <stop offset="68%" stopColor="var(--ap-brand)" stopOpacity="0.03" />
                  <stop offset="100%" stopColor="var(--ap-brand)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`${dWavePath} L2000,400 L0,400 Z`} fill="url(#deskWaveFill)" />
              <path d={dWavePath} fill="none" stroke="var(--ap-brand)" strokeWidth="1.75" strokeOpacity="0.24" />
              <path
                d={dWavePath}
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

        <div className="relative z-10 mx-auto w-full max-w-[1300px] px-5 sm:px-8 pt-5 sm:pt-6 pb-10">
          {/* ── Compact Research Desk Header + Search ────────────── */}
          <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-5 pb-1">
          <div className="max-w-[680px]">
            <h1 className="font-bold text-[30px] sm:text-[32px] text-[#111827] dark:text-zinc-50 leading-[1.2] tracking-[-0.025em]">
              Listen to what{" "}
              <button
                type="button"
                id="heroCountry"
                onClick={cycleToNextTrend}
                title="Cycle featured topic"
                className="inline-block bg-gradient-to-b from-white to-[#F4F8FF] dark:from-[#1A2133] dark:to-[#141418] border border-[#2F65D9]/35 dark:border-[#5B8DF9]/45 hover:border-[#2F65D9] dark:hover:border-[#5B8DF9] text-[#2F65D9] dark:text-[#7AA4FF] px-2.5 py-0.5 rounded-lg shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_3px_0_#D1DFFA,0_10px_20px_-8px_rgba(47,101,217,0.32)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_3px_0_#0A152C,0_10px_22px_-8px_rgba(59,130,246,0.36)] transition-all duration-150 hover:-translate-y-0.5 active:translate-y-px active:shadow-[0_1px_0_#D1DFFA] cursor-pointer"
              >
                India
              </button>{" "}
              is posting right now
            </h1>
            <p className="mt-1.5 text-[14px] text-[#5B6472] dark:text-zinc-400 leading-relaxed">
              Cross-platform monitoring across X, Reddit, Telegram, and YouTube with cited source posts and sample metadata.
            </p>
          </div>

          <div ref={searchContainerRef} className="relative w-full lg:w-[440px] shrink-0">
            <form
              onSubmit={handleFormSubmit}
              className="flex items-center bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#15151A] dark:to-[#111115] border border-[#DCE2EC] dark:border-[#26262D] focus-within:border-[#2F65D9] dark:focus-within:border-[#5B8DF9] rounded-xl px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_3px_0_#E3E8F1,0_14px_28px_-14px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_14px_28px_-14px_rgba(0,0,0,0.58)] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_4px_0_rgba(47,101,217,0.12),0_18px_34px_-14px_rgba(47,101,217,0.2)] transition-all duration-200"
            >
              <label htmlFor="q" className="sr-only">
                Search live trend or keyword
              </label>
              <svg
                className="w-4 h-4 text-[#5B6472] dark:text-zinc-400 mr-2.5 shrink-0"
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
                ref={searchInputRef}
                id="q"
                type="text"
                role="combobox"
                aria-expanded={isSearchFocused}
                aria-controls="home-search-listbox"
                aria-activedescendant={activeDropdownIdx >= 0 ? `home-search-option-${activeDropdownIdx}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                placeholder={topic ? `Search topics` : "Search topics, hashtags, or posts..."}
                className="flex-grow bg-transparent outline-none! min-w-0 text-[14px] text-[#111827] dark:text-zinc-100 placeholder:text-[#5B6472]/70 dark:placeholder:text-zinc-400/70"
                value={searchTerm}
                onFocus={() => setIsSearchFocused(true)}
                onChange={(e) => {
                  setIsSearchFocused(true);
                  setSearchTerm(e.target.value);
                }}
                onKeyDown={handleInputKeyDown}
              />
              {searchTerm ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchTerm("");
                    searchInputRef.current?.focus();
                  }}
                  className="text-[#5B6472] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-white px-2 text-[14px] cursor-pointer"
                >
                  ×
                </button>
              ) : (
                !isSearchFocused && (
                  <kbd
                    aria-hidden="true"
                    className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 mr-2 text-[12px] font-mono text-[#5B6472] dark:text-zinc-400 bg-[#F4F5F7] dark:bg-[#1C1C23] border border-[#E4E7EC] dark:border-[#2A2A32] rounded"
                  >
                    /
                  </kbd>
                )
              )}
              <button
                type="submit"
                disabled={Boolean(navigatingTarget)}
                className="inline-flex items-center gap-1.5 bg-[#2F65D9] hover:bg-[#2554BA] disabled:opacity-75 px-3.5 py-1.5 rounded-lg font-semibold text-white text-[14px] whitespace-nowrap transition-all duration-150 hover:-translate-y-px active:translate-y-px cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_0_#1D48A8,0_8px_16px_-6px_rgba(47,101,217,0.4)] active:shadow-[0_1px_0_#1D48A8]"
              >
                {navigatingTarget ? (
                  <>
                    <svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                    </svg>
                    <span>Opening</span>
                  </>
                ) : (
                  "Explore"
                )}
              </button>
            </form>

            {isSearchFocused && (
              <div
                id="home-search-listbox"
                role="listbox"
                className="top-full right-0 left-0 z-50 absolute bg-white dark:bg-[#131317] shadow-lg dark:shadow-2xl mt-1.5 border border-[#E4E7EC] dark:border-[#26262D] rounded-lg w-full overflow-hidden"
              >
                <div className="flex justify-between items-center bg-[#F4F5F7] dark:bg-[#0D0D10] px-3.5 py-2 border-[#E4E7EC] dark:border-[#212127] border-b font-semibold text-[12px] text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.05em]">
                  <span className="inline-flex items-center gap-1.5">
                    {searchingRemote && (
                      <svg className="w-3 h-3 text-[#2F65D9] dark:text-[#5B8DF9] animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                        <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                      </svg>
                    )}
                    {searchingRemote ? "Searching..." : searchTerm.trim() ? "Matching topics" : "Tracked topics"}
                  </span>
                  <span className="tnum">{searchingRemote ? "..." : `${filteredDropdownTopics.length} results`}</span>
                </div>
                <div className="max-h-72 overflow-y-auto overscroll-contain divide-y divide-[#E4E7EC] dark:divide-[#1F2A3E]">
                  {searchingRemote && filteredDropdownTopics.length === 0 ? (
                    <div className="p-3.5 space-y-2.5">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="h-9 rounded-lg skeleton-shimmer" />
                      ))}
                    </div>
                  ) : filteredDropdownTopics.length > 0 ? (
                    filteredDropdownTopics.map((item, idx) => {
                      const highlighted = idx === activeDropdownIdx;
                      return (
                        <button
                          key={item.id}
                          id={`home-search-option-${idx}`}
                          type="button"
                          role="option"
                          aria-selected={highlighted}
                          onMouseEnter={() => setActiveDropdownIdx(idx)}
                          onClick={() => {
                            setNavigatingTarget(item.id);
                            setIsSearchFocused(false);
                            router.push(`/trends?topic=${encodeURIComponent(item.id)}`);
                          }}
                          className={`flex justify-between items-center px-3.5 py-2.5 w-full text-left transition-colors cursor-pointer ${
                            highlighted ? "bg-[#F4F5F7] dark:bg-[#1C1C24]" : "hover:bg-[#F9FAFB] dark:hover:bg-[#18181D]"
                          }`}
                        >
                          <div className="min-w-0 pr-3">
                            <p className={`font-semibold text-[14px] truncate ${highlighted ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#111827] dark:text-zinc-100"}`}>
                              {item.name}
                            </p>
                            <p className="text-[12px] text-[#5B6472] dark:text-zinc-400 truncate">
                              {item.cat} · {fmt(item.sampleSize ?? item.vol)} posts
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[12px] tnum">
                            <span
                              className={`font-semibold ${
                                item.growthAvailable === false
                                  ? "text-[#5B6472] dark:text-zinc-400"
                                  : item.growth >= 0
                                    ? "text-[#18794E] dark:text-emerald-400"
                                    : "text-[#C0362C] dark:text-rose-400"
                              }`}
                            >
                              {item.growthAvailable === false
                                ? "Not enough data"
                                : formatGrowthLabel(item.growth)}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigateToSearch(searchTerm)}
                      className="flex justify-between items-center hover:bg-[#F4F5F7] dark:hover:bg-[#18181D] px-3.5 py-3 w-full text-left transition-colors cursor-pointer"
                    >
                      <div>
                        <p className="font-semibold text-[#111827] dark:text-zinc-100 text-[14px]">Search posts for &ldquo;{searchTerm}&rdquo;</p>
                        <p className="text-[12px] text-[#5B6472] dark:text-zinc-400">Query collected X, Reddit, Telegram &amp; YouTube posts</p>
                      </div>
                      <span className="font-semibold text-[#2F65D9] dark:text-[#7AA4FF] text-[12px]">Search →</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Floating 3D trend tabs */}
            {quickTopicShortcuts.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {quickTopicShortcuts.map((item, idx) => {
                  const active = topic?.id === item.id;
                  const driftClass =
                    idx % 3 === 0 ? "desk-float-a" : idx % 3 === 1 ? "desk-float-b" : "desk-float-c";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setHoveredChipId(item.id)}
                      onMouseLeave={() => setHoveredChipId(null)}
                      onClick={() => selectTopicManually(item.id)}
                      style={{ animationDelay: `${-(idx * 1.35)}s` }}
                      className={`${driftClass} px-3 py-1.5 rounded-xl border text-[12px] font-semibold cursor-pointer ${
                        active
                          ? "bg-gradient-to-b from-[#3B73EC] to-[#2756C5] border-[#2654C2] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_3px_0_#1A409A,0_14px_24px_-8px_rgba(47,101,217,0.48)]"
                          : "bg-gradient-to-b from-white to-[#F6F8FC] dark:from-[#16161B] dark:to-[#111115] border-[#DDE3EE] dark:border-[#26262D] hover:border-[#2F65D9]/65 dark:hover:border-[#5B8DF9]/65 text-[#111827] dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_3px_0_#DCE2EC,0_12px_20px_-10px_rgba(15,23,42,0.2)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_12px_20px_-10px_rgba(0,0,0,0.55)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Explicit Error Banner if DB is unreachable */}
        {loadError && (
          <div
            role="status"
            className="mt-4 bg-white dark:bg-[#131317] border border-[#E4E7EC] dark:border-[#26262D] rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[14px]"
          >
            <p className="text-[#5B6472] dark:text-zinc-300">
              Live database snapshot could not be reached. Displaying fallback sample topics.
            </p>
            <button
              type="button"
              onClick={loadTrends}
              className="px-3 py-1 rounded-lg border border-[#E4E7EC] dark:border-[#2B2B33] hover:border-[#2F65D9] dark:hover:border-[#5B8DF9] text-[#2F65D9] dark:text-[#7AA4FF] text-[12px] font-semibold cursor-pointer transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {/* ── Main Research Desk Grid: Featured Brief (Left) + Today's Spotlight (Right) ── */}
        <div
          onMouseEnter={() => setDeskHovered(true)}
          onMouseLeave={() => setDeskHovered(false)}
          className="mt-5 grid grid-cols-1 lg:grid-cols-[1.72fr_1fr] gap-7 items-stretch"
          style={{ perspective: "1500px" }}
        >
          {/* LEFT COLUMN: FEATURED BRIEF */}
          <section
            ref={briefRef}
            onPointerMove={(e) => updateTilt(briefRef.current, e, setBriefTilt)}
            onPointerLeave={() => setBriefTilt({ rx: 0, ry: 0 })}
            aria-label="Featured brief"
            className="desk-slab-3d bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#24242B] overflow-hidden transition-transform duration-300 ease-out will-change-transform flex flex-col lg:h-full"
            style={{
              transform: `rotateX(${briefTilt.rx}deg) rotateY(${briefTilt.ry}deg)`,
              transformStyle: "preserve-3d",
            }}
          >
            {/* Header & Primary Research Insight */}
            <div
              className="p-7 sm:p-8 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-5"
              style={{ transform: "translateZ(10px)" }}
            >
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400 mb-2.5">
                  Featured Brief
                </p>
                {loadingInitial && !topic ? (
                  <div className="space-y-3">
                    <div className="h-7 w-72 rounded-lg skeleton-shimmer" />
                    <div className="h-4 w-full rounded-lg skeleton-shimmer" />
                    <div className="h-4 w-5/6 rounded-lg skeleton-shimmer" />
                  </div>
                ) : topic ? (
                  <>
                    <h2 className="font-bold text-[22px] sm:text-[24px] text-[#111827] dark:text-zinc-100 leading-[1.3] tracking-[-0.02em] flex flex-wrap items-center gap-2">
                      <span>Why is</span>
                      <span
                        className="inline-block bg-gradient-to-b from-[#3B73EC] to-[#2655C2] text-white px-3 py-0.5 text-[21px] sm:text-[22px] font-semibold shadow-[0_6px_14px_-6px_rgba(47,101,217,0.45)]"
                        style={{ clipPath: "polygon(8px 0, 100% 0, calc(100% - 8px) 100%, 0 100%)" }}
                      >
                        {topic.label}
                      </span>
                      <span>trending?</span>
                    </h2>
                    <div className="mt-4 max-w-[66ch]">
                      <p
                        className={`text-[15px] sm:text-[15.5px] text-[#1F2937] dark:text-zinc-300 leading-[1.68] ${
                          descExpanded ? "" : "line-clamp-3"
                        }`}
                      >
                        {topic.desc}
                      </p>
                      {(topic.desc || "").trim().length > 180 && (
                        <button
                          type="button"
                          onClick={() => setDescExpanded((prev) => !prev)}
                          aria-expanded={descExpanded}
                          className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] hover:text-[#1E4BB8] dark:hover:text-blue-300 transition-colors cursor-pointer"
                        >
                          {descExpanded ? "Show less" : "Show more"}
                        </button>
                      )}
                    </div>
                    {topic.coordination && (
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <CoordinationInlineBadge coordination={topic.coordination} showType />
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[14px] text-[#6B7280] dark:text-zinc-400">No tracked topics available yet.</p>
                )}
              </div>

              {topic && (
                <Link
                  href={`/trends?topic=${encodeURIComponent(topic.id)}&snapshot=${snapshotIsoDate}`}
                  className="group shrink-0 inline-flex items-center gap-1.5 bg-gradient-to-b from-white to-[#F7F9FD] dark:from-[#1B1B22] dark:to-[#131317] hover:from-white hover:to-[#F0F4FB] dark:hover:from-[#202D45] dark:hover:to-[#18181D] border border-[#DCE2EC] dark:border-[#2A2A32] hover:border-[#2F65D9] dark:hover:border-[#5B8DF9] px-3.5 py-2 rounded-lg font-semibold text-[#2F65D9] dark:text-[#7AA4FF] text-[13.5px] ui-chip-interactive shadow-[inset_0_1px_0_#fff,0_3px_0_#E3E8F1,0_10px_18px_-10px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_3px_0_#050507,0_10px_18px_-10px_rgba(0,0,0,0.55)] hover:-translate-y-px active:translate-y-px active:shadow-[0_1px_0_#E3E8F1] dark:active:shadow-[0_1px_0_#050507]"
                >
                  <span>Open Full Report</span>
                  <span aria-hidden="true" className="inline-block transition-transform duration-150 group-hover:translate-x-0.5">→</span>
                </Link>
              )}
            </div>

            {/* Quiet Source Mix & Geographic Coverage */}
            {topic && (() => {
              const sourceEntries = [
                {
                  id: "x",
                  label: "X",
                  pct: platformMix.X,
                  barStyle: "var(--chart-x-stroke)",
                },
                {
                  id: "reddit",
                  label: "Reddit",
                  pct: platformMix.Reddit,
                  barStyle: "light-dark(#D97742, #E0824E)",
                },
                {
                  id: "telegram",
                  label: "Telegram",
                  pct: platformMix.Telegram,
                  barStyle: "var(--ap-brand)",
                },
                {
                  id: "youtube",
                  label: "YouTube",
                  pct: platformMix.YouTube,
                  barStyle: "light-dark(#C94A4A, #DC6868)",
                },
              ] as const;

              const sampleContextNote = hasLowVolume
                ? null
                : platformMix.YouTube >= 60
                  ? "YouTube share reflects multiple comments & captions collected per matched video."
                  : platformMix.Reddit >= 60
                    ? "Conversation is primarily concentrated across Reddit community threads."
                    : platformMix.Telegram >= 60
                      ? "Driven primarily by public Telegram channel dispatches in this window."
                      : platformMix.X === 0
                        ? "Reflects open Reddit, Telegram & YouTube feeds (public X lookup capped)."
                        : null;

              return (
                <div className="px-7 sm:px-8 py-4 bg-[#FAFBFD] dark:bg-[#0D0D11] border-y border-[#EEF0F4] dark:border-[#202026]">
                  <div className="flex flex-wrap items-center justify-between gap-2.5 mb-2.5">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                        Source mix
                      </span>
                      <span className="text-[#CBD5E1] dark:text-zinc-700" aria-hidden="true">·</span>
                      {hasLowVolume ? (
                        <span className="text-[11.5px] text-[#6B7280] dark:text-zinc-400 font-medium tnum">
                          Low sample (n = {sampleSizeCount})
                        </span>
                      ) : (
                        <span className="text-[11.5px] text-[#838C9B] dark:text-zinc-400 tnum">
                          {fmt(sampleSizeCount)} collected items
                        </span>
                      )}
                    </div>

                    {Array.isArray(topic.hubs) && topic.hubs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#838C9B] dark:text-zinc-500 mr-0.5">
                          Regions
                        </span>
                        {topic.hubs.slice(0, 2).map((hub) => (
                          <Link
                            key={hub}
                            href={`/trends?topic=${encodeURIComponent(topic.id)}&region=${encodeURIComponent(hub)}`}
                            className="bg-white dark:bg-[#16161B] border border-[#E4E7EC] dark:border-[#282830] hover:border-[#2F65D9] dark:hover:border-[#5B8DF9] text-[#374151] dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] rounded-md px-2 py-0.5 font-medium transition-colors"
                          >
                            {hub}
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>

                  {!hasLowVolume && (
                    <>
                      {/* Quiet Full-Width Proportion Bar */}
                      <div
                        className="w-full h-[5px] rounded-full bg-[#E6EAF2] dark:bg-[#191920] overflow-hidden flex gap-[2px]"
                        aria-hidden="true"
                      >
                        {sourceEntries.map((src) =>
                          src.pct > 0 ? (
                            <div
                              key={src.id}
                              className="h-full first:rounded-l-full last:rounded-r-full transition-[width] duration-300"
                              style={{ width: `${src.pct}%`, backgroundColor: src.barStyle }}
                              title={`${src.label}: ${src.pct}%`}
                            />
                          ) : null
                        )}
                      </div>

                      {/* Quiet Inline Editorial Ledger (Zero Card Clutter) */}
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[12px] tnum">
                        {sourceEntries.map((src) => {
                          const active = src.pct > 0;
                          return (
                            <span
                              key={src.id}
                              className={`inline-flex items-center gap-1.5 ${
                                active ? "text-[#374151] dark:text-zinc-300" : "text-[#9CA3AF] dark:text-zinc-500"
                              }`}
                            >
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${active ? "" : "opacity-30"}`}
                                style={{ backgroundColor: src.barStyle }}
                                aria-hidden="true"
                              />
                              <span className="font-medium">{src.label}</span>
                              <span className={active ? "font-semibold text-[#111827] dark:text-zinc-100" : "font-normal"}>
                                {src.pct}%
                              </span>
                            </span>
                          );
                        })}
                      </div>

                      {sampleContextNote && (
                        <p className="mt-2 text-[11px] text-[#6B7280] dark:text-zinc-400 leading-snug">
                          {sampleContextNote}
                        </p>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            {/* Quoted Evidence Posts — Lifted 3D Floating Cards */}
            <div className="p-7 sm:p-8 flex-1" style={{ transform: "translateZ(14px)" }}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                  Quoted evidence posts
                </p>
                {topic && (
                  <span className="text-[11.5px] text-[#838C9B] dark:text-zinc-400 tnum">
                    {fmt(sampleSizeCount)} posts · {timeWindowText}
                  </span>
                )}
              </div>

              {loadingInitial && !topic ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-40 rounded-xl skeleton-shimmer" />
                  ))}
                </div>
              ) : topic && topic.posts.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                  {topic.posts.slice(0, 3).map((p, i) => (
                    <article
                      key={`${topic.id}-post-${i}`}
                      style={{ animationDelay: `${-(i * 1.7)}s` }}
                      className="desk-float-card rounded-xl border border-[#E2E7F0] dark:border-[#26262D] hover:border-[#2F65D9]/55 dark:hover:border-[#5B8DF9]/60 bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#18181D] dark:to-[#121216] hover:to-white dark:hover:to-[#16161B] p-5 flex flex-col justify-between shadow-[inset_0_1px_0_#fff,0_3px_0_#E5EAF3,0_14px_26px_-14px_rgba(15,23,42,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_3px_0_#050507,0_16px_28px_-14px_rgba(0,0,0,0.65)] hover:shadow-[inset_0_1px_0_#fff,0_5px_0_#DCE3EF,0_20px_34px_-14px_rgba(47,101,217,0.18)] dark:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_5px_0_#040406,0_20px_34px_-14px_rgba(59,130,246,0.24)]"
                    >
                      <p className="text-[14px] sm:text-[14.5px] text-[#111827] dark:text-zinc-100 font-medium leading-[1.6] line-clamp-4">
                        &ldquo;{String(p.t || "").replace(/^["“]+|["”]+$/g, "")}&rdquo;
                      </p>

                      <div className="mt-4 pt-3 border-t border-[#F0F2F5] dark:border-[#212127] flex items-center justify-between gap-2 text-[11.5px] text-[#6B7280] dark:text-zinc-400">
                        <div className="inline-flex items-center gap-1.5 min-w-0">
                          <PlatformIcon platform={p.tag || p.src} size="xs" shape="rounded" customBg={p.c} />
                          <span className="truncate font-medium text-[#4B5563] dark:text-zinc-300">
                            {p.author || p.src}
                          </span>
                          <span aria-hidden="true" className="text-[#CBD5E1] dark:text-zinc-600">·</span>
                          <span className="shrink-0 text-[#838C9B] dark:text-zinc-400">{p.ago}</span>
                        </div>
                        {p.url && (
                          <a
                            href={p.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-[#2F65D9] dark:text-[#7AA4FF] hover:underline shrink-0"
                          >
                            Source ↗
                          </a>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-[#EAECEF] dark:border-[#24242B] bg-[#FAFBFD] dark:bg-[#0E0E12] p-6 text-[14px] text-[#6B7280] dark:text-zinc-400">
                  Not enough data — no collected evidence posts yet for this topic.
                </div>
              )}
            </div>

            {/* Headline Figures — Sculpted 3D Metric Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 p-5 sm:p-6 border-t border-[#EEF0F4] dark:border-[#202026] bg-[#F4F6FB]/85 dark:bg-[#0B0B0E]/90">
              <div className="desk-tile-3d rounded-xl border border-[#E3E8F1] dark:border-[#24242B] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Mentions</p>
                <p className="mt-2 text-[22px] font-bold text-[#111827] dark:text-zinc-100 tnum tracking-tight">
                  {loadingInitial && !topic ? "—" : fmt(topic?.vol || 0)}
                </p>
                <p
                  title={topic ? `${fmt(sampleSizeCount)} posts sampled · ${timeWindowText}` : ""}
                  className="mt-1.5 text-[11.5px] text-[#838C9B] dark:text-zinc-400 tnum truncate"
                >
                  {topic ? `${fmt(sampleSizeCount)} posts · ${timeWindowText}` : "—"}
                </p>
              </div>

              <div className="desk-tile-3d rounded-xl border border-[#E3E8F1] dark:border-[#24242B] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Reach</p>
                <p className="mt-2 text-[22px] font-bold text-[#111827] dark:text-zinc-100 tnum tracking-tight">
                  {loadingInitial && !topic ? "—" : hasLowVolume ? "—" : fmt(topic?.reach || 0)}
                </p>
                <p
                  title={topic ? (topic.uniqueAuthors ? `${fmt(topic.uniqueAuthors)} authors · ${timeWindowText}` : `Estimated · ${timeWindowText}`) : ""}
                  className="mt-1.5 text-[11.5px] text-[#838C9B] dark:text-zinc-400 tnum truncate"
                >
                  {topic
                    ? topic.uniqueAuthors
                      ? `${fmt(topic.uniqueAuthors)} authors · ${timeWindowText}`
                      : `Estimated · ${timeWindowText}`
                    : "—"}
                </p>
              </div>

              <div className="desk-tile-3d rounded-xl border border-[#E3E8F1] dark:border-[#24242B] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Growth</p>
                <p
                  className={`mt-2 text-[22px] font-bold tnum tracking-tight ${
                    loadingInitial && !topic
                      ? "text-[#111827] dark:text-zinc-100"
                      : !showGrowthMetric
                        ? "text-[14px] font-medium text-[#6B7280] dark:text-zinc-400 py-1.5"
                        : topic!.growth >= 0
                          ? "text-[#18794E] dark:text-emerald-400"
                          : "text-[#C0362C] dark:text-rose-400"
                  }`}
                >
                  {loadingInitial && !topic
                    ? "—"
                    : !showGrowthMetric
                      ? "Too early to tell"
                      : formatGrowthLabel(topic!.growth)}
                </p>
                <p
                  title={topic ? `${topic.snapshotCount ?? 1} check-ins · ${timeWindowText}` : ""}
                  className="mt-1.5 text-[11.5px] text-[#838C9B] dark:text-zinc-400 tnum truncate"
                >
                  {topic ? `${topic.snapshotCount ?? 1} updates · ${timeWindowText}` : "—"}
                </p>
              </div>

              <div className="desk-tile-3d rounded-xl border border-[#E3E8F1] dark:border-[#24242B] bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#16161B] dark:to-[#111115] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[#6B7280] dark:text-zinc-400">Main Mood</p>
                <p
                  className={`mt-2 tnum tracking-tight ${
                    leadingEmotion === "Not enough data"
                      ? "text-[14px] font-medium text-[#6B7280] dark:text-zinc-400 py-1.5"
                      : "text-[22px] font-bold text-[#111827] dark:text-zinc-100"
                  }`}
                >
                  {loadingInitial && !topic ? "—" : leadingEmotion}
                </p>
                {emotionBreakdown.length > 0 && leadingEmotion !== "Not enough data" ? (
                  <div className="mt-2.5 flex h-1.5 w-full rounded bg-[#E4E7EC] dark:bg-[#202027] overflow-hidden" aria-label="Inferred emotion distribution">
                    {emotionBreakdown.map((seg) => (
                      <span
                        key={seg.key}
                        title={`${seg.label}: ${seg.pct}% (inferred)`}
                        className="h-full"
                        style={{ width: `${seg.widthPct}%`, backgroundColor: seg.color }}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11.5px] text-[#838C9B] dark:text-zinc-400">{sampleSizeCount} posts sampled</p>
                )}
              </div>
            </div>

            {/* Quiet Methodology Note */}
            <div className="px-7 sm:px-8 py-3.5 border-t border-[#EEF0F4] dark:border-[#202026] bg-[#FAFBFD] dark:bg-[#0E0E12]">
              <p className="text-[11.5px] text-[#6B7280] dark:text-zinc-400 leading-relaxed">
                Based on public X, Reddit, Telegram, and YouTube posts matching each topic. Mood and audience insights are estimated from post context.
              </p>
            </div>
          </section>

          {/* RIGHT PANE: TODAY'S SPOTLIGHT (CALM & SCANNABLE 3D SLAB) */}
          <aside
            ref={spotlightRef}
            onPointerMove={(e) => updateTilt(spotlightRef.current, e, setSpotlightTilt)}
            onPointerLeave={() => setSpotlightTilt({ rx: 0, ry: 0 })}
            aria-label="Today's spotlight breaking topics"
            className="desk-slab-3d bg-white dark:bg-[#121216] rounded-2xl border border-[#DFE4EE] dark:border-[#24242B] overflow-hidden transition-transform duration-300 ease-out will-change-transform flex flex-col lg:h-full"
            style={{
              transform: `rotateX(${spotlightTilt.rx}deg) rotateY(${spotlightTilt.ry}deg)`,
              transformStyle: "preserve-3d",
            }}
          >
            <div className="px-6 py-5 border-b border-[#EEF0F4] dark:border-[#202026] flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6B7280] dark:text-zinc-400">
                  Today&apos;s Spotlight
                </p>
                <h2 className="text-[15.5px] font-bold text-[#111827] dark:text-zinc-100 mt-1">
                  Tracked topics ({visibleSpotlightTopics.length})
                </h2>
              </div>

              <div className="inline-flex bg-[#EEF1F6] dark:bg-[#0B0B0E] border border-[#DCE2EC] dark:border-[#232329] rounded-lg p-0.5 text-[11.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)]">
                {(
                  [
                    { key: "today", label: "Today" },
                    { key: "all", label: "All" },
                    { key: "pushed", label: "Pushed" },
                    { key: "organic", label: "Organic" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setSpotlightFilter(opt.key)}
                    className={`px-2 py-1 rounded-md font-medium cursor-pointer transition-all ${
                      spotlightFilter === opt.key
                        ? "bg-white dark:bg-[#1B1B22] text-[#111827] dark:text-zinc-100 shadow-[inset_0_1px_0_#fff,0_1.5px_0_#DCE2EC,0_3px_8px_-3px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1.5px_0_#050507]"
                        : "text-[#6B7280] dark:text-zinc-400 hover:text-[#111827] dark:hover:text-zinc-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {loadingInitial && visibleSpotlightTopics.length === 0 ? (
              <div className="p-6 space-y-4 flex-1">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-20 rounded-xl skeleton-shimmer" />
                ))}
              </div>
            ) : visibleSpotlightTopics.length === 0 ? (
              <div className="p-7 text-[14px] text-[#6B7280] dark:text-zinc-400 flex-1">
                No breaking topics recorded for today yet. Switch to &ldquo;All&rdquo; to inspect recent archived briefings.
              </div>
            ) : (
              <>
                <div className="px-6 py-1.5 bg-[#FAFBFD] dark:bg-[#0E0E12] border-b border-[#EEF0F4] dark:border-[#202026] flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.07em] text-[#8E96A4] dark:text-zinc-500">
                  <span>Topic</span>
                  <span>Post growth</span>
                </div>
                <div className="relative flex-1 min-h-[360px]">
                  <div className="max-h-[560px] lg:max-h-none lg:absolute lg:inset-0 overflow-y-auto overscroll-contain divide-y divide-[#F0F2F5] dark:divide-[#1D273B]">
                {visibleSpotlightTopics.map((item, idx) => {
                  const isSelected = topic?.id === item.id;
                  const leadPost = item.posts?.[0];
                  const itemSample = item.sampleSize ?? item.vol ?? 0;
                  const hasItemGrowth = item.growthAvailable !== false && itemSample >= 10;

                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => selectTopicManually(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectTopicManually(item.id);
                        }
                      }}
                      className={`group relative px-6 py-[18px] transition-colors duration-150 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2F65D9]/45 ${
                        isSelected
                          ? "bg-[#F5F8FF]/75 dark:bg-[#191F2E]"
                          : "hover:bg-[#FAFBFD] dark:hover:bg-[#16161B]"
                      }`}
                    >
                      {isSelected && (
                        <span aria-hidden="true" className="absolute inset-y-3.5 left-0 w-[3px] rounded-r bg-[#2F65D9] dark:bg-[#5B8DF9]" />
                      )}

                      <div className="flex items-baseline justify-between gap-3">
                        <div className="flex items-baseline gap-2.5 min-w-0">
                          <span className="text-[11px] font-medium text-[#9CA3AF] dark:text-zinc-500 tnum w-4 shrink-0">
                            {idx + 1}
                          </span>
                          <span
                            className={`font-semibold text-[14.5px] truncate transition-colors ${
                              isSelected ? "text-[#2F65D9] dark:text-[#7AA4FF]" : "text-[#111827] dark:text-zinc-100 group-hover:text-[#2F65D9] dark:group-hover:text-[#7AA4FF]"
                            }`}
                          >
                            {item.label}
                          </span>
                        </div>

                        <span
                          title={
                            hasItemGrowth
                              ? `Post volume growth vs earlier window: ${formatGrowthLabel(item.growth)}`
                              : "Too early to calculate growth"
                          }
                          className={`inline-flex items-center text-[11.5px] font-semibold tnum shrink-0 ${
                            !hasItemGrowth
                              ? "text-[#9CA3AF] dark:text-zinc-500 font-normal"
                              : item.growth >= 0
                                ? "text-[#15803D] dark:text-emerald-400/90"
                                : "text-[#B91C1C]/85 dark:text-rose-400/85"
                          }`}
                        >
                          {!hasItemGrowth ? "—" : formatGrowthLabel(item.growth)}
                        </span>
                      </div>

                      {(item.desc || leadPost?.t) && (
                        <p className="mt-1 pl-[26px] text-[12.5px] text-[#6B7280] dark:text-zinc-400 leading-snug line-clamp-1">
                          {item.desc || leadPost?.t}
                        </p>
                      )}

                      <div className="mt-2 pl-[26px] flex items-center justify-between gap-2 text-[11px] text-[#8E96A4] dark:text-zinc-500 tnum">
                        <div className="flex items-center gap-2 min-w-0 flex-wrap">
                          <span className="whitespace-nowrap">
                            {fmt(itemSample)} posts · {item.timeWindowLabel || "Active"}
                          </span>
                          {item.coordination && item.coordination.label !== "Organic" && (
                            <CoordinationInlineBadge coordination={item.coordination} compact />
                          )}
                        </div>
                        <Link
                          href={`/trends?topic=${encodeURIComponent(item.id)}&snapshot=${formatSnapshotIsoDate(item.lastSeenAt)}`}
                          onClick={(e) => e.stopPropagation()}
                          className={`shrink-0 font-medium transition-opacity duration-150 ${
                            isSelected
                              ? "text-[#2F65D9] dark:text-[#7AA4FF] opacity-100"
                              : "text-[#4B5563] dark:text-zinc-400 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] opacity-0 group-hover:opacity-100 focus:opacity-100"
                          }`}
                        >
                          Report →
                        </Link>
                      </div>
                    </div>
                  );
                })}
                </div>
                </div>
              </>
            )}
          </aside>
        </div>

        <footer className="flex justify-center mt-8">
          <div className="bg-white dark:bg-[#131317] border border-[#E4E7EC] dark:border-[#25252C] rounded-lg px-4 py-1.5 font-medium text-[#475569] dark:text-zinc-400 text-[12px] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_0_rgba(203,213,225,0.55),0_8px_18px_-8px_rgba(15,23,42,0.12)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_2px_0_#050507,0_8px_18px_-8px_rgba(0,0,0,0.55)]">
            Aperture · India Social Telemetry
          </div>
        </footer>
        </div>
      </main>
    </div>
  );
}

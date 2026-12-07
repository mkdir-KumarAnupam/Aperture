"use client";

import type { LiveTrendSummary } from "@/lib/trends-service";

/**
 * Skeleton loading layout matching the Trends briefing header, sidebar,
 * volume chart, demographics bookmarks, and regional map cards.
 */
export function TrendSkeleton({
  queryLabel,
  allTopics = [],
  onExploreBack,
  onSelectTopic,
}: {
  queryLabel?: string | null;
  allTopics?: LiveTrendSummary[];
  onExploreBack: () => void;
  onSelectTopic: (id: string) => void;
}) {
  const hasRealSidebar = allTopics.some((t) => t.isRealData);

  return (
    <div aria-busy="true" aria-live="polite" className="fadein">
      {/* Header Skeleton */}
      <header className="max-w-[720px]">
        <button
          onClick={onExploreBack}
          className="explore-link inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F8FAFD]/90 dark:bg-[#141419]/90 hover:bg-[#FFFFFF] dark:hover:bg-[#1C1C24] border border-[#D8DFEC] dark:border-[#282830] hover:border-[#2F65D9]/45 dark:hover:border-[#4F86F7]/60 text-xs font-semibold text-gray-700 dark:text-zinc-200 hover:text-[#2F65D9] dark:hover:text-[#7AA4FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1.5px_0_#CFD8E6] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1.5px_0_#050507] transition-all duration-200 w-fit mb-2 cursor-pointer"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
          Explore
        </button>

        <div className="flex items-center gap-2 mt-4 mb-4 text-xs font-medium text-[#5B6472] dark:text-zinc-400">
          <svg className="w-3.5 h-3.5 animate-spin text-[#2F65D9] dark:text-[#5B8DF9]" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
          </svg>
          <span>{queryLabel ? `Loading “${queryLabel}”` : "Loading trend"}</span>
        </div>

        <div className="h-11 sm:h-12 w-72 sm:w-[440px] max-w-full rounded-xl skeleton-shimmer mb-4" />
        <div className="space-y-2.5">
          <div className="h-4 w-full max-w-[600px] rounded-md skeleton-shimmer" />
          <div className="h-4 w-4/5 max-w-[460px] rounded-md skeleton-shimmer" />
        </div>
      </header>

      {/* Split Layout Skeleton */}
      <div className="flex flex-col lg:flex-row gap-16 mt-14">
        {/* Left Sidebar */}
        <aside className="w-full lg:w-[260px] shrink-0 order-2 lg:order-1">
          <div className="lg:sticky lg:top-24 space-y-6">
            {/* At A Glance Skeleton */}
            <div className="trends-paper-card-3d rounded-2xl p-5 w-full">
              <div className="flex items-center justify-between pb-3.5 mb-3.5 border-b border-[#E6EAF2] dark:border-[#212127]">
                <span className="text-[11px] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.15em]">
                  At A Glance
                </span>
                <div className="h-3 w-20 rounded skeleton-shimmer" />
              </div>

              <div className="space-y-3.5 mb-5">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex justify-between items-center">
                    <div className="h-3.5 w-16 rounded skeleton-shimmer" />
                    <div className="h-4 w-14 rounded skeleton-shimmer" />
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-[#E6EAF2] dark:border-[#212127]">
                <div className="flex justify-between items-center mb-3">
                  <div className="h-3 w-24 rounded skeleton-shimmer" />
                  <div className="h-3 w-16 rounded skeleton-shimmer" />
                </div>
                <div className="h-2 w-full rounded-full skeleton-shimmer mb-3" />
                <div className="space-y-2.5">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex justify-between items-center">
                      <div className="h-3 w-20 rounded skeleton-shimmer" />
                      <div className="h-3 w-8 rounded skeleton-shimmer" />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Tracked Trends list (interactive if already fetched, skeleton otherwise) */}
            <div className="trends-paper-card-3d rounded-2xl p-5 w-full">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#E6EAF2] dark:border-[#212127]">
                <span className="text-[11px] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.15em]">
                  Tracked Trends
                </span>
                <span className="text-[10px] font-medium text-gray-500 dark:text-zinc-400">
                  {hasRealSidebar ? `${Math.min(8, allTopics.length)} shown` : "Loading"}
                </span>
              </div>
              {hasRealSidebar ? (
                <div className="space-y-1.5">
                  {allTopics.slice(0, 6).map((t) => (
                    <button
                      key={t.id}
                      onClick={() => onSelectTopic(t.id)}
                      className="w-full flex items-center justify-between py-2 px-2.5 rounded-lg hover:bg-[#F4F6FA] dark:hover:bg-[#18181D] text-left transition-colors cursor-pointer"
                    >
                      <span className="text-[12px] font-semibold text-gray-700 dark:text-zinc-200 truncate pr-2">{t.name}</span>
                      <span className="text-[10px] font-bold text-gray-400 dark:text-zinc-400 tnum shrink-0">{t.vol}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-3">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="flex items-center justify-between py-1.5">
                      <div className="space-y-1.5">
                        <div className="h-3.5 w-28 rounded skeleton-shimmer" />
                        <div className="h-2.5 w-16 rounded skeleton-shimmer" />
                      </div>
                      <div className="h-3 w-12 rounded skeleton-shimmer" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Right Article Skeleton */}
        <article className="flex-grow w-full order-1 lg:order-2 min-w-0 research-paper-stack">
          <div aria-hidden="true" className="research-paper-underlay-2 no-print" />
          <div aria-hidden="true" className="research-paper-underlay-1 no-print" />
          <div className="relative z-10 w-full timeline research-paper-sheet space-y-12">
          {/* 01 Volume Over Time Skeleton */}
          <section>
            <div className="flex items-center gap-3 mb-3">
              <span className="marker">§1</span>
              <div className="h-5 w-44 rounded-md skeleton-shimmer" />
            </div>
            <div className="h-3.5 w-72 max-w-full rounded skeleton-shimmer mb-5" />
            <div className="trends-plate-3d rounded-2xl p-6">
              <div className="flex items-center justify-between mb-6">
                <div className="flex gap-2">
                  <div className="h-6 w-20 rounded-full skeleton-shimmer" />
                  <div className="h-6 w-24 rounded-full skeleton-shimmer" />
                </div>
                <div className="h-6 w-28 rounded-md skeleton-shimmer" />
              </div>
              <div className="relative h-[260px] rounded-xl bg-[#F4F6FA]/70 dark:bg-[#0E0E12] border border-[#DCE2EC]/80 dark:border-[#232329] overflow-hidden flex items-end px-4 pb-6">
                <svg viewBox="0 0 800 200" preserveAspectRatio="none" className="w-full h-40 opacity-55">
                  <path
                    d="M0,165 C120,140 200,70 320,95 C440,120 520,35 660,65 C720,78 760,55 800,40 L800,200 L0,200 Z"
                    fill="rgba(79,134,247,0.12)"
                  />
                  <path
                    d="M0,165 C120,140 200,70 320,95 C440,120 520,35 660,65 C720,78 760,55 800,40"
                    fill="none"
                    stroke="var(--ap-brand)"
                    strokeWidth="3"
                    strokeDasharray="6 6"
                  />
                </svg>
              </div>
            </div>
          </section>

          {/* 02 Demographics & Cohorts Bookmark Skeleton */}
          <section>
            <div className="flex items-center gap-3 mb-3">
              <span className="marker">§2</span>
              <div className="h-5 w-36 rounded-md skeleton-shimmer" />
            </div>
            <div className="h-3.5 w-80 max-w-full rounded skeleton-shimmer mb-5" />
            <div className="relative flex flex-col md:flex-row">
              <div className="flex-1 trends-plate-3d rounded-2xl p-6 grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="space-y-4">
                  <div className="h-3 w-32 rounded skeleton-shimmer" />
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="space-y-1.5">
                      <div className="flex justify-between">
                        <div className="h-3 w-12 rounded skeleton-shimmer" />
                        <div className="h-3 w-8 rounded skeleton-shimmer" />
                      </div>
                      <div className="h-2 w-full rounded-full skeleton-shimmer" />
                    </div>
                  ))}
                </div>
                <div className="flex flex-col items-center justify-center gap-4">
                  <div className="w-32 h-32 rounded-full border-[14px] border-[#E6EAF2] dark:border-[#232329] skeleton-shimmer" />
                  <div className="grid grid-cols-2 gap-2 w-full max-w-[220px]">
                    <div className="h-6 rounded-full skeleton-shimmer" />
                    <div className="h-6 rounded-full skeleton-shimmer" />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 04 Regional Map Skeleton */}
          <section>
            <div className="flex items-center gap-3 mb-3">
              <span className="marker">§4</span>
              <div className="h-5 w-44 rounded-md skeleton-shimmer" />
            </div>
            <div className="trends-plate-3d rounded-2xl p-6">
              <div className="h-[340px] rounded-xl bg-[#F4F6FA]/70 dark:bg-[#0E0E12] border border-[#DCE2EC]/80 dark:border-[#232329] flex items-center justify-center">
                <div className="flex flex-col items-center gap-2.5 text-gray-500">
                  <div className="w-10 h-10 rounded-full border-2 border-[#C8D8F5] dark:border-[#2D4575] border-t-[#2F65D9] dark:border-t-[#5B8DF9] animate-spin" />
                  <span className="text-xs font-medium text-gray-600 dark:text-zinc-400">
                    Resolving regional footprint &amp; narrative graph...
                  </span>
                </div>
              </div>
            </div>
          </section>
          </div>
        </article>
      </div>
    </div>
  );
}

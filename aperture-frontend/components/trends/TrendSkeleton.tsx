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
          className="explore-link text-xs font-medium text-gray-400 hover:text-blue-600 transition-colors duration-300 flex items-center gap-1 w-fit mb-2 cursor-pointer"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
          Explore
        </button>

        <div className="flex items-center gap-2.5 mt-4 mb-4">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 border border-blue-100 text-[#1a73e8] text-[11px] font-bold uppercase tracking-[0.08em]">
            <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
            </svg>
            <span>
              {queryLabel ? `Loading briefing for “${queryLabel}”` : "Loading trend briefing"}
            </span>
          </span>
          <div className="h-4 w-24 rounded-full skeleton-shimmer" />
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
            <div className="bg-white rounded-2xl p-5 border border-gray-100 shadow-sm w-full">
              <div className="flex items-center justify-between pb-3.5 mb-3.5 border-b border-gray-100">
                <div className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                  <span className="text-[11px] font-bold text-[#80868b] uppercase tracking-[0.15em]">
                    At A Glance
                  </span>
                </div>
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

              <div className="pt-4 border-t border-gray-100">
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
            <div className="bg-white rounded-2xl p-5 border border-gray-100 shadow-sm w-full">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-gray-100">
                <span className="text-[11px] font-bold text-[#80868b] uppercase tracking-[0.15em]">
                  Tracked Trends
                </span>
                <span className="text-[10px] font-medium text-gray-400">
                  {hasRealSidebar ? `${Math.min(8, allTopics.length)} shown` : "Loading"}
                </span>
              </div>
              {hasRealSidebar ? (
                <div className="space-y-1.5">
                  {allTopics.slice(0, 6).map((t) => (
                    <button
                      key={t.id}
                      onClick={() => onSelectTopic(t.id)}
                      className="w-full flex items-center justify-between py-2 px-2.5 rounded-lg hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                    >
                      <span className="text-[12px] font-semibold text-gray-700 truncate pr-2">{t.name}</span>
                      <span className="text-[10px] font-bold text-gray-400 tnum shrink-0">{t.vol}</span>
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
        <article className="flex-grow w-full order-1 lg:order-2 min-w-0 space-y-16">
          {/* 01 Volume Over Time Skeleton */}
          <section>
            <div className="flex items-center gap-3 mb-3">
              <span className="w-6 h-6 rounded-full border border-blue-200 bg-blue-50/70 text-[#1a73e8] text-xs font-bold flex items-center justify-center">
                1
              </span>
              <div className="h-5 w-44 rounded-md skeleton-shimmer" />
            </div>
            <div className="h-3.5 w-72 max-w-full rounded skeleton-shimmer mb-5 ml-9" />
            <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
              <div className="flex items-center justify-between mb-6">
                <div className="flex gap-2">
                  <div className="h-6 w-20 rounded-full skeleton-shimmer" />
                  <div className="h-6 w-24 rounded-full skeleton-shimmer" />
                </div>
                <div className="h-6 w-28 rounded-md skeleton-shimmer" />
              </div>
              <div className="relative h-[260px] rounded-xl bg-gray-50/70 border border-gray-100/80 overflow-hidden flex items-end px-4 pb-6">
                <svg viewBox="0 0 800 200" preserveAspectRatio="none" className="w-full h-40 opacity-50">
                  <path
                    d="M0,165 C120,140 200,70 320,95 C440,120 520,35 660,65 C720,78 760,55 800,40 L800,200 L0,200 Z"
                    fill="rgba(26,115,232,0.08)"
                  />
                  <path
                    d="M0,165 C120,140 200,70 320,95 C440,120 520,35 660,65 C720,78 760,55 800,40"
                    fill="none"
                    stroke="#bfdbfe"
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
              <span className="w-6 h-6 rounded-full border border-blue-200 bg-blue-50/70 text-[#1a73e8] text-xs font-bold flex items-center justify-center">
                2
              </span>
              <div className="h-5 w-36 rounded-md skeleton-shimmer" />
            </div>
            <div className="h-3.5 w-80 max-w-full rounded skeleton-shimmer mb-5 ml-9" />
            <div className="relative flex flex-col md:flex-row">
              <div className="flex-1 bg-white rounded-2xl border border-gray-100 p-6 shadow-sm grid grid-cols-1 md:grid-cols-2 gap-8">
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
                  <div className="w-32 h-32 rounded-full border-[14px] border-gray-100 skeleton-shimmer" />
                  <div className="grid grid-cols-2 gap-2 w-full max-w-[220px]">
                    <div className="h-6 rounded-full skeleton-shimmer" />
                    <div className="h-6 rounded-full skeleton-shimmer" />
                  </div>
                </div>
              </div>
              <div className="hidden md:flex flex-col gap-2 py-4 -ml-px">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="w-28 h-9 rounded-r-xl border border-l-0 border-gray-100 skeleton-shimmer" />
                ))}
              </div>
            </div>
          </section>

          {/* 04 Regional Map Skeleton */}
          <section>
            <div className="flex items-center gap-3 mb-3">
              <span className="w-6 h-6 rounded-full border border-blue-200 bg-blue-50/70 text-[#1a73e8] text-xs font-bold flex items-center justify-center">
                4
              </span>
              <div className="h-5 w-44 rounded-md skeleton-shimmer" />
            </div>
            <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
              <div className="h-[340px] rounded-xl bg-gray-50/70 border border-gray-100/80 flex items-center justify-center">
                <div className="flex flex-col items-center gap-2.5 text-gray-400">
                  <div className="w-10 h-10 rounded-full border-2 border-blue-200 border-t-[#1a73e8] animate-spin" />
                  <span className="text-xs font-medium text-gray-500">
                    Resolving regional footprint &amp; narrative graph...
                  </span>
                </div>
              </div>
            </div>
          </section>
        </article>
      </div>
    </div>
  );
}

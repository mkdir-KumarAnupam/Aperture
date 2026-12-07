"use client";

import type { NarrativeClusterSummary } from "@/lib/narratives-service";
import { fmt } from "@/lib/core-data";

/**
 * Full-page skeleton loading layout matching the Narratives 2-column 3D paper layout,
 * inspired directly by TrendSkeleton.
 */
export function NarrativeSkeleton({
  queryLabel,
  clusters = [],
  onSelectCluster,
  onBrowseAll,
}: {
  queryLabel?: string | null;
  clusters?: NarrativeClusterSummary[];
  onSelectCluster?: (id: string) => void;
  onBrowseAll?: () => void;
}) {
  const hasRealSidebar = clusters.length > 0;

  return (
    <div aria-busy="true" aria-live="polite" className="fadein">
      <div className="flex flex-col lg:flex-row gap-8 lg:gap-9 mt-6">
        {/* Left Sidebar Skeleton */}
        <aside className="w-full lg:w-[270px] shrink-0 order-2 lg:order-1">
          <div className="lg:sticky lg:top-20 space-y-5">
            {/* Sections Card Skeleton */}
            <div className="trends-paper-card-3d rounded-2xl p-4 w-full hidden lg:block space-y-2.5">
              <div className="h-3 w-28 rounded skeleton-shimmer mb-3" />
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-7 w-full rounded-xl skeleton-shimmer" />
              ))}
            </div>

            {/* Channel Pillars Card Skeleton */}
            <div className="trends-paper-card-3d rounded-2xl p-5 w-full">
              <div className="flex items-center justify-between mb-4">
                <div className="h-3 w-24 rounded skeleton-shimmer" />
                <div className="h-3 w-14 rounded skeleton-shimmer" />
              </div>
              <div className="grid grid-cols-4 gap-2 items-end h-[126px]">
                {[68, 42, 30, 52].map((h, i) => (
                  <div key={i} className="flex flex-col items-center gap-2 h-full justify-end">
                    <div className="h-3 w-7 rounded skeleton-shimmer" />
                    <div className="w-full h-[96px] rounded-xl bg-[#EEF2F8]/95 dark:bg-[#0D0D11] border border-[#DCE3EF] dark:border-[#232329] p-1 flex items-end">
                      <div className="w-full rounded-lg skeleton-shimmer" style={{ height: `${h}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Top Stories Sidebar (interactive if list already arrived, shimmer otherwise) */}
            <div className="trends-paper-card-3d rounded-2xl p-5 w-full">
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#E6EAF2] dark:border-[#212127]">
                <span className="text-[11px] font-bold text-[#5B6472] dark:text-zinc-400 uppercase tracking-[0.12em]">
                  Top Stories
                </span>
                <span className="text-[10px] font-medium text-gray-500 dark:text-zinc-400">
                  {hasRealSidebar ? `${Math.min(8, clusters.length)} shown` : "Loading"}
                </span>
              </div>
              {hasRealSidebar ? (
                <div className="space-y-1.5">
                  {clusters.slice(0, 6).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => onSelectCluster?.(c.id)}
                      className="w-full flex items-center justify-between py-2 px-2.5 rounded-lg hover:bg-[#F4F6FA] dark:hover:bg-[#18181D] text-left transition-colors cursor-pointer"
                    >
                      <span className="text-[12px] font-semibold text-gray-700 dark:text-zinc-200 truncate pr-2">{c.label}</span>
                      <span className="text-[10px] font-bold text-gray-400 dark:text-zinc-400 tnum shrink-0">{fmt(c.totalEvents)}</span>
                    </button>
                  ))}
                  {onBrowseAll && (
                    <button
                      type="button"
                      onClick={onBrowseAll}
                      className="w-full pt-2 text-[11px] font-semibold text-[#2F65D9] dark:text-[#7AA4FF] text-center cursor-pointer"
                    >
                      Browse full narrative index →
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="flex items-center justify-between py-1.5">
                      <div className="space-y-1.5">
                        <div className="h-3.5 w-32 rounded skeleton-shimmer" />
                        <div className="h-2.5 w-20 rounded skeleton-shimmer" />
                      </div>
                      <div className="h-3 w-12 rounded skeleton-shimmer" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Right 3D Stacked Paper Skeleton */}
        <article className="flex-1 w-full order-1 lg:order-2 min-w-0 research-paper-stack">
          <div aria-hidden="true" className="research-paper-underlay-2 no-print" />
          <div aria-hidden="true" className="research-paper-underlay-1 no-print" />
          <div className="relative z-10 w-full timeline research-paper-sheet space-y-10">
            {/* Masthead Skeleton */}
            <header className="pb-8 border-b border-[#E3E8F1] dark:border-[#212127]">
              <div className="flex items-center gap-2 mb-4 text-xs font-medium text-[#5B6472] dark:text-zinc-400">
                <svg className="w-3.5 h-3.5 animate-spin text-[#2F65D9] dark:text-[#5B8DF9]" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                  <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                </svg>
                <span>{queryLabel ? `Loading “${queryLabel}”` : "Loading story"}</span>
              </div>

              <div className="h-11 sm:h-12 w-72 sm:w-[460px] max-w-full rounded-xl skeleton-shimmer mb-4" />
              <div className="space-y-2 mb-6">
                <div className="h-4 w-full max-w-[620px] rounded-md skeleton-shimmer" />
                <div className="h-4 w-3/4 max-w-[480px] rounded-md skeleton-shimmer" />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="rounded-2xl border border-[#DCE3EF] dark:border-[#25252C] bg-gradient-to-b from-white to-[#F7F9FD] dark:from-[#16161B] dark:to-[#111115] px-4 py-3.5 space-y-2"
                  >
                    <div className="h-2.5 w-16 rounded skeleton-shimmer" />
                    <div className="h-7 w-14 rounded skeleton-shimmer" />
                  </div>
                ))}
              </div>
            </header>

            {/* §1 Velocity Wave Skeleton */}
            <section>
              <div className="flex items-center gap-2.5 mb-4">
                <span className="marker">§1</span>
                <div className="h-5 w-40 rounded-md skeleton-shimmer" />
              </div>
              <div className="trends-plate-3d rounded-2xl p-5">
                <div className="flex items-center justify-between mb-4">
                  <div className="h-4 w-32 rounded skeleton-shimmer" />
                  <div className="h-6 w-20 rounded-lg skeleton-shimmer" />
                </div>
                <div className="relative h-[190px] rounded-xl bg-[#F4F6FA]/70 dark:bg-[#0E0E12] border border-[#DCE2EC]/80 dark:border-[#232329] overflow-hidden flex items-end px-4 pb-5">
                  <svg viewBox="0 0 800 180" preserveAspectRatio="none" className="w-full h-36 opacity-55">
                    <path
                      d="M0,150 C120,125 220,55 340,85 C460,115 540,35 670,60 C730,72 770,48 800,35 L800,180 L0,180 Z"
                      fill="rgba(79,134,247,0.12)"
                    />
                    <path
                      d="M0,150 C120,125 220,55 340,85 C460,115 540,35 670,60 C730,72 770,48 800,35"
                      fill="none"
                      stroke="var(--ap-brand)"
                      strokeWidth="3"
                      strokeDasharray="6 6"
                    />
                  </svg>
                </div>
              </div>
            </section>

            {/* §2 Waffle Matrix Skeleton */}
            <section className="border-t border-[#DCE2EE] dark:border-[#212127] pt-8">
              <div className="flex items-center gap-2.5 mb-4">
                <span className="marker">§2</span>
                <div className="h-5 w-44 rounded-md skeleton-shimmer" />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[0, 1, 2, 3].map((col) => (
                  <div key={col} className="p-3.5 rounded-xl border border-[#E2E7F0] dark:border-[#232329] bg-[#F4F6FA]/70 dark:bg-[#121216] space-y-2.5">
                    <div className="grid grid-cols-5 gap-1.5">
                      {Array.from({ length: 20 }).map((_, sq) => (
                        <span key={sq} className="w-full aspect-square rounded-[3px] skeleton-shimmer" />
                      ))}
                    </div>
                    <div className="h-5 w-12 rounded skeleton-shimmer" />
                    <div className="h-3 w-20 rounded skeleton-shimmer" />
                  </div>
                ))}
              </div>
            </section>
          </div>
        </article>
      </div>
    </div>
  );
}

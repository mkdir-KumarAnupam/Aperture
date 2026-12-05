"use client";

import { useId, useState } from "react";
import Link from "next/link";
import {
  formatCampaignTypeLabel,
  getAuthenticityTone,
  type CoordinationIntelligence,
  type CoordinationSummary,
} from "@/lib/coordination-types";

function formatClusterClassLabel(classification: string): string {
  if (classification === "giveaway_contest") return "Giveaway / Contest";
  if (classification === "toolkit_script") return "Scripted Toolkit";
  return "Repeated Slogan";
}

function ChevronIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0 text-[#64748B] transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none group-open/det:rotate-90"
    >
      <path d="M9 18l6-6-6-6" />
    </svg>
  );
}

const PLATE_3D_CLASS =
  "rounded-2xl border border-[#DCE3EF] bg-gradient-to-b from-white to-[#F7F9FD] shadow-[inset_0_1px_0_#FFFFFF,0_2.5px_0_#E3E8F1,0_8px_16px_-12px_rgba(15,23,42,0.09)]";

export function CoordinationInlineBadge({
  coordination,
  compact = false,
  showType = false,
}: {
  coordination?: CoordinationSummary | null;
  compact?: boolean;
  showType?: boolean;
}) {
  if (!coordination) return null;
  const tone = getAuthenticityTone(coordination.label);
  const labelText = compact ? tone.shortLabel : tone.displayLabel;
  const roundedScore = Math.round(coordination.score);

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[0.71875rem] font-medium text-[#475569] tnum"
      title={`Paid / Bot Likelihood: ${coordination.score}% (${formatCampaignTypeLabel(coordination.campaignType)})`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dotClass}`} aria-hidden="true" />
      <span className={`font-semibold ${tone.textClass}`}>{labelText}</span>
      <span className="text-[#64748B]">
        {compact ? `${roundedScore}%` : `${roundedScore}%`}
      </span>
      {showType && coordination.label !== "Organic" && (
        <span className="text-[#64748B] hidden sm:inline">
          · {formatCampaignTypeLabel(coordination.campaignType)}
        </span>
      )}
    </span>
  );
}

/**
 * Compact 3D paper card for the sticky left sidebar on /trends.
 * Mirrors the recessed bar aesthetic of Platform Mix and anchors smoothly to #sec-authenticity.
 */
export function CampaignLikelihoodStrip({
  coordination,
  href = "#sec-authenticity",
}: {
  coordination?: CoordinationIntelligence | null;
  href?: string;
}) {
  if (!coordination) return null;

  const tone = getAuthenticityTone(coordination.label);
  const sig = coordination.signals || {};
  const roundedScore = Math.round(coordination.score);

  const likelihoodWord =
    coordination.label === "Coordinated Push"
      ? "High"
      : coordination.label === "Mixed"
        ? "Moderate"
        : "Low · Organic";

  const reasonParts: string[] = [];
  if (coordination.label !== "Organic") {
    reasonParts.push(formatCampaignTypeLabel(coordination.campaignType));
  }
  if ((sig.scriptSharePct ?? 0) >= 8) {
    reasonParts.push(`${Math.round(sig.scriptSharePct ?? 0)}% repeated copy`);
  }
  const sharedAccounts = sig.ringCount ?? sig.ringAccountCount ?? 0;
  if (sharedAccounts >= 2) {
    reasonParts.push(`${sharedAccounts} co-promoters`);
  }
  if (reasonParts.length === 0 && (sig.peakBurstSharePct ?? 0) >= 35) {
    reasonParts.push(`${Math.round(sig.peakBurstSharePct ?? 0)}% burst in 15m`);
  }

  const subtitle =
    reasonParts.length > 0
      ? reasonParts.slice(0, 3).join(" · ")
      : coordination.label === "Organic"
        ? "Minimal repeated copy or shared promoter overlap"
        : "Mixed coordination indicators in sampled posts";

  const scrollTargetId = href.startsWith("#") ? href.slice(1) : href;

  return (
    <a
      href={href}
      data-testid="campaign-likelihood-strip"
      onClick={(e) => {
        if (!href.startsWith("#")) return;
        const el = document.getElementById(scrollTargetId);
        if (!el) return;
        e.preventDefault();
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      }}
      className="group ui-rise trends-paper-card-3d rounded-2xl p-5 w-full block transition-all duration-150 hover:-translate-y-0.5 hover:border-[#C5D1E3]"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <p className="text-[0.6875rem] font-bold text-[#5B6472] uppercase tracking-[0.10em]">
          Bot / Paid Check
        </p>
        <span className="text-[0.6875rem] font-semibold text-[#2F65D9] whitespace-nowrap">
          {coordination.label === "Organic" ? "Checks" : "Evidence"}{" "}
          <span aria-hidden="true" className="inline-block transition-transform duration-150 group-hover:translate-y-0.5">
            ↓
          </span>
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 text-[0.875rem] font-bold tracking-[-0.01em] ${tone.textClass}`}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${tone.dotClass}`} aria-hidden="true" />
          {likelihoodWord}
        </span>
        <span className="text-[1.375rem] leading-none font-extrabold tracking-[-0.025em] text-[#0F172A] tnum">
          {roundedScore}%
        </span>
      </div>

      <div
        className="mt-2.5 h-2.5 w-full rounded-full bg-[#EEF2F8]/95 border border-[#DCE3EF] p-[1.5px] shadow-[inset_0_1px_2px_rgba(15,23,42,0.06)]"
        aria-hidden="true"
      >
        <div
          className="h-full rounded-full transition-[width] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none shadow-[inset_0_1px_0_rgba(255,255,255,0.34)]"
          style={{
            width: `${Math.max(8, Math.min(100, coordination.score))}%`,
            backgroundColor: tone.barColor,
          }}
        />
      </div>

      <p className="mt-3 text-[0.75rem] text-[#525E70] leading-snug">
        {subtitle}
      </p>
    </a>
  );
}

export function CoordinationPanel({
  coordination,
  contextLabel = "trend",
}: {
  coordination?: CoordinationIntelligence | null;
  contextLabel?: "trend" | "story cluster";
}) {
  const tableCaptionId = useId();
  const [showAllScripts, setShowAllScripts] = useState(false);

  if (!coordination) return null;

  const tone = getAuthenticityTone(coordination.label);
  const sig = coordination.signals || {};
  const ev = coordination.evidence || { topScripts: [], amplifierRings: [] };
  const isFlagged = coordination.label !== "Organic";
  const topScripts = Array.isArray(ev.topScripts) ? ev.topScripts : [];
  const amplifierRings = Array.isArray(ev.amplifierRings) ? ev.amplifierRings : [];
  const flaggedTrends = Array.isArray(ev.flaggedTrends) ? ev.flaggedTrends : [];

  const ringCount = sig.ringCount ?? sig.ringAccountCount ?? amplifierRings.length;
  const roundedScore = Math.round(coordination.score);
  const visibleScripts = showAllScripts ? topScripts : topScripts.slice(0, 2);

  const signalTiles = [
    {
      label: "Template Copy",
      score: Math.round(sig.scriptClusterScore ?? 0),
      caption:
        (sig.scriptClusterCount ?? 0) > 0
          ? `${Math.round(sig.scriptSharePct ?? 0)}% matching · ${sig.scriptClusterCount} templates`
          : "No copied scripts found",
    },
    {
      label: "Posting Burst",
      score: Math.round(sig.burstScore ?? 0),
      caption: `${Math.round(sig.peakBurstSharePct ?? 0)}% peak in 15 min`,
    },
    {
      label: "Co-Promoters",
      score: Math.round(sig.crossTrendRingScore ?? 0),
      caption: `${ringCount} shared across 3+ trends`,
    },
    {
      label: "Account Profile",
      score: Math.round(sig.accountAnomalyScore ?? 0),
      caption: `${Math.round(sig.lowFollowerRatePct ?? 0)}% low-reach · ${Math.round(sig.digitTailRatePct ?? 0)}% digit-tail`,
    },
  ];

  return (
    <div className="mt-10 pt-8 border-t border-[#E6EAF2]" data-testid="coordination-panel">
      {/* Spacious Editorial Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div className="min-w-0">
          <h3 className="text-[1.125rem] font-bold text-[#0F172A] tracking-[-0.015em]">
            Authenticity &amp; campaign check
          </h3>
          <p className="text-[0.875rem] text-[#525E70] mt-1 leading-relaxed max-w-2xl">
            {coordination.campaignType === "giveaway_contest"
              ? "Repeated contest and giveaway copy is driving hashtag volume across participating accounts."
              : coordination.label === "Coordinated Push"
                ? `Strong coordinated copy or synchronized promoter activity detected across this ${contextLabel}.`
                : coordination.label === "Mixed"
                  ? "Moderate template repetition or shared promoter overlap alongside organic conversation."
                  : "Consistent with organic conversation; minimal repeated scripts or promoter pack overlap."}
            {coordination.analyzedEventCount > 0 && (
              <span className="text-[#64748B] tnum">
                {" "}· Based on {coordination.analyzedEventCount.toLocaleString()} posts across{" "}
                {coordination.analyzedAuthorCount.toLocaleString()} accounts.
              </span>
            )}
          </p>
        </div>

        <div className="shrink-0 sm:text-right">
          <div className="flex sm:justify-end items-baseline gap-2.5">
            <span className={`inline-flex items-center gap-1.5 text-[0.8125rem] font-bold ${tone.textClass}`}>
              <span className={`w-2 h-2 rounded-full ${tone.dotClass}`} aria-hidden="true" />
              {tone.displayLabel}
            </span>
            <span className="text-[1.5rem] leading-none font-extrabold tracking-[-0.025em] text-[#0F172A] tnum">
              {roundedScore}%
            </span>
          </div>
          <div className="mt-2 sm:ml-auto w-32 h-2 rounded-full bg-[#E6EAF2] overflow-hidden shadow-[inset_0_1px_1px_rgba(15,23,42,0.06)]" aria-hidden="true">
            <div
              className="h-full rounded-full transition-[width] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
              style={{
                width: `${Math.max(6, Math.min(100, coordination.score))}%`,
                backgroundColor: tone.barColor,
              }}
            />
          </div>
        </div>
      </div>

      {/* 4 Tactile 3D Signal Tiles matching the Masthead KPI Cards */}
      {contextLabel === "trend" && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 mb-5">
          {signalTiles.map((tile) => (
            <div
              key={tile.label}
              className={`px-4 py-3.5 transition-all duration-150 hover:-translate-y-0.5 hover:border-[#CFD8E6] ${PLATE_3D_CLASS}`}
            >
              <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
                {tile.label}
              </p>
              <p className="text-[1.375rem] font-bold tracking-[-0.02em] text-[#0F172A] tnum mt-1">
                {tile.score}
                <span className="text-[0.75rem] font-semibold text-[#64748B] ml-0.5">/100</span>
              </p>
              <p className="text-[0.75rem] text-[#525E70] mt-1.5 leading-snug tnum">
                {tile.caption}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Flagged Connected Trends (Cluster Context) */}
      {flaggedTrends.length > 0 && (
        <div className={`px-5 py-4 mb-5 ${PLATE_3D_CLASS}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <p className="text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-[#5B6472]">
              Flagged connected trends
            </p>
            {typeof coordination.flaggedTrendCount === "number" && sig.totalTrendCount ? (
              <span className="text-[0.75rem] font-medium text-[#64748B] tnum">
                {coordination.flaggedTrendCount} of {sig.totalTrendCount} flagged
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {flaggedTrends.map((ft) => {
              const ftTone = getAuthenticityTone(ft.authenticityLabel);
              return (
                <Link
                  key={ft.trendId}
                  href={`/trends?topic=${encodeURIComponent(ft.trendLabel)}`}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#DCE3EF] bg-white hover:border-[#2F65D9] px-3 py-1.5 text-[0.8125rem] font-semibold text-[#0F172A] shadow-2xs transition-colors tnum"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${ftTone.dotClass}`} aria-hidden="true" />
                  <span>{ft.trendLabel}</span>
                  <span className="text-[#64748B] font-medium">{Math.round(ft.coordinationScore)}%</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {/* Separated Airy 3D Paper Evidence Cards */}
      {(topScripts.length > 0 || amplifierRings.length > 0) && (
        <div className="space-y-4" aria-label="Campaign detection evidence">
          {topScripts.length > 0 && (
            <details open={isFlagged} className="group/det trends-paper-card-3d rounded-2xl overflow-hidden">
              <summary className="list-none flex items-center justify-between gap-3 px-5 py-4 text-[0.875rem] font-bold text-[#0F172A] cursor-pointer hover:bg-white/60 transition-colors select-none">
                <span className="flex items-center gap-2.5 min-w-0">
                  <ChevronIcon />
                  <span>Repeated campaign scripts</span>
                  <span className="text-[0.75rem] font-semibold text-[#64748B] bg-[#EEF2F7] px-2.5 py-0.5 rounded-full tnum">
                    {topScripts.length}
                  </span>
                </span>
                <span className="text-[0.75rem] font-medium text-[#64748B] shrink-0">
                  Matched templates
                </span>
              </summary>

              <div className="border-t border-[#E6EAF2] px-5 py-4 space-y-3.5 bg-white/75">
                {visibleScripts.map((script, idx) => (
                  <div
                    key={`${script.fingerprint}-${idx}`}
                    className="rounded-xl border border-[#E2E8F0] bg-[#FAFBFD] px-4 py-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <span className="text-[0.6875rem] font-bold uppercase tracking-[0.07em] text-[#475569]">
                        {formatClusterClassLabel(script.classification)}
                        {script.trendLabel ? ` · ${script.trendLabel}` : ""}
                      </span>
                      <span className="text-[0.75rem] font-semibold text-[#0F172A] tnum">
                        {script.uniqueAuthors} accounts · {script.postCount} posts
                      </span>
                    </div>
                    <p className="text-[0.875rem] text-[#1E293B] leading-relaxed">
                      &ldquo;{script.sampleText}&rdquo;
                    </p>
                    {Array.isArray(script.sampleHandles) && script.sampleHandles.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {script.sampleHandles.slice(0, 5).map((h) => (
                          <span
                            key={h}
                            className="inline-block rounded-md bg-white border border-[#E2E8F0] px-2 py-0.5 text-[0.6875rem] font-medium text-[#525E70]"
                          >
                            @{h.replace(/^@/, "")}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {topScripts.length > 2 && (
                  <div className="pt-1 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setShowAllScripts((v) => !v)}
                      className="text-[0.8125rem] font-semibold text-[#2F65D9] hover:text-[#1D4ED8] cursor-pointer active:scale-[0.98] transition-transform"
                    >
                      {showAllScripts
                        ? "Show fewer templates"
                        : `Show ${topScripts.length - 2} more templates`}
                    </button>
                  </div>
                )}
              </div>
            </details>
          )}

          {amplifierRings.length > 0 && (
            <details
              open={coordination.campaignType === "cross_trend_ring"}
              className="group/det trends-paper-card-3d rounded-2xl overflow-hidden"
            >
              <summary className="list-none flex items-center justify-between gap-3 px-5 py-4 text-[0.875rem] font-bold text-[#0F172A] cursor-pointer hover:bg-white/60 transition-colors select-none">
                <span className="flex items-center gap-2.5 min-w-0">
                  <ChevronIcon />
                  <span>Cross-trend co-promoter accounts</span>
                  <span className="text-[0.75rem] font-semibold text-[#64748B] bg-[#EEF2F7] px-2.5 py-0.5 rounded-full tnum">
                    {amplifierRings.length}
                  </span>
                </span>
                <span className="text-[0.75rem] font-medium text-[#64748B] shrink-0">
                  Active across 3+ trends
                </span>
              </summary>

              <div
                role="region"
                tabIndex={0}
                aria-labelledby={tableCaptionId}
                className="border-t border-[#E6EAF2] bg-white/80 overflow-x-auto max-h-72 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2F65D9]"
              >
                <table className="w-full text-left border-collapse text-[0.8125rem]">
                  <caption id={tableCaptionId} className="sr-only">
                    Cross-trend unverified accounts co-occurring in this {contextLabel}
                  </caption>
                  <thead className="sticky top-0 bg-[#FAFBFD] border-b border-[#E6EAF2] text-[0.6875rem] font-bold uppercase tracking-[0.07em] text-[#64748B]">
                    <tr>
                      <th scope="col" className="py-3 px-5">Account</th>
                      <th scope="col" className="py-3 px-4">Trends</th>
                      <th scope="col" className="py-3 px-4">Followers</th>
                      <th scope="col" className="py-3 px-4">Footprint</th>
                      <th scope="col" className="py-3 px-5">Other Trends</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2F7]">
                    {amplifierRings.map((acc) => {
                      const flags = [
                        acc.digitTail ? "Digit-tail" : null,
                        acc.emptyBio ? "No bio" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <tr key={acc.authorId} className="hover:bg-[#FAFBFD] transition-colors">
                          <th scope="row" className="py-3 px-5 font-semibold text-[#0F172A] whitespace-nowrap">
                            @{acc.handle.replace(/^@/, "")}
                          </th>
                          <td className="py-3 px-4 font-bold text-[#0F172A] tnum whitespace-nowrap">
                            {acc.coTrendCount} trends
                          </td>
                          <td className="py-3 px-4 text-[#475569] tnum whitespace-nowrap">
                            {acc.followers !== null ? acc.followers.toLocaleString() : "—"}
                          </td>
                          <td className="py-3 px-4 text-[#64748B] whitespace-nowrap">
                            {flags || "Low-reach repeater"}
                          </td>
                          <td className="py-3 px-5 text-[#525E70] max-w-[260px] truncate">
                            {acc.sampleTrends.slice(0, 3).join(", ") || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

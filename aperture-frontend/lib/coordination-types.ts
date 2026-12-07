export type AuthenticityLabel = "Organic" | "Mixed" | "Coordinated Push";

const KNOWN_SYSTEM_BOT_RE = /^(?:automoderator|auto[_-]?mod|welcome[_-]?bot(?:[_-]?neo)?|remindmebot|tweetposter|savevideo|savevideobot|videodownloadbot|reddit[_-]?mod(?:bot)?|sub[_-]?mod|mod[_-]?bot|anti[_-]?evil[_-]?operations|bot[_-]?sentinel)$/i;

export function isKnownSystemBot(handle: unknown): boolean {
  const normalized = String(handle || "").replace(/^@+/, "").trim();
  return KNOWN_SYSTEM_BOT_RE.test(normalized);
}

export interface CoordinationScriptCluster {
  fingerprint: string;
  classification: string;
  sampleText: string;
  uniqueAuthors: number;
  postCount: number;
  platforms?: string[];
  sampleHandles?: string[];
  trendLabel?: string;
}

export interface CoordinationAmplifierAccount {
  authorId: string;
  handle: string;
  platform: string;
  coTrendCount: number;
  followers: number | null;
  digitTail: boolean;
  emptyBio: boolean;
  sampleTrends: string[];
}

export interface CoordinationPeakBurstWindow {
  windowStart: string;
  windowEnd: string;
  postCount: number;
  uniqueAuthors: number;
  sharePct: number;
}

export interface CoordinationFlaggedTrendRef {
  trendId: string;
  trendLabel: string;
  coordinationScore: number;
  authenticityLabel: AuthenticityLabel;
  campaignType: string;
}

export interface CoordinationSummary {
  score: number;
  label: AuthenticityLabel;
  campaignType: string;
  confidence: number;
  scriptSharePct?: number;
  ringCount?: number;
  peakBurstSharePct?: number;
  flaggedTrendCount?: number;
}

export interface CoordinationIntelligence extends CoordinationSummary {
  analyzedEventCount: number;
  analyzedAuthorCount: number;
  analyzedAt: string | null;
  signals: {
    scriptClusterScore?: number;
    burstScore?: number;
    crossTrendRingScore?: number;
    accountAnomalyScore?: number;
    scriptSharePct?: number;
    scriptClusterCount?: number;
    maxClusterAuthors?: number;
    peakBurstSharePct?: number;
    peak5MinUniqueAuthors?: number;
    spanMinutes?: number;
    crossTrendActorPct?: number;
    ringCount?: number;
    digitTailRatePct?: number;
    emptyBioRatePct?: number;
    lowFollowerRatePct?: number;
    youngAccountRatePct?: number | null;
    multiPostSpamRatePct?: number;
    suspiciousAuthorPct?: number;
    // Narrative cluster rollup fields
    weightedMeanScore?: number;
    peakTrendScore?: number;
    flaggedTrendCount?: number;
    totalTrendCount?: number;
    ringAccountCount?: number;
  };
  evidence: {
    topScripts: CoordinationScriptCluster[];
    amplifierRings: CoordinationAmplifierAccount[];
    peakBurstWindow?: CoordinationPeakBurstWindow | null;
    flaggedTrends?: CoordinationFlaggedTrendRef[];
  };
}

export function normalizeAuthenticityLabel(raw: unknown): AuthenticityLabel {
  if (raw === "Coordinated Push") return "Coordinated Push";
  if (raw === "Mixed") return "Mixed";
  return "Organic";
}

export function formatCampaignTypeLabel(campaignType?: string | null): string {
  switch (campaignType) {
    case "giveaway_contest":
      return "Giveaway push";
    case "toolkit_script":
    case "script_amplification":
      return "Copy-paste campaign";
    case "cross_trend_ring":
      return "Repeat booster accounts";
    case "burst_push":
      return "Sudden posting rush";
    case "mixed_campaign":
      return "Mixed push";
    default:
      return "Real chatter";
  }
}

export function getAuthenticityTone(label: AuthenticityLabel) {
  if (label === "Coordinated Push") {
    return {
      slantedVariant: "coordinated" as const,
      dotClass: "bg-[#B84A4A] dark:bg-rose-400",
      textClass: "text-[#9A2E2E] dark:text-rose-300",
      badgeClass: "bg-[#FDF6F6] dark:bg-rose-950/55 text-[#9A2E2E] dark:text-rose-300 border-[#E6CCCC] dark:border-rose-500/40",
      barColor: "#B84A4A",
      displayLabel: "Coordinated Push",
      shortLabel: "Coordinated",
    };
  }
  if (label === "Mixed") {
    return {
      slantedVariant: "mixed" as const,
      dotClass: "bg-[#B57B2B] dark:bg-amber-400",
      textClass: "text-[#8A5616] dark:text-amber-300",
      badgeClass: "bg-[#FFFCF5] dark:bg-amber-950/55 text-[#8A5616] dark:text-amber-300 border-[#E6D5B6] dark:border-amber-500/40",
      barColor: "#B57B2B",
      displayLabel: "Mixed Signals",
      shortLabel: "Mixed Push",
    };
  }
  return {
    slantedVariant: "organic" as const,
    dotClass: "bg-[#317A57] dark:bg-emerald-400",
    textClass: "text-[#1E5B3F] dark:text-emerald-300",
    badgeClass: "bg-[#F5FAF7] dark:bg-emerald-950/55 text-[#1E5B3F] dark:text-emerald-300 border-[#CEE0D5] dark:border-emerald-500/40",
    barColor: "#317A57",
    displayLabel: "Organic",
    shortLabel: "Organic",
  };
}

export function mapCoordinationSummaryRow(row: any): CoordinationSummary | null {
  if (!row || row.coordination_score === null || row.coordination_score === undefined) {
    return null;
  }
  const signals = row.coord_signals || row.signals || {};
  return {
    score: Math.round(Number(row.coordination_score || 0) * 10) / 10,
    label: normalizeAuthenticityLabel(row.authenticity_label),
    campaignType: String(row.campaign_type || "organic"),
    confidence: Number(row.confidence || row.coord_confidence || 0),
    scriptSharePct: signals.scriptSharePct !== undefined ? Number(signals.scriptSharePct) : undefined,
    ringCount:
      signals.ringCount !== undefined
        ? Number(signals.ringCount)
        : signals.ringAccountCount !== undefined
          ? Number(signals.ringAccountCount)
          : undefined,
    peakBurstSharePct:
      signals.peakBurstSharePct !== undefined ? Number(signals.peakBurstSharePct) : undefined,
    flaggedTrendCount:
      row.flagged_trend_count !== undefined
        ? Number(row.flagged_trend_count)
        : signals.flaggedTrendCount !== undefined
          ? Number(signals.flaggedTrendCount)
          : undefined,
  };
}

export function mapCoordinationDetailRow(row: any): CoordinationIntelligence | null {
  if (!row || row.coordination_score === null || row.coordination_score === undefined) {
    return null;
  }
  const signals = (row.signals && typeof row.signals === "object" ? row.signals : {}) as CoordinationIntelligence["signals"];
  const evidence = (row.evidence && typeof row.evidence === "object" ? row.evidence : {}) as CoordinationIntelligence["evidence"];
  const rawTopScripts = Array.isArray(evidence.topScripts) ? evidence.topScripts : [];
  const topScripts = rawTopScripts.map((script) => ({
    ...script,
    sampleHandles: Array.isArray(script?.sampleHandles)
      ? script.sampleHandles.filter((h) => !isKnownSystemBot(h))
      : [],
  }));
  const rawRings = Array.isArray(evidence.amplifierRings) ? evidence.amplifierRings : [];
  const amplifierRings = rawRings.filter((ring) => !isKnownSystemBot(ring?.handle));
  const removedRingCount = Math.max(0, rawRings.length - amplifierRings.length);
  const adjustedSignals =
    removedRingCount > 0 && signals.ringAccountCount !== undefined
      ? { ...signals, ringAccountCount: Math.max(0, Number(signals.ringAccountCount) - removedRingCount) }
      : signals;
  const rawRingCount =
    adjustedSignals.ringCount !== undefined
      ? Number(adjustedSignals.ringCount)
      : adjustedSignals.ringAccountCount !== undefined
        ? Number(adjustedSignals.ringAccountCount)
        : undefined;
  return {
    score: Math.round(Number(row.coordination_score || 0) * 10) / 10,
    label: normalizeAuthenticityLabel(row.authenticity_label),
    campaignType: String(row.campaign_type || "organic"),
    confidence: Number(row.confidence || 0),
    scriptSharePct: adjustedSignals.scriptSharePct !== undefined ? Number(adjustedSignals.scriptSharePct) : undefined,
    ringCount:
      rawRingCount !== undefined && removedRingCount > 0 && adjustedSignals.ringCount !== undefined
        ? Math.max(0, rawRingCount - removedRingCount)
        : rawRingCount,
    peakBurstSharePct:
      adjustedSignals.peakBurstSharePct !== undefined ? Number(adjustedSignals.peakBurstSharePct) : undefined,
    flaggedTrendCount:
      row.flagged_trend_count !== undefined
        ? Number(row.flagged_trend_count)
        : adjustedSignals.flaggedTrendCount !== undefined
          ? Number(adjustedSignals.flaggedTrendCount)
          : undefined,
    analyzedEventCount: Number(row.analyzed_event_count || 0),
    analyzedAuthorCount: Number(row.analyzed_author_count || 0),
    analyzedAt: row.analyzed_at ? new Date(row.analyzed_at).toISOString() : null,
    signals: adjustedSignals,
    evidence: {
      topScripts,
      amplifierRings,
      peakBurstWindow: evidence.peakBurstWindow || null,
      flaggedTrends: Array.isArray(evidence.flaggedTrends) ? evidence.flaggedTrends : [],
    },
  };
}

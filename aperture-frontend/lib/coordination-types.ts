export type AuthenticityLabel = "Organic" | "Mixed" | "Coordinated Push";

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
      dotClass: "bg-[#DC2626]",
      textClass: "text-[#B91C1C]",
      badgeClass: "bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]",
      barColor: "#DC2626",
      displayLabel: "Coordinated Push",
      shortLabel: "Coordinated",
    };
  }
  if (label === "Mixed") {
    return {
      slantedVariant: "mixed" as const,
      dotClass: "bg-[#D97706]",
      textClass: "text-[#B45309]",
      badgeClass: "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]",
      barColor: "#D97706",
      displayLabel: "Mixed",
      shortLabel: "Mixed",
    };
  }
  return {
    slantedVariant: "organic" as const,
    dotClass: "bg-[#16A34A]",
    textClass: "text-[#15803D]",
    badgeClass: "bg-[#F0FDF4] text-[#166534] border-[#BBF7D0]",
    barColor: "#16A34A",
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
  return {
    score: Math.round(Number(row.coordination_score || 0) * 10) / 10,
    label: normalizeAuthenticityLabel(row.authenticity_label),
    campaignType: String(row.campaign_type || "organic"),
    confidence: Number(row.confidence || 0),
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
    analyzedEventCount: Number(row.analyzed_event_count || 0),
    analyzedAuthorCount: Number(row.analyzed_author_count || 0),
    analyzedAt: row.analyzed_at ? new Date(row.analyzed_at).toISOString() : null,
    signals,
    evidence: {
      topScripts: Array.isArray(evidence.topScripts) ? evidence.topScripts : [],
      amplifierRings: Array.isArray(evidence.amplifierRings) ? evidence.amplifierRings : [],
      peakBurstWindow: evidence.peakBurstWindow || null,
      flaggedTrends: Array.isArray(evidence.flaggedTrends) ? evidence.flaggedTrends : [],
    },
  };
}

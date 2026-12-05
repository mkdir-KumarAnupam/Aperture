import type { NarrativeClusterDetail } from "./narratives-service";

/**
 * Adapts a NarrativeClusterDetail into the report/map shape consumed by
 * TrendMap, ReportPrinter, PrintDossierHeader, and PrintDossierAppendix.
 */
export function narrativeClusterToReportTopic(
  cluster: NarrativeClusterDetail,
  range: string
) {
  const totalAngleEvents = Math.max(
    1,
    cluster.memberNarratives.reduce((acc, m) => acc + Math.max(1, m.eventCount), 0)
  );

  const fallbackEmo = (() => {
    const s = cluster.sentimentBreakdown;
    const tot = Math.max(1, s.positive + s.negative + s.neutral + s.mixed);
    return {
      excitement: Math.round((s.positive / tot) * 60),
      supportive: Math.round((s.positive / tot) * 40),
      anxiety: Math.round((s.negative / tot) * 45),
      sarcasm: Math.round((s.mixed / tot) * 100),
      against: Math.round((s.negative / tot) * 55),
      neutral: Math.round((s.neutral / tot) * 100),
    };
  })();

  const timelineLabels = cluster.growthTimeline.map((pt) =>
    new Date(pt.capturedAt).toLocaleString("en-IN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
  );
  const timelineVals = cluster.growthTimeline.map((pt) => pt.relevantEventCount);

  return {
    id: cluster.id,
    trendKey: `story-${cluster.id.slice(0, 8)}`,
    name: cluster.label,
    cat: cluster.trends[0]?.category || "Cross-Trend Story",
    desc: cluster.description,
    status: cluster.trendCount > 1 ? "Cross-Trend Story" : "Single-Trend Story",
    isRealData: true,
    lastSeenAt: cluster.lastSeenAt || cluster.updatedAt,
    vol: cluster.totalEvents,
    reach: cluster.totalEngagement || cluster.totalEvents,
    growth: cluster.growthPct ?? 0,
    sampleSize: cluster.totalEvents,
    uniqueAuthors: cluster.uniqueAuthors,
    timeWindowLabel: range === "all" ? "All recorded" : range,
    kw: cluster.keywords,
    hubs: cluster.hubs,
    stateScores: cluster.stateScores,
    geoMeta: {
      source: cluster.geoSource === "authors_profile" ? "social_signals" : "none",
    },
    platformMix: cluster.platformMix,
    emo: cluster.emotionMix || fallbackEmo,
    seriesByPlatform:
      timelineLabels.length > 0
        ? {
            labels: timelineLabels,
            total: timelineVals,
            X: [],
            Reddit: [],
            Telegram: [],
            YouTube: [],
            rawCounts: { total: timelineVals },
          }
        : null,
    narratives: cluster.memberNarratives.map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      sentiment: m.dominantSentiment || "mixed",
      stance: m.dominantStance || "discussing",
      share: Math.max(1, Math.round((Math.max(1, m.eventCount) / totalAngleEvents) * 100)),
      volume: m.eventCount,
      keywords: m.keywords,
      samplePosts: [],
    })),
    realFeed: cluster.evidencePosts.slice(0, 12).map((p) => ({
      platform: p.platform,
      authorHandle: p.authorHandle,
      author: p.authorName,
      text: p.text,
      timestamp: p.publishedAt || "",
      likes: p.likes,
      reposts: p.reposts,
      sentiment: p.sentimentLabel || "neutral",
      stance: p.stance || "discussing",
      url: p.url,
    })),
  };
}

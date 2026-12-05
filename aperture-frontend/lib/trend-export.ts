import {
  EMO,
  STATES,
  fmt,
  getNarrativesForTopic,
  hash,
  reachOf,
  seriesFor,
  stateScore,
  volOf,
} from "./data";

export interface TrendDossierScope {
  range: string;
  region: string;
  selectedState: string | null;
}

export interface DossierTimelineRow {
  label: string;
  total: number | null;
  x: number | null;
  reddit: number | null;
  telegram: number | null;
  youtube: number | null;
  rawTotal: number | null;
}

export interface TrendDossierData {
  dossierRef: string;
  id: string;
  trendKey: string;
  name: string;
  category: string;
  description: string;
  status: string;
  isRealData: boolean;
  scopeLabel: string;
  range: string;
  region: string;
  selectedState: string | null;
  issuedAtDisplay: string;
  lastSeenAt: string | null;
  mentionsFormatted: string;
  mentionsRaw: number;
  reachFormatted: string;
  reachRaw: number;
  growthPct: number;
  growthFormatted: string;
  sampleSize: number | null;
  uniqueAuthors: number | null;
  snapshotCount: number | null;
  timeWindowLabel: string | null;
  platformMix: { X: number; Telegram: number; Reddit: number; YouTube?: number };
  forecast: {
    direction: string;
    confidence: string;
    forecastScore: number | null;
    breakoutProbability: number | null;
    predictedScore6h: number | null;
    predictedScore12h: number | null;
    predictedScore24h: number | null;
    projectedPeakIndex: number | null;
    projectedDailyMentions: number | null;
  } | null;
  timeline: DossierTimelineRow[];
  googleTrendsTimeline: { date: string; value: number }[];
  narratives: {
    id: string;
    title: string;
    description: string;
    sentiment: string;
    stance: string;
    share: number | null;
    volume: number | null;
    keywords: string[];
    samplePosts: { platform: string; author: string; timestamp: string; text: string; likes?: number; reposts?: number }[];
  }[];
  polarityScore: string;
  emotions: {
    key: string;
    label: string;
    pct: number;
    quote: string;
    author: string | null;
    platform: string | null;
    confidence: string;
  }[];
  demographics: {
    inferenceSource: string;
    confidenceNote: string | null;
    profilesAnalyzed: number;
    ages: { label: string; pct: number }[];
    gender: { label: string; pct: number }[];
    languages: { label: string; pct: number }[];
    cohorts: string[];
  };
  geography: {
    originState: string;
    source: string;
    hubs: string[];
    states: { state: string; score: number }[];
  };
  pressIntel?: {
    divergenceLabel: string;
    divergenceGap: number | null;
    pressToneScore: number | null;
    socialToneScore: number | null;
    summary: string;
    articles: { title: string; publisher: string; link: string }[];
  } | null;
  domainIntelligence?: {
    totalLinks: number;
    uniqueDomains: number;
    pressSharePct: number;
    topDomains: { domain: string; count: number; sharePct: number; category: string }[];
  } | null;
  network: {
    topHubLabel: string | null;
    seedLabel: string;
    amplificationFactor: string | null;
    density: number;
    communities: number;
    nodeCount: number;
    edgeCount: number;
    relationshipBreakdown: Record<string, number> | null;
    segments: { label: string; nodeCount: number; kolCount: number; totalFollowers: number; dominantSentiment: string; topKol: string | null }[];
    segmentFlows: { fromLabel: string; toLabel: string; explicitLinks: number }[];
    topNodes: {
      label: string;
      displayName: string | null;
      platform: string;
      role: string;
      segment: string;
      sentiment: string;
      followers: number;
      influenceScore: number;
      bio: string | null;
      samplePost: string | null;
    }[];
  };
  keywords: string[];
  milestones: { at: number; title: string; value: string }[];
  posts: {
    platform: string;
    author: string;
    ago: string;
    publishedAt: string | null;
    emotion: string;
    likes: number;
    reposts: number;
    text: string;
    url: string | null;
  }[];
}

function buildDossierRef(topic: any): string {
  return `APT-${String((hash(String(topic?.id || "trend")) % 9000) + 1000)}`;
}

export function sanitizeFilenameSlug(name: string): string {
  const ascii = String(name || "trend")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return ascii || "aperture-trend";
}

export function buildTrendDossierData(topic: any, scope: TrendDossierScope): TrendDossierData {
  const { range, region, selectedState } = scope;
  const dossierRef = buildDossierRef(topic);
  const mentionsRaw = Number(volOf(topic, selectedState, region) || 0);
  const reachRaw = Number(reachOf(topic, selectedState, region) || 0);
  const growthPct = Number(topic?.growth ?? 0);

  const rawDate = topic?.lastSeenAt ? new Date(topic.lastSeenAt) : new Date();
  const validDate = Number.isNaN(rawDate.getTime()) ? new Date() : rawDate;
  const issuedAtDisplay = validDate
    .toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
    .toUpperCase();

  // Platform mix
  const mixRaw = topic?.platformMix;
  const platformMix = mixRaw
    ? {
        X: Number(mixRaw.X ?? 0),
        Telegram: Number(mixRaw.Telegram ?? 0),
        Reddit: Number(mixRaw.Reddit ?? 0),
        YouTube: Number(mixRaw.YouTube ?? 0),
      }
    : { X: 0, Telegram: 0, Reddit: 0, YouTube: 0 };

  // Timeline series
  const series = topic?.seriesByPlatform;
  const timeline: DossierTimelineRow[] = [];
  if (series && Array.isArray(series.labels) && series.labels.length > 0) {
    series.labels.forEach((lbl: string, i: number) => {
      timeline.push({
        label: lbl,
        total: series.total?.[i] ?? null,
        x: series.X?.[i] ?? null,
        reddit: series.Reddit?.[i] ?? null,
        telegram: series.Telegram?.[i] ?? null,
        youtube: series.YouTube?.[i] ?? null,
        rawTotal: series.rawCounts?.total?.[i] ?? null,
      });
    });
  } else if (topic) {
    const fallbackVals = seriesFor(topic, range, region);
    fallbackVals.forEach((v, i) => {
      timeline.push({
        label: `T${i + 1}`,
        total: v,
        x: null,
        reddit: null,
        telegram: null,
        youtube: null,
        rawTotal: null,
      });
    });
  }

  // Narratives
  const rawNarratives =
    Array.isArray(topic?.narratives) && topic.narratives.length > 0
      ? topic.narratives
      : getNarrativesForTopic(String(topic?.id || ""));
  const narratives = rawNarratives.map((n: any, idx: number) => ({
    id: String(n.id || `nar-${idx + 1}`),
    title: String(n.title || `Narrative ${idx + 1}`),
    description: String(n.description || ""),
    sentiment: String(n.sentiment || "mixed"),
    stance: String(n.stance || "discussing"),
    share: typeof n.share === "number" ? n.share : null,
    volume: typeof n.volume === "number" ? n.volume : null,
    keywords: Array.isArray(n.keywords) ? n.keywords.map(String) : [],
    samplePosts: Array.isArray(n.samplePosts)
      ? n.samplePosts.map((p: any) => ({
          platform: String(p.platform || "X"),
          author: String(p.author || "@user"),
          timestamp: String(p.timestamp || ""),
          text: String(p.text || ""),
          likes: typeof p.likes === "number" ? p.likes : undefined,
          reposts: typeof p.reposts === "number" ? p.reposts : undefined,
        }))
      : [],
  }));

  // Emotions
  const emoMap: Record<string, number> = topic?.emo || {};
  const exc = emoMap.excitement || 0;
  const sup = emoMap.supportive || 0;
  const neu = emoMap.neutral || 0;
  const agn = emoMap.against || 0;
  const anx = emoMap.anxiety || 0;
  const rawPol = ((exc + sup + neu * 0.5) / 100) * 5 + ((agn + anx) / 100) * -1.1 + 1.4;
  const polarityScore = Math.max(1, Math.min(5, rawPol)).toFixed(1);

  const emotions = EMO.map((e) => {
    const ev = topic?.emoEvidence?.[e.k];
    return {
      key: e.k,
      label: e.label,
      pct: Number(emoMap[e.k] ?? 0),
      quote: ev?.quote || "Aggregated from affect intensities for this window.",
      author: ev?.author || null,
      platform: ev?.platform || null,
      confidence: ev?.conf || "JEV SystemOne",
    };
  });

  // Demographics
  const ageKeys = ["13–17", "18–24", "25–34", "35–44", "45+"];
  const ages =
    topic?.ageDistribution && typeof topic.ageDistribution === "object"
      ? ageKeys.map((lbl) => ({ label: lbl, pct: Number(topic.ageDistribution[lbl] ?? 0) }))
      : [];

  const genderKeys = [
    { key: "Male", label: "Male" },
    { key: "Female", label: "Female" },
    { key: "Unspecified", label: "Other" },
  ];
  const gender =
    topic?.genderDistribution && typeof topic.genderDistribution === "object"
      ? genderKeys
          .map((g) => ({ label: g.label, pct: Number(topic.genderDistribution[g.key] ?? 0) }))
          .filter((g) => g.pct > 0)
      : [];

  const languages = Array.isArray(topic?.languages)
    ? topic.languages.map((l: any) => ({ label: String(l.label), pct: Number(l.pct || 0) }))
    : [];

  const cohorts = Array.isArray(topic?.cohorts) ? topic.cohorts.map(String) : [];

  // Geography
  const stateScoresObj = topic?.stateScores as Record<string, unknown> | undefined;
  const seenStates = new Set<string>();
  const states: { state: string; score: number }[] = [];

  for (const entry of STATES) {
    const stName = String(entry[0]);
    if (!stName || seenStates.has(stName)) continue;
    seenStates.add(stName);
    const sc =
      stateScoresObj && typeof stateScoresObj[stName] === "number"
        ? Number(stateScoresObj[stName])
        : topic
          ? stateScore(topic, stName)
          : 0;
    if (sc > 0) states.push({ state: stName, score: sc });
  }
  if (stateScoresObj && typeof stateScoresObj === "object") {
    for (const [stKey, rawVal] of Object.entries(stateScoresObj)) {
      if (!seenStates.has(stKey) && typeof rawVal === "number" && rawVal > 0) {
        seenStates.add(stKey);
        states.push({ state: stKey, score: Number(rawVal) });
      }
    }
  }
  states.sort((a, b) => b.score - a.score);

  const originState =
    topic?.geoMeta?.originState ||
    (Array.isArray(topic?.hubs) && topic.hubs[0]) ||
    states[0]?.state ||
    "National";

  // Network
  const ng = topic?.networkGraph || {};
  const rawNodes = Array.isArray(ng.nodes) ? ng.nodes : [];
  const topNodes = [...rawNodes]
    .sort((a: any, b: any) => (b.influenceScore ?? b.followers ?? 0) - (a.influenceScore ?? a.followers ?? 0))
    .slice(0, 15)
    .map((n: any) => ({
      label: String(n.label || n.id || "account"),
      displayName: n.displayName ? String(n.displayName) : null,
      platform: String(n.platform || "X"),
      role: String(n.kolRole || n.tier || "participant"),
      segment: String(n.segmentLabel || "General"),
      sentiment: String(n.sentiment || "neutral"),
      followers: Number(n.followers ?? 0),
      influenceScore: Number(n.influenceScore ?? 0),
      bio: n.bio ? String(n.bio) : null,
      samplePost: n.samplePost ? String(n.samplePost) : null,
    }));

  const segments = Array.isArray(ng.segments)
    ? ng.segments.map((s: any) => ({
        label: String(s.label),
        nodeCount: Number(s.nodeCount ?? 0),
        kolCount: Number(s.kolCount ?? 0),
        totalFollowers: Number(s.totalFollowers ?? 0),
        dominantSentiment: String(s.dominantSentiment || "neutral"),
        topKol: s.topKol ? String(s.topKol) : null,
      }))
    : [];

  const segmentFlows = Array.isArray(ng.segmentFlows)
    ? ng.segmentFlows.map((f: any) => ({
        fromLabel: String(f.fromLabel),
        toLabel: String(f.toLabel),
        explicitLinks: Number(f.explicitLinks ?? 0),
      }))
    : [];

  // Feed posts
  const rawPosts =
    Array.isArray(topic?.realFeed) && topic.realFeed.length > 0
      ? topic.realFeed
      : Array.isArray(topic?.posts)
        ? topic.posts
        : [];
  const posts = rawPosts.map((p: any) => ({
    platform: String(p.platform || p.src || "X"),
    author: String(p.author || "@user"),
    ago: String(p.ago || "recent"),
    publishedAt: p.publishedAt ? String(p.publishedAt) : null,
    emotion: String(p.emotionLabel || p.tag || "Neutral"),
    likes: Number(p.likes ?? 0),
    reposts: Number(p.reposts ?? 0),
    text: String(p.text || p.t || ""),
    url: p.url ? String(p.url) : null,
  }));

  const fc = topic?.forecastData;

  return {
    dossierRef,
    id: String(topic?.id || ""),
    trendKey: String(topic?.trendKey || ""),
    name: String(topic?.name || "Trend Report"),
    category: String(topic?.cat || "Live Intelligence"),
    description: String(topic?.desc || ""),
    status: String(topic?.status || "active"),
    isRealData: Boolean(topic?.isRealData),
    scopeLabel: selectedState ? `${region} (${selectedState})` : region,
    range,
    region,
    selectedState,
    issuedAtDisplay,
    lastSeenAt: topic?.lastSeenAt || null,
    mentionsFormatted: fmt(mentionsRaw),
    mentionsRaw,
    reachFormatted: fmt(reachRaw),
    reachRaw,
    growthPct,
    growthFormatted: `${growthPct >= 0 ? "+" : ""}${growthPct}%`,
    sampleSize: typeof topic?.sampleSize === "number" ? topic.sampleSize : null,
    uniqueAuthors: typeof topic?.uniqueAuthors === "number" ? topic.uniqueAuthors : null,
    snapshotCount: typeof topic?.snapshotCount === "number" ? topic.snapshotCount : null,
    timeWindowLabel: topic?.timeWindowLabel ? String(topic.timeWindowLabel) : null,
    platformMix,
    forecast: fc
      ? {
          direction: String(fc.direction || "steady"),
          confidence: String(fc.confidence || "medium"),
          forecastScore: typeof fc.forecastScore === "number" ? fc.forecastScore : null,
          breakoutProbability: typeof fc.breakoutProbability === "number" ? fc.breakoutProbability : null,
          predictedScore6h: typeof fc.predictedScore6h === "number" ? fc.predictedScore6h : null,
          predictedScore12h: typeof fc.predictedScore12h === "number" ? fc.predictedScore12h : null,
          predictedScore24h: typeof fc.predictedScore24h === "number" ? fc.predictedScore24h : null,
          projectedPeakIndex: typeof fc.projectedPeakIndex === "number" ? fc.projectedPeakIndex : null,
          projectedDailyMentions: typeof fc.projectedDailyMentions === "number" ? fc.projectedDailyMentions : null,
        }
      : null,
    timeline,
    googleTrendsTimeline: Array.isArray(topic?.googleTrendsTimeline) ? topic.googleTrendsTimeline : [],
    narratives,
    polarityScore,
    emotions,
    demographics: {
      inferenceSource: String(topic?.demoMeta?.inferenceSource || "Heuristic & Content Inference"),
      confidenceNote: topic?.demoMeta?.confidenceNote ? String(topic.demoMeta.confidenceNote) : null,
      profilesAnalyzed: Number(topic?.demoMeta?.profilesAnalyzed || 0),
      ages,
      gender,
      languages,
      cohorts,
    },
    geography: {
      originState: String(originState),
      source: String(topic?.geoMeta?.source || "social_signals"),
      hubs: Array.isArray(topic?.hubs) ? topic.hubs.map(String) : [],
      states,
    },
    pressIntel: topic?.pressIntel
      ? {
          divergenceLabel: String(topic.pressIntel.divergenceLabel || "Aligned"),
          divergenceGap: topic.pressIntel.divergenceGap ?? null,
          pressToneScore: topic.pressIntel.pressToneScore ?? null,
          socialToneScore: topic.pressIntel.socialToneScore ?? null,
          summary: String(topic.pressIntel.summary || ""),
          articles: Array.isArray(topic.pressIntel.articles)
            ? topic.pressIntel.articles.slice(0, 6).map((a: any) => ({
                title: String(a.title || ""),
                publisher: String(a.publisher || ""),
                link: String(a.link || ""),
              }))
            : [],
        }
      : null,
    domainIntelligence: topic?.domainIntelligence || null,
    network: {
      topHubLabel: ng.topHubLabel ? String(ng.topHubLabel) : null,
      seedLabel: String(ng.seedLabel || "Cross-channel"),
      amplificationFactor: ng.amplificationFactor ? String(ng.amplificationFactor) : null,
      density: Number(ng.density ?? 0),
      communities: Number(ng.communities ?? 0),
      nodeCount: rawNodes.length,
      edgeCount: Array.isArray(ng.edges) ? ng.edges.length : 0,
      relationshipBreakdown: ng.relationshipBreakdown || null,
      segments,
      segmentFlows,
      topNodes,
    },
    keywords: Array.isArray(topic?.kw) ? topic.kw.map(String) : [],
    milestones: Array.isArray(topic?.events)
      ? topic.events.map((e: any) => ({
          at: Number(e.at ?? 0),
          title: String(e.t || ""),
          value: String(e.v || ""),
        }))
      : [],
    posts,
  };
}

export function buildShortMarkdownBrief(d: TrendDossierData): string {
  const leadNar = d.narratives[0];
  return [
    `# Aperture Intelligence Dossier — ${d.name} (${d.dossierRef})`,
    `- **Scope:** ${d.scopeLabel} · Window: ${d.range}`,
    `- **Mentions:** ${d.mentionsFormatted} | **Total Reach:** ${d.reachFormatted} | **Velocity:** ${d.growthFormatted}`,
    `- **Platform Mix:** X ${d.platformMix.X}% · Telegram ${d.platformMix.Telegram}% · Reddit ${d.platformMix.Reddit}% · YouTube ${d.platformMix.YouTube ?? 0}%`,
    d.network.topHubLabel ? `- **Top KOL:** ${d.network.topHubLabel}` : null,
    `- **Origin Hub:** ${d.geography.originState}`,
    leadNar ? `- **Lead Narrative (${leadNar.sentiment}):** ${leadNar.title}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildCompleteMarkdownReport(d: TrendDossierData): string {
  const lines: string[] = [];
  lines.push(`# ${d.name} — Complete Aperture Trend Dossier`);
  lines.push("");
  lines.push(`- **Dossier Ref:** ${d.dossierRef}`);
  lines.push(`- **Category:** ${d.category}`);
  lines.push(`- **Scope:** ${d.scopeLabel} · **Window:** ${d.range}`);
  lines.push(`- **Issued:** ${d.issuedAtDisplay}${d.lastSeenAt ? ` (Last seen: ${d.lastSeenAt})` : ""}`);
  lines.push(`- **Source Mode:** ${d.isRealData ? "Live Database Telemetry" : "Demo Snapshot"}`);
  lines.push("");
  if (d.description) {
    lines.push("## Executive Summary");
    lines.push(d.description);
    lines.push("");
  }

  lines.push("## Key Figures & Channel Distribution");
  lines.push(`| Metric | Value |`);
  lines.push(`| --- | --- |`);
  lines.push(`| Mentions | ${d.mentionsFormatted} (${d.mentionsRaw}) |`);
  lines.push(`| Total Reach | ${d.reachFormatted} (${d.reachRaw}) |`);
  lines.push(`| Growth Velocity | ${d.growthFormatted} |`);
  if (d.sampleSize !== null) lines.push(`| Collected Sample Size | ${d.sampleSize} |`);
  if (d.uniqueAuthors !== null) lines.push(`| Unique Authors | ${d.uniqueAuthors} |`);
  if (d.snapshotCount !== null) lines.push(`| Database Snapshots | ${d.snapshotCount} |`);
  lines.push(`| Platform Mix | X: ${d.platformMix.X}% / Telegram: ${d.platformMix.Telegram}% / Reddit: ${d.platformMix.Reddit}% / YouTube: ${d.platformMix.YouTube ?? 0}% |`);
  lines.push(`| Emotion Polarity | ${d.polarityScore} / 5 |`);
  lines.push("");

  if (d.forecast) {
    lines.push("## Forecast & Trajectory Outlook");
    lines.push(`- **Direction:** ${d.forecast.direction} (Confidence: ${d.forecast.confidence})`);
    if (d.forecast.breakoutProbability !== null) lines.push(`- **Breakout Probability:** ${d.forecast.breakoutProbability}%`);
    if (d.forecast.projectedPeakIndex !== null) lines.push(`- **Projected Peak Index:** ${d.forecast.projectedPeakIndex} / 100`);
    if (d.forecast.projectedDailyMentions !== null) lines.push(`- **Projected Pace:** ${fmt(d.forecast.projectedDailyMentions)} mentions/day`);
    const horizons = [
      d.forecast.predictedScore6h !== null ? `6h: ${d.forecast.predictedScore6h}` : null,
      d.forecast.predictedScore12h !== null ? `12h: ${d.forecast.predictedScore12h}` : null,
      d.forecast.predictedScore24h !== null ? `24h: ${d.forecast.predictedScore24h}` : null,
    ].filter(Boolean);
    if (horizons.length > 0) lines.push(`- **Predicted Index Horizon:** ${horizons.join(" · ")}`);
    lines.push("");
  }

  if (d.timeline.length > 0) {
    lines.push("## §1. Interest Over Time");
    lines.push(`| Interval | Total Index | X | Reddit | Telegram | YouTube | Raw Count |`);
    lines.push(`| --- | --- | --- | --- | --- | --- | --- |`);
    for (const row of d.timeline) {
      lines.push(
        `| ${row.label} | ${row.total ?? "—"} | ${row.x ?? "—"} | ${row.reddit ?? "—"} | ${row.telegram ?? "—"} | ${row.youtube ?? "—"} | ${row.rawTotal ?? "—"} |`
      );
    }
    lines.push("");
  }

  if (d.narratives.length > 0) {
    lines.push("## §2. Narrative Landscape");
    d.narratives.forEach((n, idx) => {
      lines.push(`### ${idx + 1}. ${n.title}`);
      const meta = [
        `Sentiment: ${n.sentiment}`,
        `Stance: ${n.stance}`,
        n.share !== null ? `Share: ${n.share}%` : null,
        n.volume !== null ? `Volume: ${n.volume}` : null,
      ].filter(Boolean);
      lines.push(`_${meta.join(" · ")}_`);
      if (n.description) lines.push("", n.description);
      if (n.keywords.length > 0) lines.push("", `- **Keywords:** ${n.keywords.join(", ")}`);
      if (n.samplePosts.length > 0) {
        lines.push(`- **Supporting Excerpts:**`);
        n.samplePosts.forEach((sp) => {
          lines.push(`  - [${sp.platform}] **${sp.author}** (${sp.timestamp}): "${sp.text}"`);
        });
      }
      lines.push("");
    });
  }

  lines.push("## Emotional Signals & Evidence");
  lines.push(`| Emotion | Share | Supporting Excerpt | Confidence |`);
  lines.push(`| --- | --- | --- | --- |`);
  for (const em of d.emotions) {
    const cleanQuote = em.quote.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
    lines.push(`| ${em.label} | ${em.pct}% | ${cleanQuote} | ${em.confidence} |`);
  }
  lines.push("");

  if (d.pressIntel || (d.domainIntelligence && d.domainIntelligence.topDomains.length > 0)) {
    lines.push("## Press Context & Source Domains");
    if (d.pressIntel) {
      lines.push(`- **Media vs. Social Divergence:** ${d.pressIntel.divergenceLabel}${d.pressIntel.divergenceGap !== null ? ` (${d.pressIntel.divergenceGap}pt gap)` : ""}`);
      if (d.pressIntel.summary) lines.push(`- **Press Summary:** ${d.pressIntel.summary}`);
      d.pressIntel.articles.forEach((art) => {
        lines.push(`  - [${art.publisher}] ${art.title}`);
      });
    }
    if (d.domainIntelligence && d.domainIntelligence.topDomains.length > 0) {
      lines.push(
        `- **Top Shared Domains (${d.domainIntelligence.totalLinks} links):** ${d.domainIntelligence.topDomains
          .map((dom) => `${dom.domain} (${dom.count}, ${dom.category})`)
          .join(" · ")}`
      );
    }
    lines.push("");
  }

  lines.push("## §3. Audience & Demographics");
  lines.push(`- **Inference Source:** ${d.demographics.inferenceSource} (Profiles analyzed: ${d.demographics.profilesAnalyzed})`);
  if (d.demographics.ages.length > 0) {
    lines.push(`- **Age Brackets:** ${d.demographics.ages.map((a) => `${a.label}: ${a.pct}%`).join(" · ")}`);
  }
  if (d.demographics.gender.length > 0) {
    lines.push(`- **Gender Split:** ${d.demographics.gender.map((g) => `${g.label}: ${g.pct}%`).join(" · ")}`);
  }
  if (d.demographics.languages.length > 0) {
    lines.push(`- **Primary Languages:** ${d.demographics.languages.map((l) => `${l.label}: ${l.pct}%`).join(" · ")}`);
  }
  if (d.demographics.cohorts.length > 0) {
    lines.push(`- **Key Affinity Cohorts:** ${d.demographics.cohorts.join(", ")}`);
  }
  lines.push("");

  lines.push("## §4. Regional Distribution");
  lines.push(`- **Origin Hub:** ${d.geography.originState} (Source: ${d.geography.source})`);
  if (d.geography.hubs.length > 0) lines.push(`- **Primary Hubs:** ${d.geography.hubs.join(", ")}`);
  if (d.geography.states.length > 0) {
    lines.push("");
    lines.push(`| State / UT | Relevance Score |`);
    lines.push(`| --- | --- |`);
    for (const s of d.geography.states) {
      lines.push(`| ${s.state} | ${s.score} |`);
    }
  }
  lines.push("");

  lines.push("## §5. Network Spread & Key Opinion Leaders");
  lines.push(`- **Nodes:** ${d.network.nodeCount} · **Edges:** ${d.network.edgeCount} · **Communities:** ${d.network.communities} · **Density:** ${d.network.density}`);
  if (d.network.topHubLabel) lines.push(`- **Top KOL:** ${d.network.topHubLabel}`);
  if (d.network.amplificationFactor) lines.push(`- **Amplification Factor:** ${d.network.amplificationFactor}`);
  if (d.network.segments.length > 0) {
    lines.push("", `| Segment | Accounts | KOLs | Total Followers | Dominant Sentiment | Top KOL |`);
    lines.push(`| --- | --- | --- | --- | --- | --- |`);
    for (const seg of d.network.segments) {
      lines.push(
        `| ${seg.label} | ${seg.nodeCount} | ${seg.kolCount} | ${fmt(seg.totalFollowers)} | ${seg.dominantSentiment} | ${seg.topKol || "—"} |`
      );
    }
  }
  if (d.network.topNodes.length > 0) {
    lines.push("", `| Account | Platform | Role | Segment | Influence | Followers |`);
    lines.push(`| --- | --- | --- | --- | --- | --- |`);
    for (const node of d.network.topNodes) {
      lines.push(
        `| @${node.label} | ${node.platform} | ${node.role} | ${node.segment} | ${node.influenceScore} | ${fmt(node.followers)} |`
      );
    }
  }
  lines.push("");

  if (d.keywords.length > 0 || d.milestones.length > 0) {
    lines.push("## Keywords & Trend Milestones");
    if (d.keywords.length > 0) lines.push(`- **Associated Keywords:** ${d.keywords.join(", ")}`);
    d.milestones.forEach((m) => {
      lines.push(`- **${m.title}:** ${m.value}`);
    });
    lines.push("");
  }

  if (d.posts.length > 0) {
    lines.push(`## §6. Collected Social Posts (${d.posts.length})`);
    d.posts.forEach((p, idx) => {
      const stats = [p.likes > 0 ? `${p.likes} likes` : null, p.reposts > 0 ? `${p.reposts} reposts` : null]
        .filter(Boolean)
        .join(", ");
      const header = `${idx + 1}. **[${p.platform}] ${p.author}** (${p.ago} · ${p.emotion}${stats ? ` · ${stats}` : ""})`;
      lines.push(header);
      lines.push(`   > ${p.text.replace(/\n+/g, " ")}`);
      if (p.url) lines.push(`   Source: ${p.url}`);
    });
    lines.push("");
  }

  return lines.join("\n");
}

export function buildCompleteJsonExport(topic: any, dossier: TrendDossierData): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      dossierRef: dossier.dossierRef,
      scope: {
        range: dossier.range,
        region: dossier.region,
        selectedState: dossier.selectedState,
      },
      summary: dossier,
      rawTopic: topic,
    },
    null,
    2
  );
}

export function downloadTextFile(filename: string, content: string, mimeType: string) {
  if (typeof window === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

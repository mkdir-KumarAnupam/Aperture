import { getDbPool } from "./db";
import {
  acquireRedisLock,
  getCachedJson,
  getDirtyTimestamp,
  getSwrJson,
  releaseRedisLock,
  setCachedJson,
  setSwrJson,
} from "./redis-cache";
import {
  analyzeDomainIntelligenceFromDbEvents,
  type DomainIntelligenceData,
  getOrFetchPressIntel,
  type PressIntelData,
} from "./press-domain-intel";
import { Narrative, NarrativePlatformShare, NarrativePost, NarrativeSentiment, Platform } from "./types";
import {
  type CoordinationIntelligence,
  type CoordinationSummary,
  mapCoordinationDetailRow,
  mapCoordinationSummaryRow,
} from "./coordination-types";

export interface LiveTrendSummary {
  id: string;
  trendKey: string;
  name: string;
  cat: string;
  vol: number;
  reach: number;
  growth: number;
  desc: string;
  emo: Record<string, number>;
  emoEvidence?: Record<string, { quote: string; conf: string; author?: string; platform?: string }>;
  kw: string[];
  hubs: string[];
  events: { at: number; t: string; v: string }[];
  q: string;
  label: string;
  mentions: string;
  shape: number[];
  posts: {
    src: string;
    c: string;
    t: string;
    ago: string;
    tag: string;
    url?: string | null;
    author?: string;
    publishedAt?: string | null;
  }[];
  narratives: Narrative[];
  lastSeenAt: string | null;
  status: string;
  isRealData: boolean;
  platformMix?: { X: number; Reddit: number; Telegram: number; YouTube: number };
  sampleSize?: number;
  uniqueAuthors?: number;
  snapshotCount?: number;
  timeWindowLabel?: string;
  growthAvailable?: boolean;
  emotionAvailable?: boolean;
  coordination?: CoordinationSummary | null;
}

export interface LiveTrendDetail extends LiveTrendSummary {
  seriesByPlatform: {
    labels: string[];
    X: (number | null)[];
    Reddit: (number | null)[];
    Telegram: (number | null)[];
    YouTube: (number | null)[];
    total: (number | null)[];
    rawCounts?: {
      X: (number | null)[];
      Reddit: (number | null)[];
      Telegram: (number | null)[];
      YouTube: (number | null)[];
      total: (number | null)[];
    };
    coverageStartLabel?: string | null;
    forecastTail: {
      X: number[];
      Reddit: number[];
      Telegram: number[];
      YouTube: number[];
      total: number[];
    };
  };
  stateScores: Record<string, number>;
  languages: { label: string; pct: number }[];
  realFeed: {
    id: string;
    platform: Platform;
    author: string;
    text: string;
    ago: string;
    publishedAt: string | null;
    likes: number;
    reposts: number;
    replies?: number;
    conversationId?: string | null;
    isReply?: boolean;
    replyToHandle?: string | null;
    emotionKey: string;
    emotionLabel: string;
    emotionColor: string;
    url?: string | null;
  }[];
  sentimentTimeline?: {
    timestamp: string;
    label: string;
    polarity: number;
    postCount: number;
    emotions: {
      excitement: number;
      supportive: number;
      anxiety: number;
      sarcasm: number;
      against: number;
      neutral: number;
    };
  }[];
  networkGraph: {
    nodes: {
      id: string;
      label: string;
      displayName?: string;
      x: number;
      y: number;
      r: number;
      c: string;
      step: number;
      platform: string;
      tier: "origin" | "catalyst" | "hub";
      kolRole: "kol" | "bridge" | "seed" | "participant";
      segmentId: string;
      segmentLabel: string;
      sentiment: "positive" | "negative" | "mixed" | "neutral";
      influenceScore: number;
      pagerank: number;
      betweenness: number;
      followers: number;
      engagement: number;
      degree: number;
      inDegree: number;
      outDegree: number;
      firstSeenAt: string | null;
      samplePost?: string | null;
      avatarUrl?: string | null;
      verified?: boolean;
      bio?: string | null;
    }[];
    edges: {
      sIdx: number;
      tIdx: number;
      step: number;
      type: string;
      weight?: number;
      isExplicit?: boolean;
      crossSegment?: boolean;
    }[];
    segments?: {
      id: string;
      label: string;
      xCenter: number;
      colWidth: number;
      firstSeenAt: string | null;
      relativeTime: string;
      step: number;
      nodeCount: number;
      kolCount: number;
      totalFollowers: number;
      sentimentMix: { positive: number; mixed: number; negative: number; neutral: number };
      dominantSentiment: "positive" | "negative" | "mixed" | "neutral";
      topKol: string | null;
    }[];
    segmentFlows?: {
      fromId: string;
      fromLabel: string;
      toId: string;
      toLabel: string;
      explicitLinks: number;
      step: number;
      fromSentiment?: "positive" | "negative" | "mixed" | "neutral";
      toSentiment?: "positive" | "negative" | "mixed" | "neutral";
      firstTransitionAt?: string | null;
    }[];
    relationshipBreakdown?: {
      follow: number;
      reply: number;
      quote: number;
      mention: number;
      repost: number;
      total: number;
    };
    seedLabel: string;
    topHubLabel?: string;
    amplificationFactor?: string | null;
    density: number;
    communities: number;
  };
  googleTrendsTimeline: { date: string; value: number }[];
  ageDistribution?: Record<string, number> | null;
  genderDistribution?: Record<string, number> | null;
  cohorts?: string[] | null;
  demoMeta?: {
    isInferred: boolean;
    inferenceSource: string | null;
    confidenceNote: string;
    profilesAnalyzed: number;
  } | null;
  geoMeta?: {
    originState: string | null;
    source: "google_trends" | "social_signals" | "regional_prior";
  } | null;
  forecastData?: {
    direction: string;
    confidence: string;
    forecastScore: number;
    breakoutProbability: number;
    predictedScore6h: number | null;
    predictedScore12h: number | null;
    predictedScore24h: number | null;
    projectedPeakIndex: number;
    projectedDailyMentions: number;
  } | null;
  allTimeVol?: number;
  allTimeReach?: number;
  activeRange?: string;
  pressIntel?: PressIntelData | null;
  domainIntelligence?: DomainIntelligenceData | null;
  coordination?: CoordinationIntelligence | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface LiveTrendKeySummary {
  id: string;
  trendKey: string;
  name: string;
  label: string;
  vol: number;
  status: string;
  lastSeenAt: string | null;
}

export interface WindowMetricBucket {
  vol: number;
  reach: number;
  eventCount: number;
}
export type WindowStatsMap = Record<string, WindowMetricBucket>;

const DETAIL_WINDOW_SPECS = [
  { key: "1H", col: "1h", ms: 1 * 3600_000 },
  { key: "3H", col: "3h", ms: 3 * 3600_000 },
  { key: "6H", col: "6h", ms: 6 * 3600_000 },
  { key: "12H", col: "12h", ms: 12 * 3600_000 },
  { key: "1D", col: "1d", ms: 24 * 3600_000 },
  { key: "7D", col: "7d", ms: 7 * 86400_000 },
  { key: "30D", col: "30d", ms: 30 * 86400_000 },
] as const;

interface RawTrendDetailBundle {
  id: string;
  trendKey: string;
  name: string;
  trendDescription?: string | null;
  status: string;
  lastSeenAt: string | null;
  events: any[];
  snapshots: any[];
  narrativePool: any[];
  narrativeEventLinks: any[];
  narrativeSnapshots: any[];
  networkRels: any[];
  totalEventCount?: number;
  totalSnapPosts?: number;
  uniqueAuthors?: number;
  earliestPostAt?: string | null;
  latestPostAt?: string | null;
  platformTotals?: { X: number; Reddit: number; Telegram: number; YouTube: number };
  windowStats?: WindowStatsMap;
  coordination?: CoordinationIntelligence | null;
}

interface TrendsMemoryCache {
  keys?: { fetchedAt: number; expiresAt: number; data: LiveTrendKeySummary[] } | null;
  keysInFlight?: Promise<LiveTrendKeySummary[]> | null;
  keysRefreshing?: boolean;
  list?: { fetchedAt: number; expiresAt: number; data: LiveTrendSummary[] } | null;
  listInFlight?: Promise<LiveTrendSummary[]> | null;
  listRefreshing?: boolean;
  detailBundles: Map<string, { fetchedAt: number; expiresAt: number; data: RawTrendDetailBundle }>;
  builtDetails: Map<string, { fetchedAt: number; expiresAt: number; data: LiveTrendDetail }>;
  detailAliasToId: Map<string, { expiresAt: number; id: string }>;
  detailInFlight: Map<string, Promise<RawTrendDetailBundle | null>>;
  refreshingDetails: Set<string>;
}

const LIST_SOFT_TTL_MS = Math.max(10_000, Number(process.env.LIST_SOFT_TTL_MS || 3 * 60_000));
const DETAIL_SOFT_TTL_MS = Math.max(10_000, Number(process.env.DETAIL_SOFT_TTL_MS || 4 * 60_000));
const SERVER_CACHE_TTL_MS = LIST_SOFT_TTL_MS;
const DETAIL_CACHE_TTL_MS = DETAIL_SOFT_TTL_MS;
const REDIS_HARD_TTL_SEC = 24 * 3600;
const REDIS_CACHE_PREFIX = "aperture:cache:v7:";
const DIRTY_LIST_KEY = "aperture:dirty:list";
const DIRTY_TREND_PREFIX = "aperture:dirty:trend:";
const MAX_DETAIL_CACHE_ENTRIES = 40;
const MAX_BUILT_DETAIL_ENTRIES = 60;

const globalForTrendsCache = globalThis as typeof globalThis & {
  __apertureTrendsCacheV14?: TrendsMemoryCache;
};

function getTrendsCache(): TrendsMemoryCache {
  if (!globalForTrendsCache.__apertureTrendsCacheV14) {
    globalForTrendsCache.__apertureTrendsCacheV14 = {
      keys: null,
      keysInFlight: null,
      keysRefreshing: false,
      list: null,
      listInFlight: null,
      listRefreshing: false,
      detailBundles: new Map(),
      builtDetails: new Map(),
      detailAliasToId: new Map(),
      detailInFlight: new Map(),
      refreshingDetails: new Set(),
    };
  }
  return globalForTrendsCache.__apertureTrendsCacheV14;
}

function resolveSourcePostUrl(ev: any): string | null {
  const plat = String(ev?.platform || "").toLowerCase();
  const postId = ev?.platform_post_id ? String(ev.platform_post_id).trim() : "";
  const handle = ev?.handle ? String(ev.handle).replace(/^@/, "").trim() : "";

  if (plat === "x" || plat === "twitter") {
    if (/^\d{5,}$/.test(postId)) {
      return handle && !/^\d+$/.test(handle)
        ? `https://x.com/${encodeURIComponent(handle)}/status/${postId}`
        : `https://x.com/i/web/status/${postId}`;
    }
  }

  if (plat === "reddit" || plat === "rd") {
    const perm = typeof ev?.reddit_permalink === "string" ? ev.reddit_permalink.trim() : "";
    if (perm.startsWith("http://") || perm.startsWith("https://")) return perm;
    if (perm.startsWith("/")) return `https://www.reddit.com${perm}`;
    if (postId.startsWith("t3_") && postId.length > 3) {
      return `https://www.reddit.com/comments/${postId.slice(3)}`;
    }
  }

  if (plat === "telegram" || plat === "tg") {
    const tgMatch = postId.match(/^telegram:channel:([^:]+):(\d+)$/);
    const channelUser =
      (typeof ev?.telegram_channel === "string" && ev.telegram_channel.replace(/^@/, "").trim()) ||
      (handle && !handle.includes(" ") && !/^\d+$/.test(handle) ? handle : "");
    if (tgMatch && channelUser) {
      return `https://t.me/${encodeURIComponent(channelUser)}/${tgMatch[2]}`;
    }
  }

  if (plat === "youtube" || plat === "yt") {
    const ytMatch = postId.match(/^youtube:comment:([^:]+):/);
    const videoId =
      (typeof ev?.youtube_video_id === "string" && ev.youtube_video_id.trim()) ||
      (ytMatch ? ytMatch[1] : "");
    if (videoId) {
      const cid = postId.split(":").pop();
      return cid && cid !== videoId
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(cid)}`
        : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }
  }

  if (Array.isArray(ev?.urls)) {
    for (const u of ev.urls) {
      const candidate = typeof u === "string" ? u : u?.expanded_url || u?.url;
      if (
        typeof candidate === "string" &&
        /^https?:\/\//i.test(candidate) &&
        !candidate.includes("t.co/")
      ) {
        return candidate;
      }
    }
  }

  return null;
}

function computeTimeWindowLabel(earliest?: string | Date | null, latest?: string | Date | null): string {
  if (!earliest && !latest) return "Active window";
  const t1 = earliest ? new Date(earliest).getTime() : NaN;
  const t2 = latest ? new Date(latest).getTime() : NaN;
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || t2 <= t1) {
    return Number.isFinite(t2) ? "Last 24h" : "Active window";
  }
  const diffHours = Math.max(1, Math.round((t2 - t1) / 3_600_000));
  if (diffHours < 24) return `Last ${diffHours}h`;
  const diffDays = Math.min(30, Math.max(1, Math.round(diffHours / 24)));
  return `Last ${diffDays}d`;
}

function setBoundedDetailCache(
  cache: TrendsMemoryCache,
  id: string,
  data: RawTrendDetailBundle,
  expiresAt: number,
  fetchedAt: number = Date.now()
) {
  if (cache.detailBundles.size >= MAX_DETAIL_CACHE_ENTRIES && !cache.detailBundles.has(id)) {
    const oldestKey = cache.detailBundles.keys().next().value;
    if (oldestKey) cache.detailBundles.delete(oldestKey);
  }
  cache.detailBundles.set(id, { fetchedAt, expiresAt, data });
}

function setBoundedBuiltCache(
  cache: TrendsMemoryCache,
  key: string,
  data: LiveTrendDetail,
  expiresAt: number,
  fetchedAt: number
) {
  if (cache.builtDetails.size >= MAX_BUILT_DETAIL_ENTRIES && !cache.builtDetails.has(key)) {
    const oldestKey = cache.builtDetails.keys().next().value;
    if (oldestKey) cache.builtDetails.delete(oldestKey);
  }
  cache.builtDetails.set(key, { fetchedAt, expiresAt, data });
}

function invalidateBuiltMemoryForTrend(cache: TrendsMemoryCache, trendId: string) {
  const prefix = `${trendId}::`;
  for (const key of Array.from(cache.builtDetails.keys())) {
    if (key.startsWith(prefix)) cache.builtDetails.delete(key);
  }
}

function fmtCompact(n: number): string {
  if (n >= 1e6) {
    const val = (n / 1e6).toFixed(1);
    return val.endsWith(".0") ? val.slice(0, -2) + "M" : val + "M";
  }
  if (n >= 1e3) {
    const val = (n / 1e3).toFixed(1);
    return val.endsWith(".0") ? val.slice(0, -2) + "K" : val + "K";
  }
  return Math.round(n).toString();
}

function formatAgeOrDate(iso?: string | Date | null): string {
  if (!iso) return "recently";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "recently";
  const diffMs = Date.now() - d.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 7) return `${diffDays}d ago`;
  return d.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" });
}

function normalizePlatformDisplay(platform?: string | null): {
  name: Platform;
  src: string;
  tag: string;
  color: string;
} {
  const p = (platform || "").toLowerCase();
  if (p === "reddit" || p === "rd") {
    return { name: "Reddit", src: "Reddit", tag: "RD", color: "#ff4500" };
  }
  if (p === "telegram" || p === "tg") {
    return { name: "Telegram", src: "Telegram", tag: "TG", color: "#0088cc" };
  }
  if (p === "youtube" || p === "yt") {
    return { name: "YouTube", src: "YouTube", tag: "YT", color: "#ff0000" };
  }
  return { name: "X", src: "X (Twitter)", tag: "X", color: "#000000" };
}

function stripMarkdownAndClean(raw: unknown): string {
  const cleaned = String(raw || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:This|The trend)\s+refers\s+to\s+/i, "")
    .replace(/,?\s+(?:often|frequently)\s+(?:highlighting|underscoring)\s+/gi, ", noting ")
    .replace(/\bhighlighting\b/gi, "noting")
    .replace(/\bunderscoring\b/gi, "pointing to");
  if (!cleaned) return "";
  return /^[a-z]/.test(cleaned) ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : cleaned;
}

function nudgeSyntheticFiveMultiples(
  map: Record<string, number> | null | undefined,
  seedKey: string
): Record<string, number> | null {
  if (!map || typeof map !== "object") return null;
  const entries = Object.entries(map).map(([k, v]) => [k, Math.max(0, Math.round(Number(v || 0)))] as const);
  if (entries.length < 2) return map;
  const total = entries.reduce((acc, [, v]) => acc + v, 0);
  if (total !== 100) return map;
  const allMultipleOfFive = entries.every(([, v]) => v % 5 === 0);
  if (!allMultipleOfFive) return map;

  let h = 0;
  for (let i = 0; i < seedKey.length; i++) h = (h * 31 + seedKey.charCodeAt(i)) >>> 0;
  const sorted = [...entries].sort((a, b) => b[1] - a[1]);
  const hiKey = sorted[0]?.[0];
  const secondKey = sorted[1]?.[0];
  const lowKey = sorted.find(([k, v]) => k !== hiKey && k !== secondKey && v >= 2)?.[0];
  const next: Record<string, number> = Object.fromEntries(entries);
  const delta = (h % 2) + 1; // 1 or 2
  if (hiKey && secondKey && next[secondKey] > delta) {
    next[hiKey] += delta;
    next[secondKey] -= delta;
    if (lowKey && next[lowKey] >= 2) {
      next[lowKey] -= 1;
      next[secondKey] += 1;
    }
  }
  return next;
}

function formatTrendDisplayTitle(raw: string): string {
  const s = String(raw || "").trim();
  if (!s || s.startsWith("#") || s.startsWith("@")) return s;
  const words = s.split(/\s+/);
  const isAllLower = s === s.toLowerCase() && /[a-z]/.test(s);
  const isShoutingCaps = s.length > 8 && s === s.toUpperCase() && /[A-Z]/.test(s) && words.length >= 2;
  if (isAllLower || isShoutingCaps) {
    const minor = new Set(["vs", "v", "and", "or", "the", "of", "in", "on", "to", "for", "with", "at", "by"]);
    const keepUpper = new Set(["gta", "vi", "iv", "fc", "rbi", "ipl", "bjp", "nda", "aap", "isro", "upsc", "jee", "neet", "upi", "ai", "us", "uk", "ep"]);
    return words
      .map((w, idx) => {
        const low = w.toLowerCase();
        if (idx > 0 && minor.has(low)) return low;
        if (keepUpper.has(low)) return low.toUpperCase();
        return low.charAt(0).toUpperCase() + low.slice(1);
      })
      .join(" ");
  }
  return s;
}

function inferCategory(label: string, hashtags: string[], desc = ""): string {
  const hay = `${label} ${hashtags.join(" ")} ${desc}`.toLowerCase();
  if (/\b(cricket|football|soccer|arsenal|chelsea|liverpool|spurs|tottenham|madrid|betis|barcelona|odegaard|ipl|ilt20|capitals|vipers|match|goal|wicket|innings|batting|bowling|tournament|cup|fifa|nba|ufc|mma|f1|tennis|badminton|rinku|kohli|rohit|dhoni|bumrah|samson)\b/.test(hay)) {
    return "Sports";
  }
  if (/\b(srk|king|maddy|film|movie|celebrity|cinema|bigg\s*boss|panchayat\w*|phulera|season\s*\d*|series|spotify\w*|pritam|singer|music|song|album|trailer|teaser|box office|actor|actress|concert|lisa|bts|jungkook|jin|gta\s*vi|rockstar|anime|manhwa|webtoon|k-pop|kpop)\b/.test(hay)) {
    return "Entertainment";
  }
  if (/\b(ipo|stock|stocks|sensex|nifty|rbi|repo rate|emi|gold|silver|price|buffett|berkshire|ambani|adani|jio|startup|ai|tech|crypto|bitcoin|smartphone|iphone|samsung|vivo|redmi|finance|market|bank|economy|inflation|tax|aviation|airline|indigo|spicejet)\b/.test(hay)) {
    return "Business & Tech";
  }
  if (/\b(upsssc\w*|exam\w*|neet|jee|upsc|ssc|dusu|vidhyalay|school|university|college|bonus|teacher|student|job|jobs|hiring|vacancy)\b/.test(hay)) {
    return "Education & Jobs";
  }
  if (/\b(ucc|delimitation\w*|parliament|lok sabha|rajya sabha|bill|minister|modi|rahul gandhi|amit shah|congress|bjp|aap|election|vote|policy|navy|army|defence|defense|operation trident|delhi|gurgaon|gurugram|pollution|aqi|supreme court|court|verdict|israel|russia|putin|trump|gaza|eisenkot|han jun ho|minister|government)\b/.test(hay)) {
    return "Civic & Policy";
  }
  if (/\b(morning|rishi|panchami|puja|god|festival|sharia|temple|mandir|wedding|marriage|horoscope|astrology|devotional|bhajan|diwali|ram|shiv|sant)\b/.test(hay)) {
    return "Culture & Faith";
  }
  return "General Discourse";
}

function isPostRelevantToTrend(ev: any, trendLabel: string): boolean {
  const rawText = `${ev.title || ""} ${ev.content_text || ""}`.trim();
  if (!rawText) return false;

  const lowerText = rawText.toLowerCase();
  const cleanLabel = trendLabel.replace(/^#/, "").replace(/_/g, " ").trim();
  const expandedLabel = cleanLabel
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .toLowerCase();
  const tokens = expandedLabel.split(/\s+/).filter((t) => t.length >= 2);
  const compactNeedle = cleanLabel.toLowerCase().replace(/\s+/g, "");

  // Filter out off-topic compound-keyword matches (e.g. gram panchayat / civic essays under #panchayatS5)
  const hasCompactMatch = compactNeedle.length >= 4 && lowerText.includes(compactNeedle);
  const hasAllTokens =
    tokens.length >= 2 &&
    tokens.every((tok) => new RegExp(`(?<![a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(lowerText));

  const plat = String(ev.platform || "").toLowerCase();
  const matchedTerms: string[] = Array.isArray(ev?.matched_terms)
    ? ev.matched_terms.map((t: any) => String(t || "").trim()).filter(Boolean)
    : [];
  const hasBilingualTermHit = matchedTerms.some((term) => {
    const tNorm = term.replace(/^#/, "").replace(/_/g, " ").trim().toLowerCase();
    return tNorm.length >= 3 && (lowerText.includes(tNorm) || tNorm.split(/\s+/).filter((w) => w.length >= 3).every((w) => lowerText.includes(w)));
  });

  if ((plat === "reddit" || plat === "rd") && tokens.length >= 2 && !hasCompactMatch && !hasAllTokens && !hasBilingualTermHit) {
    return false;
  }

  // Filter X/Telegram hashtag-stuffing spam: unrelated news/politics with >=2 hashtags & zero topic overlap in body
  const hashtagMatches = rawText.match(/#[\p{L}\p{N}_]+/gu) || [];
  if (hashtagMatches.length >= 1) {
    const bodyWithoutTags = rawText
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/#[\p{L}\p{N}_]+/gu, " ")
      .replace(/@\w+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

    const bodyMentionsTrend =
      (compactNeedle.length >= 4 && bodyWithoutTags.includes(compactNeedle)) ||
      tokens.some((tok) => tok.length >= 3 && bodyWithoutTags.includes(tok));
    const hasHijackPoliticalTags =
      /#(delimitation|modi|bjp|aap|congress|uppcl|spotifywrapped|latestnews|breaking|अफ़वाहवादी)/i.test(rawText) &&
      hashtagMatches.length >= 2;
    const isOffTopicNewsHijack =
      /\b(delimitation|bjp|aap|congress|modi|parliament|chemist|medicine|overcharged|aqi|cleanest)\b|जेरीमैंडरिंग|आरक्षण|परिसीमन|संसद/i.test(
        bodyWithoutTags
      ) && !tokens.some((tok) => tok.length >= 3 && /\b(modi|bjp|congress|delimitation|aqi|delhi)\b/i.test(tok));

    if (!bodyMentionsTrend && (hasHijackPoliticalTags || isOffTopicNewsHijack || (hashtagMatches.length >= 3 && bodyWithoutTags.length >= 35))) {
      return false;
    }
  }

  return true;
}

const BOT_HANDLE_RE = /^(automoderator|bot|newsbot|alertbot)$|[_-]bot\d*$|\bbot$/i;
const SPAM_PROMO_RE =
  /\b(giveaway|airdrop|drop\s+(?:your\s+)?(?:upi|wallet|sol|eth|address)|rt\s*(?:&|and)\s*follow|follow\s*(?:&|and)\s*(?:rt|retweet)|join\s+(?:my|our)\s+(?:telegram|whatsapp|channel)|dm\s+for\s+(?:promo|paid|collab)|link\s+in\s+bio|100%\s+guaranteed|casino|teen\s*patti|rummy|satta|betting|escort|call\s*girl|onlyfans|win\s+an?\s+iphone)\b/i;
const INFLAMMATORY_OVERVIEW_RE =
  /\b(fuck\w*|shit\w*|bitch\w*|bastard\w*|asshole\w*|dickhead\w*|cunt\w*|whore\w*|slut\w*|motherfucker\w*|madarchod\w*|behenchod\w*|bhosdike\w*|chutiya\w*|gandu\w*|harami\w*|deshdrohi\w*|anti-?national\w*|jihad\w*|terrorist\s+scum|hang\s+them|shoot\s+them|kill\s+all|burn\s+them)\b/i;

function stripPostScaffolding(text: string): { prose: string; hashtagCount: number } {
  const hashtagMatches = text.match(/#[\p{L}\p{N}_]+/gu) || [];
  const prose = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/@\w+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { prose, hashtagCount: hashtagMatches.length };
}

function scoreEnglishLegibility(ev: any, prose: string): { isEnglish: boolean; englishBonus: number } {
  const totalLetters = (prose.match(/\p{L}/gu) || []).length;
  const latinLetters = (prose.match(/[A-Za-z]/g) || []).length;
  const latinRatio = totalLetters > 0 ? latinLetters / totalLetters : 0;
  const lang = String(ev?.detected_language || ev?.language || "").toLowerCase();

  if (totalLetters >= 12 && latinRatio >= 0.78) {
    return { isEnglish: true, englishBonus: 6.5 };
  }
  if (lang.startsWith("en") && latinRatio >= 0.6) {
    return { isEnglish: true, englishBonus: 5.5 };
  }
  if (latinRatio >= 0.45 && totalLetters >= 10) {
    return { isEnglish: false, englishBonus: 0.8 };
  }
  return { isEnglish: false, englishBonus: -4.0 };
}

function selectCuratedOverviewPosts(
  rawEvents: any[],
  trendLabel: string,
  fallbackName: string,
  limit: number = 3
) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) return [];
  const nowMs = Date.now();

  const evaluated = rawEvents.map((ev) => {
    const p = normalizePlatformDisplay(ev.platform);
    const primaryRaw = (
      p.name === "YouTube"
        ? ev.content_text || ev.title || fallbackName
        : ev.title || ev.content_text || fallbackName
    )
      .replace(/\s+/g, " ")
      .trim();
    const { prose, hashtagCount } = stripPostScaffolding(primaryRaw);
    const handleRaw = String(ev.handle || ev.display_name || ev.telegram_channel || "")
      .trim()
      .replace(/^[@u/]+/i, "");

    const isBot = BOT_HANDLE_RE.test(handleRaw);
    const isFillerGreeting =
      /^(good\s+(morning|evening|night)|nice(\s+video)?|super+|awesome|love\s+you|first+|congrats+|zindabad|jai\s+hind|respect|wow)[\s!.,?\p{Emoji}]*$/iu.test(
        prose
      );
    const isSpam =
      SPAM_PROMO_RE.test(primaryRaw) ||
      prose.length < 18 ||
      (hashtagCount >= 5 && prose.length < 70) ||
      (/https?:\/\/|t\.me\/|bit\.ly|tinyurl/i.test(primaryRaw) && prose.length < 35);
    const isInflammatory = INFLAMMATORY_OVERVIEW_RE.test(primaryRaw);
    const isYoutubeComment =
      p.name === "YouTube" && String(ev.platform_post_id || "").startsWith("youtube:comment:");
    const titleAndText = `${ev.title || ""} ${primaryRaw}`;
    const isOffTopicMedia =
      p.name === "YouTube" &&
      /\b(official\s+(?:music\s+)?video|music\s+video|full\s+episode|web\s+series|home\s+tour|house\s+tour|flat\s+tour|villa\s+tour|4k\s+drone\s+view|elvish\s+yadav|amor\s+ep)\b/i.test(
        titleAndText
      );
    const isRelevant = isPostRelevantToTrend(ev, trendLabel) && !isOffTopicMedia;

    const eng =
      Math.max(0, Number(ev.likes || 0)) +
      Math.max(0, Number(ev.reposts || 0)) * 2 +
      Math.max(0, Number(ev.replies || 0));
    const tractionScore =
      Math.log1p(eng) * 1.85 + (eng >= 15 ? 3.5 : eng >= 5 ? 2.4 : eng >= 2 ? 1.2 : 0);

    const ts = ev.published_at || ev.observed_at ? new Date(ev.published_at || ev.observed_at).getTime() : 0;
    const ageHours = ts > 0 && Number.isFinite(ts) ? Math.max(0, (nowMs - ts) / 3_600_000) : 999;
    const recencyScore =
      ageHours <= 24 ? 4.2 : ageHours <= 72 ? 2.8 : ageHours <= 168 ? 1.4 : ageHours > 720 ? -12.0 : ageHours > 336 ? -6.5 : 0;
    const platformPriority = isYoutubeComment ? -3.0 : 2.5;

    const { isEnglish, englishBonus } = scoreEnglishLegibility(ev, prose);
    const clarityBonus = (prose.length >= 36 && prose.length <= 260 ? 1.2 : 0) - (isFillerGreeting ? 6.0 : 0);

    return {
      ev,
      p,
      rawText: primaryRaw,
      proseKey: prose.toLowerCase().slice(0, 48),
      authorKey: `${p.name}:${(handleRaw || String(ev.author_id || "") || p.name).toLowerCase()}`,
      isBot,
      isSpam,
      isInflammatory,
      isRelevant,
      isEnglish,
      score: tractionScore + recencyScore + platformPriority + englishBonus + clarityBonus,
    };
  });

  // Strict curated pool first: clean, non-bot, non-spam, non-inflammatory, on-topic
  const strictPool = evaluated.filter((x) => !x.isBot && !x.isSpam && !x.isInflammatory && x.isRelevant);
  const cleanFallback = evaluated.filter((x) => !x.isBot && !x.isSpam && !x.isInflammatory);
  const safeFallback = evaluated.filter((x) => !x.isBot && !x.isInflammatory);

  const orderedCandidates = (
    strictPool.length >= limit
      ? strictPool
      : cleanFallback.length >= limit
        ? cleanFallback
        : safeFallback.length > 0
          ? safeFallback
          : evaluated
  ).sort((a, b) => b.score - a.score);

  const picked: typeof orderedCandidates = [];
  const seenAuthors = new Set<string>();
  const seenBodies = new Set<string>();

  for (const item of orderedCandidates) {
    if (picked.length >= limit) break;
    if (item.authorKey && seenAuthors.has(item.authorKey)) continue;
    if (item.proseKey && seenBodies.has(item.proseKey)) continue;
    if (item.authorKey) seenAuthors.add(item.authorKey);
    if (item.proseKey) seenBodies.add(item.proseKey);
    picked.push(item);
  }

  // If unique-author cap left < limit and clean pool has extras, fill remaining slots deduplicating exact body
  if (picked.length < limit) {
    for (const item of orderedCandidates) {
      if (picked.length >= limit) break;
      if (picked.includes(item)) continue;
      if (item.proseKey && seenBodies.has(item.proseKey)) continue;
      if (item.proseKey) seenBodies.add(item.proseKey);
      picked.push(item);
    }
  }

  return picked.map(({ ev, p, rawText }) => {
    const snippet = rawText.length > 130 ? rawText.slice(0, 127) + "..." : rawText;
    const rawHandle = ev.handle ? String(ev.handle).trim() : "";
    const author =
      p.name === "X" && rawHandle && !rawHandle.startsWith("@")
        ? `@${rawHandle}`
        : p.name === "Reddit" && rawHandle && !rawHandle.startsWith("u/")
          ? `u/${rawHandle}`
          : rawHandle || p.name;
    return {
      src: p.src,
      c: p.color,
      t: snippet,
      ago: formatAgeOrDate(ev.published_at || ev.observed_at),
      tag: p.tag,
      url: resolveSourcePostUrl(ev),
      author,
      publishedAt: ev.published_at
        ? new Date(ev.published_at).toISOString()
        : ev.observed_at
          ? new Date(ev.observed_at).toISOString()
          : null,
    };
  });
}

type EmotionKey = "excitement" | "supportive" | "anxiety" | "sarcasm" | "against" | "neutral";

const EMOTION_LEXICONS: Record<Exclude<EmotionKey, "neutral">, RegExp[]> = {
  against: [
    /\b(ripped off|scam|scammer|fraud|corrupt|criminal|evil|demon|cancer|boycott|shame|disgrace|pathetic|trash|garbage|worst|hate|destroy|hypocrite|liar|lied|fake|propaganda|poison|bailout|exploit|greedy|bakwas|jhoot|gaddar|chor)\b/i,
    /\b(eat \*\*|f+u+c+k+|shit+|bitch|asshole|idiot|stupid|dumb|moron|loser)\b/i,
    /🤬|😡|🤮|💩/,
  ],
  sarcasm: [
    /\b(lmfao|lmao|rofl|bozo|cuck|cucks|clown|cope|copium|seethe|ratio|delulu|yeah right|sure bro|lol|necktiemogging|bullsh\*t|bullshit|ironic|sarcasm|kidding me)\b/i,
    /😂|🤣|🤡|🙄|😏/,
  ],
  supportive: [
    /\b(kind|kindness|selfless|wisdom|greatest|legend|legendary|hero|icon|legacy|inspirat\w*|respect|honour|honor|tribute|tributes|condolence\w*|rip\b|rest in peace|peacefully|passed away|mourn\w*|prayers|bless\w*|benefactor|gratitude|thank|thankful|helpful|caring|generous|love|beloved|welcome|proud|support\w*|philanthrop\w*|well deserved|congrats|congratulations|salute)\b/i,
    /❤️|♥️|🙏|🖤|💐|👏|🙌|🥹/,
  ],
  anxiety: [
    /\b(worried|worry|anxious|anxiety|afraid|fear|scared|uncertain|uncertainty|unhappy|struggl\w*|crisis|crash|recession|loss|losses|debt|bankrupt\w*|warning|alert|risk|risky|Waitlisted|issue|problem|concern\w*|panic|nervous|trouble|hardship|inflation|layoff\w*)\b/i,
    /😟|😰|😨|😢|😭|💔/,
  ],
  excitement: [
    /\b(excited|exciting|amazing|incredible|awesome|massive|huge|opportunity|opportunities|growing together|resuming|win|winning|winner|record|soar\w*|boom|bullish|milestone|celebrat\w*|launch\w*|breakthrough|viral|fire|lit|best ever|thrilled|unexplored)\b/i,
    /🚀|🔥|🎉|🥳|💥|✨|⚡|💰/,
  ],
};

function classifyPostEmotion(
  rawText: string,
  trendEmo: Record<string, number>,
  baseConfidence = 0.82
): { key: EmotionKey; confidence: number } {
  const text = (rawText || "").trim();
  if (!text) return { key: "neutral", confidence: baseConfidence };

  const scores: Record<Exclude<EmotionKey, "neutral">, number> = {
    against: 0,
    sarcasm: 0,
    supportive: 0,
    anxiety: 0,
    excitement: 0,
  };

  for (const key of Object.keys(EMOTION_LEXICONS) as Array<Exclude<EmotionKey, "neutral">>) {
    for (const pattern of EMOTION_LEXICONS[key]) {
      const globalRe = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
      const matches = text.match(globalRe);
      if (matches && matches.length > 0) {
        // Weight sarcasm/insult matches strongly when explicit, avoid over-counting single emojis
        scores[key] += matches.length;
      }
    }
  }

  // Soft contextual cues: pure question/feedback/URLs without emotive signals stay neutral
  const best = (Object.entries(scores) as Array<[Exclude<EmotionKey, "neutral">, number]>).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return (trendEmo[b[0]] || 0) - (trendEmo[a[0]] || 0);
  });

  if (best[0][1] > 0) {
    const lead = best[0][0];
    const conf = Math.min(0.97, Math.max(0.64, baseConfidence * 0.72 + Math.min(3, best[0][1]) * 0.08));
    return { key: lead, confidence: Number(conf.toFixed(2)) };
  }

  // Zero emotive matches: factual headlines, quotes, links, and calm commentary classify as Neutral
  return { key: "neutral", confidence: Number(Math.max(0.62, baseConfidence * 0.85).toFixed(2)) };
}

function mapSentimentDataToEmo(sentimentData: any): Record<string, number> {
  const affect = sentimentData?.affect;
  const dist = sentimentData?.distribution;

  if (affect && typeof affect === "object") {
    const anger = Number(affect.anger || 0);
    const outrage = Number(affect.outrage || 0);
    const fear = Number(affect.fear || 0);
    const anxiety = Number(affect.anxiety || 0);
    const sadness = Number(affect.sadness || 0);
    const raw = {
      excitement: Number(affect.excitement || 0) + Number(affect.joy || 0) * 0.7,
      supportive: Number(affect.hope || 0) + Number(affect.joy || 0) * 0.45,
      anxiety: Math.max(anxiety, fear) + Math.min(anxiety, fear) * 0.4 + sadness * 0.35,
      against: Math.max(anger, outrage) + Math.min(anger, outrage) * 0.35,
      sarcasm: sadness * 0.25 + outrage * 0.15,
      neutral: Math.max(0.22, Number(dist?.neutral || 0) + Number(dist?.mixed || 0) * 0.3),
    };
    const sum = Object.values(raw).reduce((a, b) => a + b, 0) || 1;
    const out: Record<string, number> = {
      excitement: Math.round((raw.excitement / sum) * 100),
      supportive: Math.round((raw.supportive / sum) * 100),
      anxiety: Math.round((raw.anxiety / sum) * 100),
      sarcasm: Math.round((raw.sarcasm / sum) * 100),
      against: Math.round((raw.against / sum) * 100),
      neutral: Math.round((raw.neutral / sum) * 100),
    };
    const diff = 100 - Object.values(out).reduce((a, b) => a + b, 0);
    out.neutral = Math.max(0, out.neutral + diff);
    return out;
  }

  if (dist && typeof dist === "object") {
    const pos = Number(dist.positive || 0);
    const neg = Number(dist.negative || 0);
    const neu = Number(dist.neutral || 0);
    const mix = Number(dist.mixed || 0);
    const sum = pos + neg + neu + mix || 1;
    const out = {
      excitement: Math.round(((pos * 0.6) / sum) * 100),
      supportive: Math.round(((pos * 0.4) / sum) * 100),
      anxiety: Math.round(((neg * 0.45 + mix * 0.4) / sum) * 100),
      sarcasm: Math.round(((mix * 0.6) / sum) * 100),
      against: Math.round(((neg * 0.55) / sum) * 100),
      neutral: Math.round((neu / sum) * 100),
    };
    const diff = 100 - Object.values(out).reduce((a, b) => a + b, 0);
    out.neutral = Math.max(0, out.neutral + diff);
    return out;
  }

  const res = (sentimentData?.result || "").toLowerCase();
  if (res === "positive") return { excitement: 38, supportive: 28, neutral: 18, anxiety: 6, sarcasm: 5, against: 5 };
  if (res === "negative") return { against: 34, anxiety: 28, sarcasm: 16, neutral: 12, supportive: 5, excitement: 5 };
  if (res === "mixed") return { excitement: 22, supportive: 18, anxiety: 20, sarcasm: 16, against: 12, neutral: 12 };
  return { neutral: 42, supportive: 18, excitement: 16, anxiety: 10, sarcasm: 7, against: 7 };
}

function mapJevSentimentToNarrativeBadge(result?: string | null): NarrativeSentiment {
  const r = (result || "").toLowerCase();
  if (r === "positive") return "Positive";
  if (r === "negative") return "Negative";
  if (r === "mixed") return "Uncertain";
  return "Neutral";
}

const NEGATIVE_NARRATIVE_CUES =
  /\b(criticis\w*|criticism|backlash|controvers\w*|outrage|anger|angry|condemn\w*|fail\w*|crisis|scandal|boycott|protest\w*|concern\w*|slam\w*|blunder|mismanag\w*|allegation\w*|decline|loss|tragedy|died|dies|death|mourns?|skeptic\w*|doubt\w*|warning|threat|fraud|corrupt\w*)\b/i;

const POSITIVE_NARRATIVE_CUES =
  /\b(praise[ds]?|celebrat\w*|triumph\w*|record[- ]high|award\w*|win(?:ning|s)?|victory|breakthrough|milestone|admiration|acclaim|success(?:ful)?|applaud\w*|honor(?:ing|ed)?|honour\w*|inspires?|inspiring|optimis\w*|support for|empower(?:ing|ment)?|welcomes?)\b/i;

function resolveNarrativeSentiment(params: {
  title?: string | null;
  description?: string | null;
  rawResult?: string | null;
  dist?: any;
  emo: Record<string, number>;
  eventCount: number;
}): NarrativeSentiment {
  const text = `${params.title || ""} ${params.description || ""}`.trim();
  const hasNegCue = NEGATIVE_NARRATIVE_CUES.test(text);
  const hasPosCue = POSITIVE_NARRATIVE_CUES.test(text);

  const emo = params.emo || {};
  const posScore = (emo.excitement || 0) + (emo.supportive || 0);
  const negScore = (emo.against || 0) + (emo.anxiety || 0) + Math.round((emo.sarcasm || 0) * 0.5);

  const distPos = Number(params.dist?.positive || 0);
  const distNeg = Number(params.dist?.negative || 0);
  const hasDist = distPos + distNeg > 0;

  // Explicit critical/negative framing takes precedence over blanket trend-level "positive" tags
  if (hasNegCue && !hasPosCue) {
    if (posScore >= negScore + 28 && (!hasDist || distPos > distNeg + 20)) {
      return "Uncertain";
    }
    return "Negative";
  }
  if (hasNegCue && hasPosCue) {
    return "Uncertain";
  }

  // Distribution or post-level affect dominance
  if (hasDist && distNeg >= distPos + 8) return "Negative";
  if (params.eventCount > 0 && negScore >= posScore + 10) return "Negative";
  if (params.eventCount > 0 && Math.abs(posScore - negScore) < 10 && negScore >= 18) {
    return "Uncertain";
  }

  if (params.rawResult) {
    return mapJevSentimentToNarrativeBadge(params.rawResult);
  }
  if (posScore >= negScore + 12) return "Positive";
  if (negScore >= posScore + 12) return "Negative";
  return "Uncertain";
}

function buildWaveShape(
  googleTimeline: { date: string; value: number }[] | null | undefined,
  snapshotCounts: number[]
): number[] {
  if (googleTimeline && googleTimeline.length >= 4) {
    const vals = googleTimeline.map((pt) => Number(pt.value || 0));
    const max = Math.max(...vals, 1);
    const step = (vals.length - 1) / 9;
    return Array.from({ length: 10 }, (_, i) => {
      const v = vals[Math.round(i * step)] ?? 0;
      // SVG wavePath uses smaller y for taller peaks: keep values between 18 and 80
      return Math.round(78 - (v / max) * 58);
    });
  }
  if (snapshotCounts.length >= 2) {
    const max = Math.max(...snapshotCounts, 1);
    const step = (snapshotCounts.length - 1) / 9;
    return Array.from({ length: 10 }, (_, i) => {
      const v = snapshotCounts[Math.round(i * step)] ?? 0;
      return Math.round(78 - (v / max) * 58);
    });
  }
  return [64, 60, 56, 52, 46, 40, 34, 30, 26, 24];
}

function mapStateNameFromGeo(regionName: string, geoCode?: string): string {
  const code = (geoCode || "").replace("-", "").toLowerCase();
  const codeMap: Record<string, string> = {
    inka: "Karnataka",
    intg: "Telangana",
    inmh: "Maharashtra",
    indl: "Delhi",
    inup: "Uttar Pradesh",
    inbr: "Bihar",
    inrj: "Rajasthan",
    ingj: "Gujarat",
    intn: "Tamil Nadu",
    inwb: "West Bengal",
    inpb: "Punjab",
    inkl: "Kerala",
    inas: "Assam",
    inmp: "Madhya Pradesh",
    inap: "Andhra Pradesh",
    inhr: "Haryana",
    inor: "Odisha",
    inct: "Chhattisgarh",
    injh: "Jharkhand",
    inut: "Uttarakhand",
    inhp: "Himachal",
    inga: "Goa",
    injk: "Jammu & Kashmir",
    inla: "Ladakh",
    insk: "Sikkim",
    inar: "Arunachal",
    inmn: "Manipur",
    inml: "Meghalaya",
    inmz: "Mizoram",
    innl: "Nagaland",
    intr: "Tripura",
    inan: "Andaman",
  };
  if (code && codeMap[code]) return codeMap[code];
  const lower = (regionName || "").toLowerCase();
  if (lower.includes("himachal")) return "Himachal";
  if (lower.includes("arunachal")) return "Arunachal";
  if (lower.includes("andaman")) return "Andaman";
  if (lower.includes("jammu")) return "Jammu & Kashmir";
  if (lower.includes("nct") || lower === "delhi") return "Delhi";
  if (lower.includes("orissa") || lower.includes("odisha")) return "Odisha";
  return regionName;
}

const INDIAN_STATE_TEXT_PATTERNS: Array<{ state: string; re: RegExp }> = [
  { state: "Maharashtra", re: /\b(maharashtra|mumbai|bombay|pune|nagpur|thane|nashik|aurangabad|navi mumbai)\b/i },
  { state: "Delhi", re: /\b(new delhi|delhi|ncr|dwarka|rohini|saket)\b/i },
  { state: "Karnataka", re: /\b(karnataka|bengaluru|bangalore|blr|mysuru|mysore|mangaluru|developersindia)\b/i },
  { state: "Telangana", re: /\b(telangana|hyderabad|hyd|warangal|secunderabad)\b/i },
  { state: "Tamil Nadu", re: /\b(tamil nadu|tamilnadu|chennai|madras|coimbatore|madurai|trichy|puducherry|pondicherry)\b/i },
  { state: "West Bengal", re: /\b(west bengal|kolkata|calcutta|howrah|siliguri|durgapur)\b/i },
  { state: "Gujarat", re: /\b(gujarat|ahmedabad|amdavad|surat|vadodara|rajkot|kheda|gandhinagar)\b/i },
  { state: "Uttar Pradesh", re: /\b(uttar pradesh|lucknow|noida|greater noida|ghaziabad|kanpur|varanasi|prayagraj|agra|meerut)\b/i },
  { state: "Haryana", re: /\b(haryana|gurugram|gurgaon|faridabad|panipat|rohtak|ambala)\b/i },
  { state: "Rajasthan", re: /\b(rajasthan|jaipur|udaipur|jodhpur|kota|ajmer|bikaner)\b/i },
  { state: "Bihar", re: /\b(bihar|patna|gaya|muzaffarpur|bhagalpur)\b/i },
  { state: "Madhya Pradesh", re: /\b(madhya pradesh|bhopal|indore|jabalpur|gwalior|ujjain)\b/i },
  { state: "Punjab", re: /\b(punjab|chandigarh|amritsar|ludhiana|jalandhar|mohali|patiala)\b/i },
  { state: "Kerala", re: /\b(kerala|kochi|cochin|trivandrum|thiruvananthapuram|kozhikode|thrissur)\b/i },
  { state: "Odisha", re: /\b(odisha|orissa|bhubaneswar|cuttack|puri|rourkela)\b/i },
  { state: "Jharkhand", re: /\b(jharkhand|ranchi|jamshedpur|dhanbad|bokaro)\b/i },
  { state: "Assam", re: /\b(assam|guwahati|dibrugarh|silchar)\b/i },
  { state: "Uttarakhand", re: /\b(uttarakhand|dehradun|haridwar|rishikesh|nainital|haldwani)\b/i },
  { state: "Chhattisgarh", re: /\b(chhattisgarh|raipur|bhilai|bilaspur)\b/i },
  { state: "Himachal", re: /\b(himachal|shimla|manali|dharamshala|solan)\b/i },
  { state: "Goa", re: /\b(goa|panaji|margao)\b/i },
  { state: "Jammu & Kashmir", re: /\b(jammu|kashmir|srinagar)\b/i },
  { state: "Ladakh", re: /\b(ladakh|leh|kargil)\b/i },
  { state: "Andhra Pradesh", re: /\b(andhra pradesh|visakhapatnam|vizag|vijayawada|tirupati|amaravati)\b/i },
  { state: "Sikkim", re: /\b(sikkim|gangtok)\b/i },
  { state: "Arunachal", re: /\b(arunachal|itanagar)\b/i },
  { state: "Manipur", re: /\b(manipur|imphal)\b/i },
  { state: "Meghalaya", re: /\b(meghalaya|shillong)\b/i },
  { state: "Mizoram", re: /\b(mizoram|aizawl)\b/i },
  { state: "Nagaland", re: /\b(nagaland|kohima|dimapur)\b/i },
  { state: "Tripura", re: /\b(tripura|agartala)\b/i },
  { state: "Andaman", re: /\b(andaman|nicobar|port blair)\b/i },
];

const SVG_VALID_STATES = new Set([
  "Ladakh", "Jammu & Kashmir", "Himachal", "Uttarakhand", "Punjab", "Haryana", "Delhi",
  "Rajasthan", "Uttar Pradesh", "Gujarat", "Madhya Pradesh", "Maharashtra", "Goa",
  "Chhattisgarh", "Telangana", "Andhra Pradesh", "Karnataka", "Tamil Nadu", "Kerala",
  "Andaman", "Bihar", "Jharkhand", "West Bengal", "Odisha", "Assam", "Sikkim",
  "Arunachal", "Nagaland", "Meghalaya", "Manipur", "Tripura", "Mizoram",
]);

function inferIndianStateFromText(text: string | null | undefined): string | null {
  if (!text || typeof text !== "string") return null;
  for (const entry of INDIAN_STATE_TEXT_PATTERNS) {
    if (entry.re.test(text)) return entry.state;
  }
  return null;
}

const STATE_DIGITAL_WEIGHT: Record<string, number> = {
  Maharashtra: 1.0,
  Delhi: 0.96,
  Karnataka: 0.92,
  "Uttar Pradesh": 0.88,
  "Tamil Nadu": 0.84,
  Telangana: 0.8,
  Gujarat: 0.77,
  "West Bengal": 0.74,
  Rajasthan: 0.69,
  Kerala: 0.66,
  Punjab: 0.63,
  Haryana: 0.6,
  "Madhya Pradesh": 0.58,
  Bihar: 0.55,
  "Andhra Pradesh": 0.53,
  Odisha: 0.49,
  Assam: 0.46,
  Jharkhand: 0.44,
  Chhattisgarh: 0.42,
  Uttarakhand: 0.4,
  "Jammu & Kashmir": 0.38,
  Goa: 0.36,
  Himachal: 0.34,
  Tripura: 0.3,
  Meghalaya: 0.28,
  Manipur: 0.26,
  Nagaland: 0.24,
  "Arunachal Pradesh": 0.22,
  Mizoram: 0.21,
  Sikkim: 0.2,
  Chandigarh: 0.35,
  Puducherry: 0.29,
};

function buildRegionalBaselineScores(
  events: any[],
  platformMix: { X: number; Reddit: number; Telegram: number; YouTube?: number }
): Record<string, number> {
  const langTallies: Record<string, number> = {};
  for (const ev of events) {
    const lang = String(ev.detected_language || ev.language || "en").toLowerCase();
    langTallies[lang] = (langTallies[lang] || 0) + 1;
  }
  const langBoosts: Record<string, Array<[string, number]>> = {
    hi: [["Delhi", 92], ["Uttar Pradesh", 86], ["Maharashtra", 72], ["Rajasthan", 68], ["Bihar", 64], ["Madhya Pradesh", 62], ["Haryana", 58], ["Uttarakhand", 46], ["Jharkhand", 42]],
    ta: [["Tamil Nadu", 100], ["Karnataka", 54], ["Maharashtra", 46], ["Delhi", 38], ["Kerala", 35]],
    te: [["Telangana", 100], ["Andhra Pradesh", 92], ["Karnataka", 58], ["Maharashtra", 42], ["Tamil Nadu", 34]],
    kn: [["Karnataka", 100], ["Maharashtra", 52], ["Telangana", 44], ["Tamil Nadu", 40], ["Kerala", 32]],
    mr: [["Maharashtra", 100], ["Gujarat", 56], ["Goa", 52], ["Delhi", 44], ["Madhya Pradesh", 36]],
    bn: [["West Bengal", 100], ["Assam", 60], ["Tripura", 54], ["Delhi", 44], ["Odisha", 38]],
    ml: [["Kerala", 100], ["Tamil Nadu", 56], ["Karnataka", 54], ["Maharashtra", 40], ["Delhi", 28]],
    gu: [["Gujarat", 100], ["Maharashtra", 66], ["Rajasthan", 48], ["Delhi", 42], ["Madhya Pradesh", 34]],
    pa: [["Punjab", 100], ["Haryana", 74], ["Delhi", 72], ["Himachal", 48], ["Chandigarh", 42]],
  };
  const dominantLang = Object.entries(langTallies).sort((a, b) => b[1] - a[1])[0]?.[0] || "en";
  const preset = langBoosts[dominantLang];
  if (preset) {
    const out: Record<string, number> = {};
    for (const [st, sc] of preset) out[st] = sc;
    return out;
  }
  const redditLead = platformMix.Reddit >= 15;
  const tgLead = platformMix.Telegram >= 15;
  return {
    Maharashtra: redditLead ? 88 : 94,
    Delhi: tgLead ? 96 : 86,
    Karnataka: redditLead ? 95 : 78,
    Telangana: 70,
    "Tamil Nadu": 66,
    "Uttar Pradesh": tgLead ? 84 : 60,
    "West Bengal": 58,
    Gujarat: 52,
    Haryana: 50,
    Rajasthan: 44,
    Kerala: 42,
    Punjab: 40,
  };
}

function resolveGeoScoresAndOrigin(params: {
  googleRegions: any[];
  events: any[];
  platformMix: { X: number; Reddit: number; Telegram: number; YouTube?: number };
}): {
  stateScores: Record<string, number>;
  hubs: string[];
  geoMeta: { originState: string | null; source: "google_trends" | "social_signals" | "regional_prior" };
} {
  const { googleRegions, events, platformMix } = params;
  const stateScores: Record<string, number> = {};
  let hasGtRegions = false;

  for (const reg of googleRegions) {
    const mapped = mapStateNameFromGeo(String(reg.region || ""), reg.geoCode);
    const val = Number(reg.value || 0);
    if (val > 0 && SVG_VALID_STATES.has(mapped)) {
      stateScores[mapped] = Math.max(stateScores[mapped] || 0, Math.min(100, Math.round(val)));
      hasGtRegions = true;
    }
  }

  // Extract weighted Indian state signals from author regions, locations, bios, subreddits, and post text
  const socialWeights: Record<string, number> = {};
  for (const ev of events) {
    const explicit =
      ev.region && SVG_VALID_STATES.has(mapStateNameFromGeo(ev.region))
        ? mapStateNameFromGeo(ev.region)
        : null;
    const locMatch = !explicit && ev.location ? inferIndianStateFromText(String(ev.location)) : null;
    const bioSubText = [ev.subreddit ?? ev.platform_data?.subreddit, ev.bio].filter(Boolean).join(" ");
    const bioMatch = !explicit && !locMatch && bioSubText ? inferIndianStateFromText(bioSubText) : null;
    const bodyText = [ev.title, ev.content_text].filter(Boolean).join(" ");
    const textMatch = !explicit && !locMatch && !bioMatch && bodyText ? inferIndianStateFromText(bodyText) : null;

    const inferred = explicit || locMatch || bioMatch || textMatch;
    if (inferred && SVG_VALID_STATES.has(inferred)) {
      const channelWeight = explicit ? 3.2 : locMatch ? 2.8 : bioMatch ? 2.0 : 1.2;
      const engagement =
        Number(ev.likes || 0) + Number(ev.reposts || 0) * 2 + Number(ev.replies || 0);
      const reachFactor =
        Math.log10(10 + Math.max(0, engagement)) +
        Math.log10(10 + Math.max(0, Number(ev.follower_count || 0))) * 0.2;
      socialWeights[inferred] = (socialWeights[inferred] || 0) + channelWeight * reachFactor;
    }
  }

  const socialEntries = Object.entries(socialWeights).map(([st, raw]) => ({
    state: st,
    adjusted: raw * (0.62 + 0.38 * (STATE_DIGITAL_WEIGHT[st] ?? 0.5)),
  }));
  let source: "google_trends" | "social_signals" | "regional_prior" = "google_trends";

  if (hasGtRegions) {
    for (const { state, adjusted } of socialEntries) {
      stateScores[state] = Math.min(100, (stateScores[state] || 0) + Math.min(18, Math.round(adjusted * 2)));
    }
  } else if (socialEntries.length > 0) {
    source = "social_signals";
    const sortedSocial = [...socialEntries].sort((a, b) => b.adjusted - a.adjusted);
    const maxAdj = Math.max(sortedSocial[0]?.adjusted || 0, 0.001);
    const minAdj = Math.min(sortedSocial[sortedSocial.length - 1]?.adjusted || maxAdj, maxAdj);
    // Use gentler log compression only when a single origin heavily dominates the tail; stay near-linear otherwise
    const skewed = maxAdj / Math.max(minAdj, 0.001) >= 6;
    let minObserved = 100;
    for (let idx = 0; idx < sortedSocial.length; idx++) {
      const { state, adjusted } = sortedSocial[idx];
      if (idx === 0) {
        stateScores[state] = 100;
        continue;
      }
      const ratio = skewed
        ? Math.log1p(adjusted * 1.5) / Math.log1p(maxAdj * 1.5)
        : Math.pow(adjusted / maxAdj, 0.8);
      const digitalSpread = 0.72 + 0.28 * (STATE_DIGITAL_WEIGHT[state] ?? 0.5);
      const scaled = Math.min(96, Math.max(4, Math.round(ratio * digitalSpread * 100)));
      stateScores[state] = scaled;
      if (scaled < minObserved) minObserved = scaled;
    }
    // Add gentle scaled language/urban diffusion context strictly below observed social states
    if (socialEntries.length < 14) {
      const baseline = buildRegionalBaselineScores(events, platformMix);
      const diffusionCap = Math.max(12, Math.min(22, minObserved - 3));
      for (const [st, baseVal] of Object.entries(baseline)) {
        if (stateScores[st] === undefined && SVG_VALID_STATES.has(st)) {
          stateScores[st] = Math.max(4, Math.round((baseVal / 100) * diffusionCap));
        }
      }
    }
  } else {
    // Deterministic language + platform distribution prior when both Google Trends & text geo are empty
    source = "regional_prior";
    Object.assign(stateScores, buildRegionalBaselineScores(events, platformMix));
  }

  const hubs = Object.entries(stateScores)
    .filter(([st, val]) => val > 0 && SVG_VALID_STATES.has(st))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([state]) => state);

  return {
    stateScores,
    hubs,
    geoMeta: {
      originState: hubs[0] || null,
      source,
    },
  };
}

function computeGrowth(snapshots: any[], latestScore: number): number {
  if (snapshots.length >= 2) {
    const first = Number(snapshots[0].post_count || 0);
    const last = Number(snapshots[snapshots.length - 1].post_count || 0);
    if (first > 0 && last !== first) {
      const denom = Math.max(first, 5);
      return Math.max(-95, Math.min(450, Math.round(((last - first) / denom) * 100)));
    }
    const maxC = Math.max(...snapshots.map((s) => Number(s.post_count || 0)));
    const minC = Math.min(...snapshots.map((s) => Number(s.post_count || 0)));
    if (minC > 0 && maxC > minC) {
      const denom = Math.max(minC, 5);
      return Math.max(-95, Math.min(450, Math.round(((maxC - minC) / denom) * 100)));
    }
  }
  return Math.max(0, Math.min(450, Math.round(latestScore || 0)));
}

function classifyLanguageLabel(code?: string | null): string {
  const c = (code || "").toLowerCase().trim();
  if (c === "en" || c === "eng") return "English";
  if (c === "hi" || c === "hin") return "Hindi";
  if (!c || c === "und" || c === "qme" || c === "zxx") return "Hinglish";
  return "Regional";
}

function filterLiveTrendSummaries(summaries: LiveTrendSummary[], searchQuery?: string, limit?: number): LiveTrendSummary[] {
  const q = (searchQuery || "").trim();
  let result = summaries;
  if (q) {
    const lower = q.toLowerCase();
    const stripped = lower.replace(/^#/, "");
    result = summaries.filter((t) => {
      return (
        t.name.toLowerCase().includes(lower) ||
        t.name.toLowerCase().replace(/^#/, "").includes(stripped) ||
        t.trendKey.toLowerCase().includes(lower) ||
        t.kw.some((k) => k.toLowerCase().includes(stripped)) ||
        t.desc.toLowerCase().includes(lower) ||
        t.posts.some((p) => p.t.toLowerCase().includes(lower))
      );
    });
  }
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
    return result.slice(0, limit);
  }
  return result;
}

function summariesToKeys(summaries: LiveTrendSummary[]): LiveTrendKeySummary[] {
  return summaries.map((s) => ({
    id: s.id,
    trendKey: s.trendKey,
    name: s.name,
    label: s.label,
    vol: s.vol,
    status: s.status || "active",
    lastSeenAt: s.lastSeenAt || null,
  }));
}

async function fetchLiveTrendKeysFromDb(
  pool: NonNullable<ReturnType<typeof getDbPool>>
): Promise<LiveTrendKeySummary[]> {
  const res = await pool.query(
    `
    SELECT
      t.id,
      t.trend_key,
      t.canonical_label,
      t.status,
      t.last_seen_at,
      GREATEST(
        COALESCE(ev_stats.event_count, 0),
        COALESCE(snap_stats.total_snap_posts, 0)
      )::int AS vol
    FROM trends t
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS event_count
      FROM trend_events te
      WHERE te.trend_id = t.id
    ) ev_stats ON true
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::int AS snap_count,
        COALESCE(SUM(ts.post_count), 0)::int AS total_snap_posts,
        MAX(ts.captured_at) AS latest_captured_at
      FROM trend_snapshots ts
      WHERE ts.trend_id = t.id
    ) snap_stats ON true
    WHERE t.trend_key LIKE 'trend:%'
       OR COALESCE(snap_stats.snap_count, 0) > 0
       OR COALESCE(ev_stats.event_count, 0) > 0
    ORDER BY
      (COALESCE(ev_stats.event_count, 0) >= 30 AND COALESCE(snap_stats.snap_count, 0) >= 2) DESC,
      COALESCE(snap_stats.latest_captured_at, t.last_seen_at) DESC NULLS LAST,
      COALESCE(ev_stats.event_count, 0) DESC
    LIMIT 200
    `
  );
  return res.rows.map((r) => ({
    id: r.id,
    trendKey: r.trend_key,
    name: r.canonical_label,
    label: r.canonical_label,
    vol: Number(r.vol || 0),
    status: r.status || "active",
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
  }));
}

function scheduleBackgroundListRefresh(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  cache: TrendsMemoryCache,
  existing: { fetchedAt: number; data: LiveTrendSummary[] }
) {
  if (cache.listRefreshing) return;
  cache.listRefreshing = true;

  void (async () => {
    const lockKey = `${REDIS_CACHE_PREFIX}lock:list`;
    const locked = await acquireRedisLock(lockKey, 30);
    if (!locked) return;

    try {
      const dirtyAt = await getDirtyTimestamp(DIRTY_LIST_KEY);
      if (dirtyAt > 0 && dirtyAt <= existing.fetchedAt) {
        const now = Date.now();
        cache.list = { fetchedAt: now, expiresAt: now + LIST_SOFT_TTL_MS, data: existing.data };
        await setSwrJson(`${REDIS_CACHE_PREFIX}list`, existing.data, REDIS_HARD_TTL_SEC, now);
        return;
      }

      const fresh = await fetchLiveTrendSummariesFromDb(pool);
      const now = Date.now();
      cache.list = { fetchedAt: now, expiresAt: now + LIST_SOFT_TTL_MS, data: fresh };
      await setSwrJson(`${REDIS_CACHE_PREFIX}list`, fresh, REDIS_HARD_TTL_SEC, now);
    } catch (err: any) {
      console.warn(`[trends-cache] Background list refresh kept stale data: ${err?.message || err}`);
    } finally {
      await releaseRedisLock(lockKey);
    }
  })().finally(() => {
    cache.listRefreshing = false;
  });
}

function scheduleBackgroundKeysRefresh(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  cache: TrendsMemoryCache,
  existing: { fetchedAt: number; data: LiveTrendKeySummary[] }
) {
  if (cache.keysRefreshing) return;
  cache.keysRefreshing = true;

  void (async () => {
    const lockKey = `${REDIS_CACHE_PREFIX}lock:keys`;
    const locked = await acquireRedisLock(lockKey, 30);
    if (!locked) return;

    try {
      const dirtyAt = await getDirtyTimestamp(DIRTY_LIST_KEY);
      if (dirtyAt > 0 && dirtyAt <= existing.fetchedAt) {
        const now = Date.now();
        cache.keys = { fetchedAt: now, expiresAt: now + LIST_SOFT_TTL_MS, data: existing.data };
        await setSwrJson(`${REDIS_CACHE_PREFIX}keys`, existing.data, REDIS_HARD_TTL_SEC, now);
        return;
      }

      const fresh = await fetchLiveTrendKeysFromDb(pool);
      const now = Date.now();
      cache.keys = { fetchedAt: now, expiresAt: now + LIST_SOFT_TTL_MS, data: fresh };
      await setSwrJson(`${REDIS_CACHE_PREFIX}keys`, fresh, REDIS_HARD_TTL_SEC, now);
    } catch (err: any) {
      console.warn(`[trends-cache] Background keys refresh kept stale data: ${err?.message || err}`);
    } finally {
      await releaseRedisLock(lockKey);
    }
  })().finally(() => {
    cache.keysRefreshing = false;
  });
}

export async function listLiveTrendKeys(limit: number = 100): Promise<LiveTrendKeySummary[]> {
  const pool = getDbPool();
  if (!pool) return [];

  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit || 100)));
  const cache = getTrendsCache();
  const now = Date.now();

  if (cache.keys) {
    if (cache.keys.expiresAt <= now) {
      scheduleBackgroundKeysRefresh(pool, cache, cache.keys);
    }
    return cache.keys.data.slice(0, safeLimit);
  }

  // Reuse already-loaded trend summaries when safeLimit fits inside list cache (saves duplicate LATERAL query)
  if (safeLimit <= 100) {
    if (cache.list && cache.list.data.length > 0) {
      if (cache.list.expiresAt <= now) {
        scheduleBackgroundListRefresh(pool, cache, cache.list);
      }
      return summariesToKeys(cache.list.data).slice(0, safeLimit);
    }
    const redisList = await getSwrJson<LiveTrendSummary[]>(`${REDIS_CACHE_PREFIX}list`);
    if (redisList && Array.isArray(redisList.data) && redisList.data.length > 0) {
      cache.list = {
        fetchedAt: redisList.fetchedAt,
        expiresAt: Math.min(redisList.fetchedAt + LIST_SOFT_TTL_MS, now + LIST_SOFT_TTL_MS),
        data: redisList.data,
      };
      if (now - redisList.fetchedAt >= LIST_SOFT_TTL_MS) {
        scheduleBackgroundListRefresh(pool, cache, cache.list);
      }
      return summariesToKeys(redisList.data).slice(0, safeLimit);
    }
  }

  if (!cache.keysInFlight) {
    cache.keysInFlight = (async () => {
      const redisHit = await getSwrJson<LiveTrendKeySummary[]>(`${REDIS_CACHE_PREFIX}keys`);
      if (redisHit && Array.isArray(redisHit.data) && redisHit.data.length > 0) {
        const hitNow = Date.now();
        cache.keys = {
          fetchedAt: redisHit.fetchedAt,
          expiresAt: Math.max(hitNow + 15_000, redisHit.fetchedAt + LIST_SOFT_TTL_MS),
          data: redisHit.data,
        };
        if (hitNow - redisHit.fetchedAt >= LIST_SOFT_TTL_MS) {
          scheduleBackgroundKeysRefresh(pool, cache, cache.keys);
        }
        return redisHit.data;
      }

      const keys = await fetchLiveTrendKeysFromDb(pool);
      const fetchedAt = Date.now();
      cache.keys = { fetchedAt, expiresAt: fetchedAt + LIST_SOFT_TTL_MS, data: keys };
      void setSwrJson(`${REDIS_CACHE_PREFIX}keys`, keys, REDIS_HARD_TTL_SEC, fetchedAt);
      return keys;
    })().finally(() => {
      cache.keysInFlight = null;
    });
  }

  const allKeys = await cache.keysInFlight;
  return allKeys.slice(0, safeLimit);
}

export async function listLiveTrends(searchQuery?: string, limit?: number): Promise<LiveTrendSummary[]> {
  const pool = getDbPool();
  if (!pool) return [];

  const cache = getTrendsCache();
  const now = Date.now();
  if (cache.list) {
    if (cache.list.expiresAt <= now) {
      scheduleBackgroundListRefresh(pool, cache, cache.list);
    }
    return filterLiveTrendSummaries(cache.list.data, searchQuery, limit);
  }

  if (!cache.listInFlight) {
    cache.listInFlight = (async () => {
      const redisHit = await getSwrJson<LiveTrendSummary[]>(`${REDIS_CACHE_PREFIX}list`);
      if (redisHit && Array.isArray(redisHit.data) && redisHit.data.length > 0) {
        const hitNow = Date.now();
        cache.list = {
          fetchedAt: redisHit.fetchedAt,
          expiresAt: Math.max(hitNow + 15_000, redisHit.fetchedAt + LIST_SOFT_TTL_MS),
          data: redisHit.data,
        };
        if (hitNow - redisHit.fetchedAt >= LIST_SOFT_TTL_MS) {
          scheduleBackgroundListRefresh(pool, cache, cache.list);
        }
        return redisHit.data;
      }

      const allSummaries = await fetchLiveTrendSummariesFromDb(pool);
      const fetchedAt = Date.now();
      cache.list = { fetchedAt, expiresAt: fetchedAt + LIST_SOFT_TTL_MS, data: allSummaries };
      void setSwrJson(`${REDIS_CACHE_PREFIX}list`, allSummaries, REDIS_HARD_TTL_SEC, fetchedAt);
      return allSummaries;
    })().finally(() => {
      cache.listInFlight = null;
    });
  }

  const summaries = await cache.listInFlight;
  return filterLiveTrendSummaries(summaries, searchQuery, limit);
}

async function fetchLiveTrendSummariesFromDb(pool: NonNullable<ReturnType<typeof getDbPool>>): Promise<LiveTrendSummary[]> {
  // Fetch all real trends (exclude zero-snapshot synthetic test keys unless matched explicitly)
  const trendsRes = await pool.query(
    `
    SELECT
      t.id,
      t.trend_key,
      t.canonical_label,
      t.description,
      t.status,
      t.first_seen_at,
      t.last_seen_at,
      COALESCE(ev_stats.event_count, 0)::int AS event_count,
      COALESCE(ev_stats.x_count, 0)::int AS x_count,
      COALESCE(ev_stats.reddit_count, 0)::int AS reddit_count,
      COALESCE(ev_stats.telegram_count, 0)::int AS telegram_count,
      COALESCE(ev_stats.youtube_count, 0)::int AS youtube_count,
      COALESCE(ev_stats.follower_reach, 0)::bigint AS follower_reach,
      COALESCE(ev_stats.unique_authors, 0)::int AS unique_authors,
      ev_stats.earliest_obs_at,
      ev_stats.latest_obs_at,
      snap_stats.earliest_captured_at,
      COALESCE(snap_stats.snap_count, 0)::int AS snap_count,
      COALESCE(snap_stats.total_snap_posts, 0)::int AS total_snap_posts,
      COALESCE(snap_stats.max_reach, 0)::bigint AS max_reach,
      COALESCE(snap_stats.latest_score, 0)::numeric AS latest_score,
      snap_stats.latest_captured_at,
      ls.sentiment_data,
      ls.google_trends_data,
      tcs.coordination_score,
      tcs.authenticity_label,
      tcs.campaign_type,
      tcs.confidence AS coord_confidence,
      tcs.signals AS coord_signals
    FROM trends t
    LEFT JOIN trend_coordination_snapshots tcs ON tcs.trend_id = t.id
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) AS event_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('x', 'twitter')) AS x_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('reddit', 'rd')) AS reddit_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('telegram', 'tg')) AS telegram_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('youtube', 'yt')) AS youtube_count,
        COALESCE(SUM(COALESCE(a.follower_count, 0)), 0) AS follower_reach,
        COUNT(DISTINCT e.author_id) AS unique_authors,
        MIN(e.observed_at) AS earliest_obs_at,
        MAX(e.observed_at) AS latest_obs_at
      FROM trend_events te
      JOIN events e ON e.id = te.event_id
      LEFT JOIN authors a ON a.id = e.author_id
      WHERE te.trend_id = t.id
    ) ev_stats ON true
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) AS snap_count,
        SUM(ts.post_count) AS total_snap_posts,
        MAX(ts.reach) AS max_reach,
        (ARRAY_AGG(ts.score ORDER BY ts.captured_at DESC))[1] AS latest_score,
        MIN(ts.captured_at) AS earliest_captured_at,
        MAX(ts.captured_at) AS latest_captured_at
      FROM trend_snapshots ts
      WHERE ts.trend_id = t.id
    ) snap_stats ON true
    LEFT JOIN LATERAL (
      SELECT
        CASE
          WHEN tss.data IS NOT NULL THEN jsonb_build_object(
            'affect', tss.data->'affect',
            'distribution', tss.data->'distribution',
            'score', tss.data->'score',
            'narrative', jsonb_build_object('text', tss.data->'narrative'->>'text')
          )
          ELSE NULL
        END AS sentiment_data,
        tds.data->'googleTrends' AS google_trends_data
      FROM trend_snapshots ts
      LEFT JOIN trend_sentiment_snapshots tss ON tss.snapshot_id = ts.id
      LEFT JOIN trend_demographic_snapshots tds ON tds.snapshot_id = ts.id
      WHERE ts.trend_id = t.id
      ORDER BY ts.captured_at DESC
      LIMIT 1
    ) ls ON true
    WHERE t.trend_key LIKE 'trend:%'
       OR COALESCE(snap_stats.snap_count, 0) > 0
       OR COALESCE(ev_stats.event_count, 0) > 0
    ORDER BY
      (COALESCE(ev_stats.event_count, 0) >= 30 AND COALESCE(snap_stats.snap_count, 0) >= 2) DESC,
      COALESCE(snap_stats.latest_captured_at, t.last_seen_at) DESC NULLS LAST,
      COALESCE(ev_stats.event_count, 0) DESC
    LIMIT 250
    `
  );

  const rows = trendsRes.rows;
  if (rows.length === 0) return [];

  const trendIds = rows.map((r) => r.id);

  // Batch fetch top 15 engagement/recent posts and latest 40 snapshots per trend
  const [eventsRes, snapsRes] = await Promise.all([
    pool.query(
      `
      SELECT
        trend_id,
        event_id,
        platform,
        platform_post_id,
        urls,
        reddit_permalink,
        telegram_channel,
        youtube_video_id,
        content_text,
        title,
        published_at,
        observed_at,
        likes,
        reposts,
        replies,
        hashtags,
        detected_language,
        subreddit,
        handle,
        region,
        location,
        follower_count
      FROM (
        SELECT
          te.trend_id,
          e.id AS event_id,
          e.platform,
          e.platform_post_id,
          e.urls,
          (e.platform_data->>'permalink') AS reddit_permalink,
          (e.platform_data->>'channelUsername') AS telegram_channel,
          (e.platform_data->>'videoId') AS youtube_video_id,
          LEFT(e.content_text, 400) AS content_text,
          LEFT(e.title, 200) AS title,
          e.published_at,
          e.observed_at,
          e.likes,
          e.reposts,
          e.replies,
          e.hashtags,
          e.detected_language,
          (e.platform_data->>'subreddit') AS subreddit,
          a.handle,
          a.region,
          a.location,
          a.follower_count,
          ROW_NUMBER() OVER (
            PARTITION BY te.trend_id
            ORDER BY
              (LN(1 + GREATEST(0, COALESCE(e.likes, 0) + COALESCE(e.reposts, 0) * 2 + COALESCE(e.replies, 0))) * 1.4
               + CASE
                   WHEN e.platform IN ('x', 'twitter', 'reddit', 'rd', 'telegram', 'tg') THEN 2.6
                   WHEN e.platform_post_id LIKE 'youtube:comment:%' THEN -1.8
                   ELSE 1.2
                 END
               + CASE
                   WHEN COALESCE(e.detected_language, '') ILIKE 'en%' THEN 2.0
                   WHEN e.detected_language IS NULL AND COALESCE(e.title, e.content_text, '') ~ '[A-Za-z]{4}' THEN 1.6
                   ELSE 0.0
                 END
               + CASE
                   WHEN COALESCE(e.published_at, e.observed_at) >= NOW() - INTERVAL '48 hours' THEN 3.2
                   WHEN COALESCE(e.published_at, e.observed_at) >= NOW() - INTERVAL '7 days' THEN 1.5
                   WHEN COALESCE(e.published_at, e.observed_at) < NOW() - INTERVAL '30 days' THEN -6.0
                   ELSE 0.0
                 END) DESC,
              COALESCE(e.published_at, e.observed_at) DESC
          ) AS rn
        FROM trend_events te
        JOIN events e ON e.id = te.event_id
        LEFT JOIN authors a ON a.id = e.author_id
        WHERE te.trend_id = ANY($1::uuid[])
      ) sub
      WHERE rn <= 28
      ORDER BY trend_id, (COALESCE(likes, 0) + COALESCE(reposts, 0) + COALESCE(replies, 0)) DESC,
               COALESCE(published_at, observed_at) DESC
      `,
      [trendIds]
    ),
    pool.query(
      `
      SELECT trend_id, captured_at, post_count, score, tier
      FROM (
        SELECT
          ts.trend_id,
          ts.captured_at,
          ts.post_count,
          ts.score,
          ts.tier,
          ROW_NUMBER() OVER (PARTITION BY ts.trend_id ORDER BY ts.captured_at DESC) AS rn
        FROM trend_snapshots ts
        WHERE ts.trend_id = ANY($1::uuid[])
      ) sub
      WHERE rn <= 24
      ORDER BY trend_id, captured_at ASC
      `,
      [trendIds]
    ),
  ]);

  const eventsByTrend = new Map<string, any[]>();
  for (const ev of eventsRes.rows) {
    const list = eventsByTrend.get(ev.trend_id) || [];
    list.push(ev);
    eventsByTrend.set(ev.trend_id, list);
  }

  const snapsByTrend = new Map<string, any[]>();
  for (const s of snapsRes.rows) {
    const list = snapsByTrend.get(s.trend_id) || [];
    list.push(s);
    snapsByTrend.set(s.trend_id, list);
  }

  return rows.map((r) => {
    const trendEvents = eventsByTrend.get(r.id) || [];
    const trendSnaps = snapsByTrend.get(r.id) || [];

    // Aggregate hashtags from top sampled events
    const tagCounts = new Map<string, number>();
    for (const ev of trendEvents) {
      const tags = Array.isArray(ev.hashtags) ? ev.hashtags : [];
      for (const rawTag of tags) {
        if (typeof rawTag === "string" && rawTag.trim()) {
          const clean = rawTag.replace(/^#/, "").trim();
          if (clean.toLowerCase() !== r.canonical_label.replace(/^#/, "").toLowerCase()) {
            tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
          }
        }
      }
    }

    const kw = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag]) => tag);

    const totalEvents = Number(r.event_count || trendEvents.length);
    const platCounts = {
      X: Number(r.x_count || 0),
      Reddit: Number(r.reddit_count || 0),
      Telegram: Number(r.telegram_count || 0),
      YouTube: Number(r.youtube_count || 0),
    };
    const platformMix =
      totalEvents > 0
        ? (() => {
            const xPct = Math.round((platCounts.X / totalEvents) * 100);
            const rPct = Math.round((platCounts.Reddit / totalEvents) * 100);
            const tPct = Math.round((platCounts.Telegram / totalEvents) * 100);
            const yPct = Math.max(0, 100 - xPct - rPct - tPct);
            return { X: xPct, Reddit: rPct, Telegram: tPct, YouTube: yPct };
          })()
        : { X: 40, Reddit: 20, Telegram: 20, YouTube: 20 };

    const vol = Math.max(totalEvents, Number(r.total_snap_posts || 0));
    const reach = Math.max(Number(r.max_reach || 0), Number(r.follower_reach || 0), vol * 120);
    const growth = computeGrowth(trendSnaps, Number(r.latest_score || 0));

    const googleRegions: any[] = r.google_trends_data?.regionals?.regions || [];
    const { hubs } = resolveGeoScoresAndOrigin({
      googleRegions,
      events: trendEvents,
      platformMix,
    });

    const googleTimeline = r.google_trends_data?.timelines?.timeline || null;
    const snapCounts = trendSnaps.map((s) => Number(s.post_count || 0));
    const shape = buildWaveShape(googleTimeline, snapCounts);

    const emo = mapSentimentDataToEmo(r.sentiment_data);

    const topPosts = selectCuratedOverviewPosts(trendEvents, r.canonical_label, r.canonical_label, 3);

    const growthAvailable = Number(r.snap_count || trendSnaps.length) >= 2 && totalEvents >= 10;
    const emotionAvailable = totalEvents >= 10 && Boolean(r.sentiment_data);
    const windowStart = r.earliest_captured_at || r.earliest_obs_at || r.first_seen_at;
    const windowEnd = r.latest_captured_at || r.latest_obs_at || r.last_seen_at;
    const timeWindowLabel = computeTimeWindowLabel(windowStart, windowEnd);

    const staleVideoOrTourDesc =
      typeof r.description === "string" &&
      /\b(Haryanvi music releases|official music video|AMOR EP|Haryanvi track|winter special release|home tour|house tour|flat tour|villa tour)\b/i.test(
        r.description
      );
    const rawDesc =
      (!staleVideoOrTourDesc ? r.description : null) ||
      r.sentiment_data?.narrative?.text ||
      `${vol} public posts collected across active feeds${kw.length ? ` touching on ${kw.slice(0, 3).join(", ")}` : ""}.`;
    const desc = stripMarkdownAndClean(rawDesc);

    const cleanLabel = formatTrendDisplayTitle(r.canonical_label);
    return {
      id: r.id,
      trendKey: r.trend_key,
      name: cleanLabel,
      cat: inferCategory(cleanLabel, kw, desc),
      vol,
      reach,
      growth,
      desc,
      emo,
      kw: kw.length > 0 ? kw : [cleanLabel.replace(/^#/, "")],
      hubs: hubs.length > 0 ? hubs : ["Maharashtra", "Delhi", "Karnataka", "Uttar Pradesh"],
      events: trendSnaps.slice(0, 2).map((s, idx) => ({
        at: trendSnaps.length > 1 ? idx / (trendSnaps.length - 1) : 0.5,
        t: `Collection snapshot (${s.tier || "active"})`,
        v: `${s.post_count || 0} posts`,
      })),
      q: cleanLabel.toLowerCase(),
      label: cleanLabel,
      mentions: fmtCompact(vol),
      shape,
      posts:
        topPosts.length > 0
          ? topPosts
          : [
              {
                src: "Aperture Pipeline",
                c: "#2F65D9",
                t: `Tracked via Google Trends & social discovery (${r.snap_count} snapshot${r.snap_count === 1 ? "" : "s"})`,
                ago: formatAgeOrDate(r.last_seen_at),
                tag: "X",
                url: null,
              },
            ],
      narratives: [],
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
      status: r.status || "active",
      isRealData: true,
      platformMix,
      sampleSize: totalEvents,
      uniqueAuthors: Number(r.unique_authors || 0),
      snapshotCount: Number(r.snap_count || trendSnaps.length),
      timeWindowLabel,
      growthAvailable,
      emotionAvailable,
      coordination: mapCoordinationSummaryRow(r),
    };
  });
}

function collectBundleAliases(bundle: RawTrendDetailBundle, extraAlias?: string): string[] {
  return Array.from(
    new Set([
      ...(extraAlias ? [extraAlias] : []),
      bundle.name.toLowerCase(),
      bundle.name.replace(/^#/, "").toLowerCase(),
      bundle.trendKey.toLowerCase(),
    ])
  ).filter(Boolean);
}

function cacheBundleAndAliasesInMemory(
  cache: TrendsMemoryCache,
  bundle: RawTrendDetailBundle,
  fetchedAt: number,
  expiresAt: number,
  extraAlias?: string
) {
  setBoundedDetailCache(cache, bundle.id, bundle, expiresAt, fetchedAt);
  for (const ak of collectBundleAliases(bundle, extraAlias)) {
    cache.detailAliasToId.set(ak, { expiresAt, id: bundle.id });
  }
}

async function persistBundleAndBuiltToRedis(
  bundle: RawTrendDetailBundle,
  built1H: LiveTrendDetail,
  fetchedAt: number,
  extraAlias?: string,
  extraBuilt?: { range: string; detail: LiveTrendDetail }
) {
  const tasks: Promise<void>[] = [
    setSwrJson(`${REDIS_CACHE_PREFIX}detail4:${bundle.id}`, bundle, REDIS_HARD_TTL_SEC, fetchedAt),
    setSwrJson(`${REDIS_CACHE_PREFIX}built4:${bundle.id}:1H`, built1H, REDIS_HARD_TTL_SEC, fetchedAt),
  ];
  if (extraBuilt && extraBuilt.range !== "1H") {
    tasks.push(
      setSwrJson(
        `${REDIS_CACHE_PREFIX}built4:${bundle.id}:${extraBuilt.range}`,
        extraBuilt.detail,
        REDIS_HARD_TTL_SEC,
        fetchedAt
      )
    );
  }
  for (const ak of collectBundleAliases(bundle, extraAlias)) {
    tasks.push(setCachedJson(`${REDIS_CACHE_PREFIX}alias:${ak}`, bundle.id, REDIS_HARD_TTL_SEC));
  }
  await Promise.all(tasks);
}

function scheduleBackgroundDetailRefresh(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  cache: TrendsMemoryCache,
  trendId: string,
  activeRange: string,
  cachedFetchedAt: number,
  existingBundle?: RawTrendDetailBundle,
  existingBuilt?: LiveTrendDetail
) {
  if (!trendId || trendId.startsWith("search-") || cache.refreshingDetails.has(trendId)) return;
  cache.refreshingDetails.add(trendId);

  void (async () => {
    const lockKey = `${REDIS_CACHE_PREFIX}lock:detail:${trendId}`;
    const locked = await acquireRedisLock(lockKey, 30);
    if (!locked) return;

    try {
      const dirtyAt = await getDirtyTimestamp(`${DIRTY_TREND_PREFIX}${trendId}`);
      if (dirtyAt > 0 && dirtyAt <= cachedFetchedAt && existingBundle) {
        const now = Date.now();
        const expiresAt = now + DETAIL_SOFT_TTL_MS;
        cacheBundleAndAliasesInMemory(cache, existingBundle, now, expiresAt);
        const built1H =
          activeRange === "1H" && existingBuilt
            ? existingBuilt
            : buildTrendDetailFromEvents({ ...existingBundle, range: "1H" });
        setBoundedBuiltCache(cache, `${trendId}::1H`, built1H, expiresAt, now);
        if (existingBuilt && activeRange !== "1H") {
          setBoundedBuiltCache(cache, `${trendId}::${activeRange}`, existingBuilt, expiresAt, now);
        }
        await persistBundleAndBuiltToRedis(
          existingBundle,
          built1H,
          now,
          undefined,
          existingBuilt && activeRange !== "1H" ? { range: activeRange, detail: existingBuilt } : undefined
        );
        return;
      }

      const fresh = await fetchDetailBundleFromDb(pool, trendId, trendId.toLowerCase(), trendId.toLowerCase());
      if (!fresh) return;
      const now = Date.now();
      const expiresAt = now + DETAIL_SOFT_TTL_MS;
      invalidateBuiltMemoryForTrend(cache, trendId);
      cacheBundleAndAliasesInMemory(cache, fresh, now, expiresAt);
      const built1H = buildTrendDetailFromEvents({ ...fresh, range: "1H" });
      setBoundedBuiltCache(cache, `${fresh.id}::1H`, built1H, expiresAt, now);
      let extraBuilt: { range: string; detail: LiveTrendDetail } | undefined;
      if (activeRange !== "1H") {
        const builtActive = buildTrendDetailFromEvents({ ...fresh, range: activeRange });
        setBoundedBuiltCache(cache, `${fresh.id}::${activeRange}`, builtActive, expiresAt, now);
        extraBuilt = { range: activeRange, detail: builtActive };
      }
      await persistBundleAndBuiltToRedis(fresh, built1H, now, undefined, extraBuilt);
    } catch (err: any) {
      console.warn(`[trends-cache] Background detail refresh kept stale data for ${trendId}: ${err?.message || err}`);
    } finally {
      await releaseRedisLock(lockKey);
    }
  })().finally(() => {
    cache.refreshingDetails.delete(trendId);
  });
}

async function ensurePressAndDomainIntel(detail: LiveTrendDetail): Promise<LiveTrendDetail> {
  if (detail.pressIntel && detail.pressIntel.articles?.length > 0) {
    return detail;
  }
  try {
    const livePress = await getOrFetchPressIntel(detail.name, {
      snapshotPressIntel: detail.pressIntel,
      socialEmo: detail.emo,
    });
    if (livePress) {
      detail.pressIntel = livePress;
      if (
        (!detail.domainIntelligence || detail.domainIntelligence.totalLinks === 0) &&
        Array.isArray(livePress.articles) &&
        livePress.articles.length > 0
      ) {
        detail.domainIntelligence = analyzeDomainIntelligenceFromDbEvents([], livePress.articles);
      }
    }
  } catch {
    // non-fatal press fetch
  }
  return detail;
}

export async function getLiveTrendDetail(
  idOrQuery: string,
  range: string = "1H",
  _region: string = "All India"
): Promise<LiveTrendDetail | null> {
  const pool = getDbPool();
  if (!pool) return null;

  const raw = decodeURIComponent(idOrQuery || "").trim();
  if (!raw) return null;

  const stripped = raw.replace(/^#/, "").toLowerCase();
  const aliasKey = raw.toLowerCase();
  const cache = getTrendsCache();
  const now = Date.now();

  const aliasHit = cache.detailAliasToId.get(aliasKey);
  const candidateId =
    (UUID_REGEX.test(raw) ? raw : aliasHit?.id) ||
    (UUID_REGEX.test(raw) ? undefined : await getCachedJson<string>(`${REDIS_CACHE_PREFIX}alias:${aliasKey}`)) ||
    undefined;

  if (candidateId) {
    const builtKey = `${candidateId}::${range}`;
    const memBuilt = cache.builtDetails.get(builtKey);
    if (memBuilt) {
      if (memBuilt.expiresAt <= now) {
        const memBundle = cache.detailBundles.get(candidateId)?.data;
        scheduleBackgroundDetailRefresh(pool, cache, candidateId, range, memBuilt.fetchedAt, memBundle, memBuilt.data);
      }
      return ensurePressAndDomainIntel(memBuilt.data);
    }

    const memBundle = cache.detailBundles.get(candidateId);
    if (memBundle) {
      const built = buildTrendDetailFromEvents({ ...memBundle.data, range });
      setBoundedBuiltCache(cache, builtKey, built, memBundle.expiresAt, memBundle.fetchedAt);
      if (memBundle.expiresAt <= now) {
        scheduleBackgroundDetailRefresh(pool, cache, candidateId, range, memBundle.fetchedAt, memBundle.data, built);
      }
      return ensurePressAndDomainIntel(built);
    }

    const redisBuilt = await getSwrJson<LiveTrendDetail>(`${REDIS_CACHE_PREFIX}built4:${candidateId}:${range}`);
    if (redisBuilt?.data) {
      // Only reuse pre-built cache if its timestamp matches latest cached raw bundle
      const redisBundleCheck = await getSwrJson<RawTrendDetailBundle>(`${REDIS_CACHE_PREFIX}detail4:${candidateId}`);
      if (!redisBundleCheck || redisBundleCheck.fetchedAt <= redisBuilt.fetchedAt) {
        const expiresAt = Math.max(now + 15_000, redisBuilt.fetchedAt + DETAIL_SOFT_TTL_MS);
        setBoundedBuiltCache(cache, builtKey, redisBuilt.data, expiresAt, redisBuilt.fetchedAt);
        if (redisBundleCheck?.data) {
          cacheBundleAndAliasesInMemory(cache, redisBundleCheck.data, redisBundleCheck.fetchedAt, expiresAt, aliasKey);
        }
        if (now - redisBuilt.fetchedAt >= DETAIL_SOFT_TTL_MS) {
          scheduleBackgroundDetailRefresh(
            pool,
            cache,
            candidateId,
            range,
            redisBuilt.fetchedAt,
            redisBundleCheck?.data,
            redisBuilt.data
          );
        }
        return ensurePressAndDomainIntel(redisBuilt.data);
      }
    }

    const redisBundle = await getSwrJson<RawTrendDetailBundle>(`${REDIS_CACHE_PREFIX}detail4:${candidateId}`);
    if (redisBundle?.data && redisBundle.data.id) {
      const expiresAt = Math.max(now + 15_000, redisBundle.fetchedAt + DETAIL_SOFT_TTL_MS);
      cacheBundleAndAliasesInMemory(cache, redisBundle.data, redisBundle.fetchedAt, expiresAt, aliasKey);
      const built = buildTrendDetailFromEvents({ ...redisBundle.data, range });
      setBoundedBuiltCache(cache, builtKey, built, expiresAt, redisBundle.fetchedAt);
      void setSwrJson(
        `${REDIS_CACHE_PREFIX}built4:${candidateId}:${range}`,
        built,
        REDIS_HARD_TTL_SEC,
        redisBundle.fetchedAt
      );
      if (now - redisBundle.fetchedAt >= DETAIL_SOFT_TTL_MS) {
        scheduleBackgroundDetailRefresh(
          pool,
          cache,
          candidateId,
          range,
          redisBundle.fetchedAt,
          redisBundle.data,
          built
        );
      }
      return ensurePressAndDomainIntel(built);
    }
  }

  const inFlightKey = candidateId || aliasKey;
  let inFlightPromise = cache.detailInFlight.get(inFlightKey);
  if (!inFlightPromise) {
    inFlightPromise = (async (): Promise<RawTrendDetailBundle | null> => {
      const bundle = await fetchDetailBundleFromDb(pool, raw, stripped, aliasKey);
      if (!bundle) return null;

      const fetchedAt = Date.now();
      const expiresAt = fetchedAt + DETAIL_SOFT_TTL_MS;
      cacheBundleAndAliasesInMemory(cache, bundle, fetchedAt, expiresAt, aliasKey);
      if (!bundle.id.startsWith("search-")) {
        const built1H = buildTrendDetailFromEvents({ ...bundle, range: "1H" });
        setBoundedBuiltCache(cache, `${bundle.id}::1H`, built1H, expiresAt, fetchedAt);
        let extraBuilt: { range: string; detail: LiveTrendDetail } | undefined;
        if (range !== "1H") {
          const builtReq = buildTrendDetailFromEvents({ ...bundle, range });
          setBoundedBuiltCache(cache, `${bundle.id}::${range}`, builtReq, expiresAt, fetchedAt);
          extraBuilt = { range, detail: builtReq };
        }
        void persistBundleAndBuiltToRedis(bundle, built1H, fetchedAt, aliasKey, extraBuilt);
      }
      return bundle;
    })().finally(() => {
      cache.detailInFlight.delete(inFlightKey);
    });

    cache.detailInFlight.set(inFlightKey, inFlightPromise);
  }

  const bundle = await inFlightPromise;
  if (!bundle) return null;

  const builtKey = `${bundle.id}::${range}`;
  const cachedBuilt = cache.builtDetails.get(builtKey);
  if (cachedBuilt) return ensurePressAndDomainIntel(cachedBuilt.data);

  const built = buildTrendDetailFromEvents({ ...bundle, range });
  setBoundedBuiltCache(cache, builtKey, built, Date.now() + DETAIL_SOFT_TTL_MS, Date.now());
  return ensurePressAndDomainIntel(built);
}

const WINDOW_INTERVAL_DEFS = [
  { key: "1H", col: "1h", sql: "1 hour", ms: 1 * 3600_000 },
  { key: "3H", col: "3h", sql: "3 hours", ms: 3 * 3600_000 },
  { key: "6H", col: "6h", sql: "6 hours", ms: 6 * 3600_000 },
  { key: "12H", col: "12h", sql: "12 hours", ms: 12 * 3600_000 },
  { key: "1D", col: "1d", sql: "24 hours", ms: 24 * 3600_000 },
  { key: "7D", col: "7d", sql: "7 days", ms: 7 * 86400_000 },
  { key: "30D", col: "30d", sql: "30 days", ms: 30 * 86400_000 },
] as const;

function buildWindowStatsFromRow(row: any, allTimeVol: number): WindowStatsMap {
  const out: WindowStatsMap = {};
  let prevVol = 0;
  let prevReach = 0;

  for (const w of DETAIL_WINDOW_SPECS) {
    const evCount = Number(row?.[`ev_${w.col}`] || 0);
    const snapPosts = Number(row?.[`sp_${w.col}`] || 0);
    const snapReach = Number(row?.[`sr_${w.col}`] || 0);
    const followerReach = Number(row?.[`fr_${w.col}`] || 0);

    const rawVol = Math.max(evCount, snapPosts);
    prevVol = Math.max(prevVol, rawVol);
    if (allTimeVol > 0) prevVol = Math.min(allTimeVol, prevVol);

    const rawReach = Math.max(snapReach, followerReach, prevVol * 120);
    prevReach = Math.max(prevReach, rawReach);

    out[w.key] = {
      vol: prevVol,
      reach: prevReach,
      eventCount: evCount,
    };
  }
  return out;
}

function computeWindowStatsFromArrays(
  events: any[],
  snapshots: any[],
  allTimeVol: number
): WindowStatsMap {
  const datedEvents = events
    .map((ev) => ({
      ts: new Date(ev?.published_at || ev?.observed_at || 0).getTime(),
      authorKey: String(ev?.author_external_id || ev?.handle || ev?.id || ""),
      followers: Number(ev?.follower_count || 0),
    }))
    .filter((e) => Number.isFinite(e.ts) && e.ts > 0);

  const datedSnaps = snapshots
    .map((s) => ({
      ts: new Date(s?.captured_at || s?.created_at || 0).getTime(),
      posts: Number(s?.post_count || 0),
      reach: Number(s?.reach || 0),
    }))
    .filter((s) => Number.isFinite(s.ts) && s.ts > 0);

  const maxEvTs = datedEvents.reduce((m, e) => Math.max(m, e.ts), 0);
  const maxSnapTs = datedSnaps.reduce((m, s) => (s.posts > 0 ? Math.max(m, s.ts) : m), 0);
  const refTs = Math.max(maxEvTs, maxSnapTs) || Date.now();

  const authorMap = new Map<string, { latestTs: number; followers: number }>();
  for (const ev of datedEvents) {
    const prev = authorMap.get(ev.authorKey);
    if (!prev) {
      authorMap.set(ev.authorKey, { latestTs: ev.ts, followers: ev.followers });
    } else {
      prev.latestTs = Math.max(prev.latestTs, ev.ts);
      prev.followers = Math.max(prev.followers, ev.followers);
    }
  }
  const uniqueAuthors = Array.from(authorMap.values());

  const out: WindowStatsMap = {};
  let prevVol = 0;
  let prevReach = 0;

  for (const w of DETAIL_WINDOW_SPECS) {
    const cutoff = refTs - w.ms;
    const evCount = datedEvents.filter((e) => e.ts >= cutoff).length;
    const snapInWin = datedSnaps.filter((s) => s.ts >= cutoff);
    const snapPosts = snapInWin.reduce((sum, s) => sum + s.posts, 0);
    const snapReach = snapInWin.reduce((mx, s) => Math.max(mx, s.reach), 0);
    const followerReach = uniqueAuthors.reduce(
      (sum, a) => (a.latestTs >= cutoff ? sum + a.followers : sum),
      0
    );

    const rawVol = Math.max(evCount, snapPosts);
    prevVol = Math.max(prevVol, rawVol);
    if (allTimeVol > 0) prevVol = Math.min(allTimeVol, prevVol);

    const rawReach = Math.max(snapReach, followerReach, prevVol * 120);
    prevReach = Math.max(prevReach, rawReach);

    out[w.key] = {
      vol: prevVol,
      reach: prevReach,
      eventCount: evCount,
    };
  }
  return out;
}

async function fetchTrendRowWithWindowStats(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  matchByUuid: boolean,
  raw: string,
  stripped: string
): Promise<any | null> {
  const evWindowSelect = WINDOW_INTERVAL_DEFS.map(
    (w) =>
      `COUNT(*) FILTER (WHERE COALESCE(e.published_at, e.observed_at) >= a.ref_ts - interval '${w.sql}')::int AS ev_${w.col}`
  ).join(",\n        ");
  const snapWindowSelect = WINDOW_INTERVAL_DEFS.map(
    (w) =>
      `COALESCE(SUM(ts.post_count) FILTER (WHERE ts.captured_at >= a.ref_ts - interval '${w.sql}'), 0)::int AS sp_${w.col},\n        ` +
      `COALESCE(MAX(ts.reach) FILTER (WHERE ts.captured_at >= a.ref_ts - interval '${w.sql}'), 0)::bigint AS sr_${w.col}`
  ).join(",\n        ");
  const frWindowSelect = WINDOW_INTERVAL_DEFS.map(
    (w) =>
      `COALESCE(SUM(follower_count) FILTER (WHERE latest_ts >= a.ref_ts - interval '${w.sql}'), 0)::bigint AS fr_${w.col}`
  ).join(",\n        ");

  const whereAndOrder = matchByUuid
    ? `WHERE t.id = $1 LIMIT 1`
    : `WHERE LOWER(t.trend_key) = LOWER($1)
         OR LOWER(t.trend_key) = LOWER('trend:' || $1)
         OR LOWER(t.trend_key) = LOWER('trend:#' || $2)
         OR LOWER(t.canonical_label) = LOWER($1)
         OR REPLACE(LOWER(t.canonical_label), '#', '') = $2
         OR LOWER(t.canonical_label) LIKE '%' || $2 || '%'
       ORDER BY
         CASE
           WHEN LOWER(t.canonical_label) = LOWER($1) OR REPLACE(LOWER(t.canonical_label), '#', '') = $2 THEN 0
           ELSE 1
         END,
         ev_cnt DESC
       LIMIT 1`;

  const sql = `
    SELECT
      t.id,
      t.trend_key,
      t.canonical_label,
      t.description,
      t.status,
      t.last_seen_at,
      COALESCE(ev_stats.event_count, 0)::int AS ev_cnt,
      COALESCE(ev_stats.x_count, 0)::int AS x_count,
      COALESCE(ev_stats.reddit_count, 0)::int AS reddit_count,
      COALESCE(ev_stats.telegram_count, 0)::int AS telegram_count,
      COALESCE(ev_stats.youtube_count, 0)::int AS youtube_count,
      COALESCE(ev_stats.unique_authors, 0)::int AS unique_authors,
      ev_stats.earliest_post_at,
      ev_stats.latest_post_at,
      COALESCE(snap_stats.total_snap_posts, 0)::int AS total_snap_posts,
      COALESCE(snap_stats.max_snap_reach, 0)::bigint AS max_snap_reach,
      COALESCE(fr_stats.fr_all, 0)::bigint AS fr_all,
      ${WINDOW_INTERVAL_DEFS.map((w) => `COALESCE(ev_stats.ev_${w.col}, 0)::int AS ev_${w.col}`).join(", ")},
      ${WINDOW_INTERVAL_DEFS.map((w) => `COALESCE(snap_stats.sp_${w.col}, 0)::int AS sp_${w.col}`).join(", ")},
      ${WINDOW_INTERVAL_DEFS.map((w) => `COALESCE(snap_stats.sr_${w.col}, 0)::bigint AS sr_${w.col}`).join(", ")},
      ${WINDOW_INTERVAL_DEFS.map((w) => `COALESCE(fr_stats.fr_${w.col}, 0)::bigint AS fr_${w.col}`).join(", ")}
    FROM trends t
    LEFT JOIN LATERAL (
      SELECT GREATEST(
        (SELECT MAX(COALESCE(e.published_at, e.observed_at)) FROM trend_events te JOIN events e ON e.id = te.event_id WHERE te.trend_id = t.id),
        (SELECT MAX(ts.captured_at) FROM trend_snapshots ts WHERE ts.trend_id = t.id AND COALESCE(ts.post_count, 0) > 0)
      ) AS ref_ts
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) AS event_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('x', 'twitter')) AS x_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('reddit', 'rd')) AS reddit_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('telegram', 'tg')) AS telegram_count,
        COUNT(*) FILTER (WHERE LOWER(e.platform) IN ('youtube', 'yt')) AS youtube_count,
        COUNT(DISTINCT e.author_id) AS unique_authors,
        MIN(COALESCE(e.published_at, e.observed_at)) AS earliest_post_at,
        MAX(COALESCE(e.published_at, e.observed_at)) AS latest_post_at,
        ${evWindowSelect}
      FROM trend_events te
      JOIN events e ON e.id = te.event_id
      WHERE te.trend_id = t.id
    ) ev_stats ON true
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(SUM(ts.post_count), 0)::int AS total_snap_posts,
        COALESCE(MAX(ts.reach), 0)::bigint AS max_snap_reach,
        ${snapWindowSelect}
      FROM trend_snapshots ts
      WHERE ts.trend_id = t.id
    ) snap_stats ON true
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(SUM(follower_count), 0)::bigint AS fr_all,
        ${frWindowSelect}
      FROM (
        SELECT
          COALESCE(e.author_id::text, e.id::text) AS author_key,
          MAX(COALESCE(au.follower_count, 0)) AS follower_count,
          MAX(COALESCE(e.published_at, e.observed_at)) AS latest_ts
        FROM trend_events te
        JOIN events e ON e.id = te.event_id
        LEFT JOIN authors au ON au.id = e.author_id
        WHERE te.trend_id = t.id
        GROUP BY COALESCE(e.author_id::text, e.id::text)
      ) dedup_authors
    ) fr_stats ON true
    ${whereAndOrder}
  `;

  const res = await pool.query(sql, matchByUuid ? [raw] : [raw, stripped]);
  return res.rows[0] || null;
}

async function fetchDetailBundleFromDb(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  raw: string,
  stripped: string,
  aliasKey: string
): Promise<RawTrendDetailBundle | null> {
  const cache = getTrendsCache();
  let trendRow: any = null;

  if (UUID_REGEX.test(raw)) {
    trendRow = await fetchTrendRowWithWindowStats(pool, true, raw, stripped);
  }

  if (!trendRow && raw) {
    trendRow = await fetchTrendRowWithWindowStats(pool, false, raw, stripped);
  }

      // Fallback: search inside events content_text or hashtags if query didn't match trend name
      if (!trendRow && raw) {
        const evMatch = await pool.query(
          `
          SELECT
            e.id,
            e.event_id,
            e.platform,
            e.content_text,
            e.title,
            e.published_at,
            e.observed_at,
            e.likes,
            e.reposts,
            e.replies,
            e.hashtags,
            e.detected_language,
            e.language,
            e.conversation_id,
            e.reply_to_author_id,
            e.quote_of_id,
            e.forward_of_id,
            e.mentions,
            (e.platform_data->>'subreddit') AS subreddit,
            a.handle,
            a.external_author_id AS author_external_id,
            a.display_name,
            a.region,
            a.location,
            a.bio,
            a.follower_count,
            a.profile_image_url,
            a.verified
          FROM events e
          LEFT JOIN authors a ON a.id = e.author_id
          WHERE e.content_text ILIKE '%' || $1 || '%'
             OR e.title ILIKE '%' || $1 || '%'
             OR EXISTS (
               SELECT 1 FROM jsonb_array_elements_text(COALESCE(e.hashtags, '[]'::jsonb)) ht
               WHERE LOWER(ht) LIKE '%' || $2 || '%'
             )
          ORDER BY (COALESCE(e.likes, 0) + COALESCE(e.reposts, 0)) DESC, COALESCE(e.published_at, e.observed_at) DESC
          LIMIT 50
          `,
          [raw, stripped]
        );
        const adHocEvents = evMatch.rows;
        if (adHocEvents.length === 0) return null;

        const adHocBundle: RawTrendDetailBundle = {
          id: `search-${encodeURIComponent(stripped)}`,
          trendKey: `search:${stripped}`,
          name: raw,
          status: "active",
          lastSeenAt: adHocEvents[0]?.published_at || adHocEvents[0]?.observed_at || null,
          events: adHocEvents,
          snapshots: [],
          narrativePool: [],
          narrativeEventLinks: [],
          narrativeSnapshots: [],
          networkRels: [],
        };
        const expiresAt = Date.now() + SERVER_CACHE_TTL_MS;
        cache.detailAliasToId.set(aliasKey, { expiresAt, id: adHocBundle.id });
        setBoundedDetailCache(cache, adHocBundle.id, adHocBundle, expiresAt);
        return adHocBundle;
      }

      if (!trendRow) return null;

      const [snapsRes, eventsRes, narrRes, netRes, narLinksRes, narEventsRes, narSnapsRes, coordRes] = await Promise.all([
        pool.query(
          `
          WITH latest_snaps AS (
            SELECT
              ts.id,
              ts.trend_id,
              ts.captured_at,
              ts.created_at,
              ts.post_count,
              ts.reach,
              ts.score,
              ts.tier,
              ts.analytics,
              ROW_NUMBER() OVER (ORDER BY ts.captured_at DESC) AS snap_rn
            FROM trend_snapshots ts
            WHERE ts.trend_id = $1
            ORDER BY ts.captured_at DESC
            LIMIT 48
          )
          SELECT
            ls.id,
            ls.trend_id,
            ls.captured_at,
            ls.created_at,
            ls.post_count,
            ls.reach,
            ls.score,
            ls.tier,
            CASE WHEN ls.snap_rn <= 2 THEN ls.analytics ELSE NULL END AS analytics,
            tss.data AS sentiment_data,
            tds.data AS demo_data,
            tds.age_distribution AS demo_age,
            tds.gender_distribution AS demo_gender,
            tds.professional_interests AS demo_cohorts,
            tns.nodes AS net_nodes,
            tns.edges AS net_edges,
            tns.communities,
            tns.density,
            tns.top_influencer_score,
            tns.data AS net_data
          FROM latest_snaps ls
          LEFT JOIN trend_sentiment_snapshots tss
            ON tss.snapshot_id = ls.id
          LEFT JOIN trend_demographic_snapshots tds
            ON tds.snapshot_id = ls.id AND ls.snap_rn <= 2
          LEFT JOIN trend_network_snapshots tns
            ON tns.snapshot_id = ls.id AND ls.snap_rn = 1
          ORDER BY ls.captured_at ASC
          `,
          [trendRow.id]
        ),
        pool.query(
          `
          SELECT
            id,
            event_id,
            platform,
            platform_post_id,
            urls,
            matched_terms,
            retrieval_query,
            reddit_permalink,
            telegram_channel,
            youtube_video_id,
            content_text,
            title,
            published_at,
            observed_at,
            likes,
            reposts,
            replies,
            hashtags,
            detected_language,
            language,
            conversation_id,
            reply_to_author_id,
            quote_of_id,
            forward_of_id,
            mentions,
            subreddit,
            handle,
            author_external_id,
            display_name,
            region,
            location,
            bio,
            follower_count,
            profile_image_url,
            verified
          FROM (
            SELECT
              e.id,
              e.event_id,
              e.platform,
              e.platform_post_id,
              e.urls,
              (e.retrieval->'matchedTerms') AS matched_terms,
              (e.source->>'retrievalQuery') AS retrieval_query,
              (e.platform_data->>'permalink') AS reddit_permalink,
              (e.platform_data->>'channelUsername') AS telegram_channel,
              (e.platform_data->>'videoId') AS youtube_video_id,
              LEFT(e.content_text, 600) AS content_text,
              LEFT(e.title, 220) AS title,
              e.published_at,
              e.observed_at,
              e.likes,
              e.reposts,
              e.replies,
              e.hashtags,
              e.detected_language,
              e.language,
              e.conversation_id,
              e.reply_to_author_id,
              e.quote_of_id,
              e.forward_of_id,
              e.mentions,
              (e.platform_data->>'subreddit') AS subreddit,
              a.handle,
              a.external_author_id AS author_external_id,
              a.display_name,
              a.region,
              a.location,
              LEFT(a.bio, 220) AS bio,
              a.follower_count,
              a.profile_image_url,
              a.verified,
              ROW_NUMBER() OVER (
                PARTITION BY LOWER(e.platform)
                ORDER BY COALESCE(e.published_at, e.observed_at) DESC
              ) AS rn
            FROM trend_events te
            JOIN events e ON e.id = te.event_id
            LEFT JOIN authors a ON a.id = e.author_id
            WHERE te.trend_id = $1
          ) sub
          WHERE rn <= 50
          ORDER BY COALESCE(published_at, observed_at) DESC
          LIMIT 150
          `,
          [trendRow.id]
        ),
        pool.query(
          `
          SELECT narratives
          FROM trend_narratives
          WHERE LOWER(trend_label) = LOWER($1)
          LIMIT 1
          `,
          [trendRow.canonical_label]
        ),
        pool.query(
          `
          SELECT
            nr.relationship_type,
            nr.platform,
            nr.occurred_at,
            nr.source_external_id,
            nr.target_external_id,
            sa.handle AS source_handle,
            sa.display_name AS source_name,
            sa.follower_count AS source_followers,
            sa.profile_image_url AS source_avatar,
            sa.verified AS source_verified,
            LEFT(sa.bio, 180) AS source_bio,
            ta.handle AS target_handle,
            ta.display_name AS target_name,
            ta.follower_count AS target_followers,
            ta.profile_image_url AS target_avatar,
            ta.verified AS target_verified,
            LEFT(ta.bio, 180) AS target_bio
          FROM network_relationships nr
          JOIN collections c ON c.id = nr.collection_id
          LEFT JOIN authors sa ON sa.id = nr.source_author_id
          LEFT JOIN authors ta ON ta.id = nr.target_author_id
          WHERE c.trend_id = $1
          ORDER BY nr.occurred_at ASC NULLS LAST
          LIMIT 150
          `,
          [trendRow.id]
        ),
        pool
          .query(
            `
            SELECT
              n.id,
              n.title,
              n.description AS narrative_text,
              n.keywords,
              n.created_at,
              n.updated_at,
              ntl.batch_count,
              ntl.relevant_event_count,
              ntl.latest_sentiment,
              ntl.latest_stance,
              np.id AS cluster_id,
              np.label AS cluster_label,
              np.status AS cluster_status,
              np.narrative_count AS cluster_narrative_count
            FROM narrative_trend_links ntl
            JOIN narratives n ON n.id = ntl.narrative_id
            LEFT JOIN narrative_pool_memberships npm
              ON npm.narrative_id = n.id AND npm.is_active = TRUE
            LEFT JOIN narrative_pools np
              ON np.id = npm.pool_id AND np.status IN ('established', 'provisional')
            WHERE ntl.trend_id = $1
            ORDER BY ntl.relevant_event_count DESC, ntl.last_seen_at DESC
            LIMIT 40
            `,
            [trendRow.id]
          )
          .catch(() => ({ rows: [] as any[] })),
        pool
          .query(
            `
            SELECT narrative_id, event_id, relevance, sentiment_label, stance
            FROM narrative_event_links
            WHERE trend_id = $1
            ORDER BY relevance DESC
            LIMIT 250
            `,
            [trendRow.id]
          )
          .catch(() => ({ rows: [] as any[] })),
        pool
          .query(
            `
            SELECT narrative_id, captured_at, batch_volume, relevant_event_count, affect, distribution, sentiment_result, stance
            FROM (
              SELECT
                narrative_id,
                captured_at,
                batch_volume,
                relevant_event_count,
                affect,
                distribution,
                sentiment_result,
                stance
              FROM narrative_snapshots
              WHERE trend_id = $1
              ORDER BY captured_at DESC
              LIMIT 60
            ) sub
            ORDER BY captured_at ASC
            `,
            [trendRow.id]
          )
          .catch(() => ({ rows: [] as any[] })),
        pool
          .query(
            `
            SELECT
              coordination_score,
              authenticity_label,
              campaign_type,
              confidence,
              signals,
              evidence,
              analyzed_event_count,
              analyzed_author_count,
              analyzed_at
            FROM trend_coordination_snapshots
            WHERE trend_id = $1
            LIMIT 1
            `,
            [trendRow.id]
          )
          .catch(() => ({ rows: [] as any[] })),
      ]);

      const jsonbPool = Array.isArray(narrRes.rows[0]?.narratives) ? narrRes.rows[0].narratives : [];
      const mergedPoolMap = new Map<string, any>();
      for (const row of narLinksRes.rows) {
        mergedPoolMap.set(String(row.id), row);
      }
      for (const item of jsonbPool) {
        const key = String(item.id || item.narrative_text);
        if (!mergedPoolMap.has(key)) mergedPoolMap.set(key, item);
      }

      const totalEventCount = Number(trendRow.ev_cnt || eventsRes.rows.length);
      const totalSnapPosts = Number(trendRow.total_snap_posts || 0);
      const allTimeVol = Math.max(totalEventCount, totalSnapPosts, eventsRes.rows.length);

      return {
        id: trendRow.id,
        trendKey: trendRow.trend_key,
        name: trendRow.canonical_label,
        trendDescription: trendRow.description || null,
        status: trendRow.status || "active",
        lastSeenAt: trendRow.last_seen_at ? new Date(trendRow.last_seen_at).toISOString() : null,
        events: eventsRes.rows,
        snapshots: snapsRes.rows,
        narrativePool: Array.from(mergedPoolMap.values()),
        narrativeEventLinks: narEventsRes.rows,
        narrativeSnapshots: narSnapsRes.rows,
        networkRels: netRes.rows,
        totalEventCount,
        totalSnapPosts,
        uniqueAuthors: Number(trendRow.unique_authors || 0),
        earliestPostAt: trendRow.earliest_post_at ? new Date(trendRow.earliest_post_at).toISOString() : null,
        latestPostAt: trendRow.latest_post_at ? new Date(trendRow.latest_post_at).toISOString() : null,
        platformTotals: {
          X: Number(trendRow.x_count || 0),
          Reddit: Number(trendRow.reddit_count || 0),
          Telegram: Number(trendRow.telegram_count || 0),
          YouTube: Number(trendRow.youtube_count || 0),
        },
        windowStats: buildWindowStatsFromRow(trendRow, allTimeVol),
        coordination: mapCoordinationDetailRow(coordRes.rows[0] || null),
      };
}

function buildTrendDetailFromEvents(params: {
  id: string;
  trendKey: string;
  name: string;
  trendDescription?: string | null;
  status: string;
  lastSeenAt: string | null;
  events: any[];
  snapshots: any[];
  narrativePool: any[];
  narrativeEventLinks?: any[];
  narrativeSnapshots?: any[];
  networkRels: any[];
  totalEventCount?: number;
  totalSnapPosts?: number;
  uniqueAuthors?: number;
  earliestPostAt?: string | null;
  latestPostAt?: string | null;
  platformTotals?: { X: number; Reddit: number; Telegram: number; YouTube: number };
  windowStats?: WindowStatsMap;
  coordination?: CoordinationIntelligence | null;
  range: string;
}): LiveTrendDetail {
  const {
    id,
    trendKey,
    name,
    trendDescription,
    status,
    lastSeenAt,
    events,
    snapshots,
    narrativePool,
    narrativeEventLinks = [],
    narrativeSnapshots = [],
    networkRels,
    totalEventCount,
    totalSnapPosts: totalSnapPostsFromDb,
    uniqueAuthors: uniqueAuthorsFromDb,
    earliestPostAt,
    latestPostAt,
    platformTotals,
    windowStats,
    coordination = null,
    range,
  } = params;

  const latestSnap = snapshots[snapshots.length - 1] || null;
  const latestWithAffect = [...snapshots].reverse().find((s) => s.sentiment_data?.affect) || latestSnap;
  const latestWithRegionals =
    [...snapshots].reverse().find((s) => s.demo_data?.googleTrends?.regionals?.regions?.length) || latestSnap;
  const latestWithTimeline =
    [...snapshots].reverse().find((s) => s.demo_data?.googleTrends?.timelines?.timeline?.length) || latestSnap;

  // Keywords, platform mix, languages, reach
  const tagCounts = new Map<string, number>();
  const platCounts = { X: 0, Reddit: 0, Telegram: 0, YouTube: 0 };
  const langCounts: Record<string, number> = { English: 0, Hindi: 0, Hinglish: 0, Regional: 0 };
  let followerReach = 0;

  for (const ev of events) {
    const p = normalizePlatformDisplay(ev.platform);
    platCounts[p.name] += 1;
    followerReach += Number(ev.follower_count || 0);
    const langBucket = classifyLanguageLabel(ev.detected_language || ev.language);
    langCounts[langBucket] = (langCounts[langBucket] || 0) + 1;

    const tags = Array.isArray(ev.hashtags) ? ev.hashtags : [];
    for (const rawTag of tags) {
      if (typeof rawTag === "string" && rawTag.trim()) {
        const clean = rawTag.replace(/^#/, "").trim();
        if (clean.toLowerCase() !== name.replace(/^#/, "").toLowerCase()) {
          tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
        }
      }
    }
  }

  const kw = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([tag]) => tag);

  const totalEvents = events.length;
  const effectivePlatTotal =
    platformTotals &&
    platformTotals.X + platformTotals.Reddit + platformTotals.Telegram + platformTotals.YouTube > 0
      ? platformTotals
      : platCounts;
  const platDenom =
    effectivePlatTotal.X + effectivePlatTotal.Reddit + effectivePlatTotal.Telegram + effectivePlatTotal.YouTube;
  const platformMix =
    platDenom > 0
      ? (() => {
          const xPct = Math.round((effectivePlatTotal.X / platDenom) * 100);
          const rPct = Math.round((effectivePlatTotal.Reddit / platDenom) * 100);
          const tPct = Math.round((effectivePlatTotal.Telegram / platDenom) * 100);
          const yPct = Math.max(0, 100 - xPct - rPct - tPct);
          return { X: xPct, Reddit: rPct, Telegram: tPct, YouTube: yPct };
        })()
      : { X: 40, Reddit: 20, Telegram: 20, YouTube: 20 };

  const langTotal = Object.values(langCounts).reduce((a, b) => a + b, 0) || 1;
  const languages = Object.entries(langCounts).map(([label, cnt]) => ({
    label,
    pct: totalEvents > 0 ? Math.round((cnt / langTotal) * 100) : label === "English" ? 60 : label === "Hindi" ? 25 : label === "Hinglish" ? 10 : 5,
  }));
  const langSum = languages.reduce((a, b) => a + b.pct, 0);
  if (langSum !== 100 && languages[0]) languages[0].pct += 100 - langSum;

  const totalSnapPosts = snapshots.reduce((sum, s) => sum + Number(s.post_count || 0), 0);
  const maxReach = Math.max(...snapshots.map((s) => Number(s.reach || 0)), 0);
  const allTimeVol = Math.max(
    totalEvents,
    Number(totalEventCount || 0),
    totalSnapPosts,
    Number(totalSnapPostsFromDb || 0)
  );
  const resolvedWindowStats = windowStats || computeWindowStatsFromArrays(events, snapshots, allTimeVol);
  const activeBucket = resolvedWindowStats[range] || resolvedWindowStats["30D"];
  const vol = activeBucket ? activeBucket.vol : allTimeVol;
  const reach = activeBucket ? activeBucket.reach : Math.max(maxReach, followerReach, allTimeVol * 120);
  const allTimeReach = Math.max(
    maxReach,
    followerReach,
    allTimeVol * 120,
    resolvedWindowStats["30D"]?.reach || 0,
    reach
  );
  const analyticsGrowth = latestSnap?.analytics?.growthPercent;
  const growth =
    typeof analyticsGrowth === "number" && Number.isFinite(analyticsGrowth) && snapshots.length < 2
      ? Math.round(analyticsGrowth)
      : computeGrowth(snapshots, Number(latestSnap?.score || 0));

  const latestDemoSnap = [...snapshots]
    .reverse()
    .find((s) => s.demo_age || s.demo_gender || s.demo_cohorts || s.demo_data?.inferenceSource);
  const ageDistribution: Record<string, number> | null = nudgeSyntheticFiveMultiples(
    latestDemoSnap?.demo_age || null,
    `${trendKey}:age`
  );
  const genderDistribution: Record<string, number> | null = nudgeSyntheticFiveMultiples(
    latestDemoSnap?.demo_gender || null,
    `${trendKey}:gender`
  );
  const cohorts: string[] | null = Array.isArray(latestDemoSnap?.demo_cohorts)
    ? latestDemoSnap.demo_cohorts.map((c: any) => String(c.cohort || c)).filter(Boolean)
    : null;
  const demoMeta = latestDemoSnap
    ? {
        isInferred: Boolean(
          latestDemoSnap?.demo_data?.isInferred ?? (ageDistribution || genderDistribution || cohorts)
        ),
        inferenceSource: latestDemoSnap?.demo_data?.inferenceSource || "bio_and_heuristic",
        confidenceNote:
          latestDemoSnap?.demo_data?.confidenceNote ||
          "Estimated from post text, author bios, and platform audience signals — not verified user-reported demographics.",
        profilesAnalyzed: Number(
          latestDemoSnap?.demo_data?.profilesAnalyzed ??
            latestDemoSnap?.demo_data?.profilesAvailable ??
            0
        ),
      }
    : null;

  // State scores & origin from Google Trends regionals + author/post Indian geo signals + regional prior
  const googleRegions: any[] = latestWithRegionals?.demo_data?.googleTrends?.regionals?.regions || [];
  const { stateScores, hubs, geoMeta } = resolveGeoScoresAndOrigin({
    googleRegions,
    events,
    platformMix,
  });

  // Google Trends timeline & backend forecasting model
  const googleTrendsTimeline: { date: string; value: number }[] = (
    latestWithTimeline?.demo_data?.googleTrends?.timelines?.timeline || []
  ).map((pt: any) => ({
    date: String(pt.date || ""),
    value: Number(pt.value || 0),
  }));

  const rawForecastSnap = [...snapshots]
    .reverse()
    .find((s) => s.analytics?.forecastData?.forecast);
  const rawForecastPayload = rawForecastSnap?.analytics?.forecastData || null;

  // Time-series bucketed across real events or snapshots
  const bucketCount =
    ({ "1H": 12, "3H": 12, "6H": 12, "12H": 14, "1D": 16, "7D": 14, "30D": 20 } as Record<string, number>)[range] || 20;
  const {
    seriesByPlatform,
    projectedPeakIndex,
    projectedDailyMentions,
    spikeEvents,
    observedGrowthPercent,
  } = buildRealTimeSeries(
    events,
    snapshots,
    googleTrendsTimeline,
    bucketCount,
    range,
    rawForecastPayload,
    allTimeVol
  );

  // Keep headline growth velocity consistent with the active time-series when snapshot deltas conflict or lag
  const reconciledGrowth =
    typeof observedGrowthPercent === "number" && Number.isFinite(observedGrowthPercent)
      ? observedGrowthPercent
      : growth;

  const forecastData = rawForecastPayload?.forecast
    ? {
        direction: String(rawForecastPayload.forecast.direction || "stable"),
        confidence: String(rawForecastPayload.forecast.confidence || "medium"),
        forecastScore: Number(rawForecastPayload.forecast.forecastScore || 50),
        breakoutProbability: Number(rawForecastPayload.forecast.breakoutProbability || 50),
        predictedScore6h:
          typeof rawForecastPayload.forecast.predictedScore6h === "number"
            ? rawForecastPayload.forecast.predictedScore6h
            : null,
        predictedScore12h:
          typeof rawForecastPayload.forecast.predictedScore12h === "number"
            ? rawForecastPayload.forecast.predictedScore12h
            : null,
        predictedScore24h:
          typeof rawForecastPayload.forecast.predictedScore24h === "number"
            ? rawForecastPayload.forecast.predictedScore24h
            : null,
        projectedPeakIndex,
        projectedDailyMentions,
      }
    : {
        direction: growth > 15 ? "rising" : growth < -15 ? "declining" : "stable",
        confidence: snapshots.length >= 3 ? "medium" : "low",
        forecastScore: Math.max(25, Math.min(85, 50 + Math.round(growth * 0.25))),
        breakoutProbability: Math.max(20, Math.min(90, 45 + Math.round(growth * 0.2))),
        predictedScore6h: null,
        predictedScore12h: null,
        predictedScore24h: null,
        projectedPeakIndex,
        projectedDailyMentions,
      };

  // Emotions over time from chronological trend_sentiment_snapshots history
  const sentimentSnapshots = snapshots.filter(
    (s) => s.sentiment_data && (s.sentiment_data.affect || s.sentiment_data.distribution)
  );
  const firstSentTs = sentimentSnapshots[0]?.captured_at
    ? new Date(sentimentSnapshots[0].captured_at).getTime()
    : 0;
  const lastSentTs = sentimentSnapshots[sentimentSnapshots.length - 1]?.captured_at
    ? new Date(sentimentSnapshots[sentimentSnapshots.length - 1].captured_at).getTime()
    : 0;
  const sentSpanHours = Math.max(0, (lastSentTs - firstSentTs) / 3_600_000);

  const sentimentTimeline = sentimentSnapshots.map((s) => {
    const d = new Date(s.captured_at || s.created_at || Date.now());
    const rawEmo = mapSentimentDataToEmo(s.sentiment_data);
    const emotions = {
      excitement: rawEmo.excitement || 0,
      supportive: rawEmo.supportive || 0,
      anxiety: rawEmo.anxiety || 0,
      sarcasm: rawEmo.sarcasm || 0,
      against: rawEmo.against || 0,
      neutral: rawEmo.neutral || 0,
    };
    const exc = emotions.excitement;
    const sup = emotions.supportive;
    const neu = emotions.neutral;
    const agn = emotions.against;
    const anx = emotions.anxiety;
    const polarity = Number(
      Math.max(1, Math.min(5, ((exc + sup + neu * 0.5) / 100) * 5 + ((agn + anx) / 100) * -1.1 + 1.4)).toFixed(2)
    );
    const label = Number.isNaN(d.getTime())
      ? "—"
      : sentSpanHours > 24
        ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" }) +
          " " +
          d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })
        : d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
    return {
      timestamp: Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString(),
      label,
      polarity,
      postCount: Number(s.post_count || 0),
      emotions,
    };
  });

  // Filter off-topic legacy scrapes & hashtag-spam floods before emotion quote & feed selection
  const relevantEvents = events.filter((ev) => isPostRelevantToTrend(ev, name));
  const candidateEvents = relevantEvents.length >= 4 ? relevantEvents : events;

  // For emotion tooltip evidence quotes, strictly prefer posts mentioning the trend directly in text/title
  const cleanEvidenceNeedle = name.replace(/^#/, "").replace(/_/g, " ").trim();
  const expandedEvidenceTokens = cleanEvidenceNeedle
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  const compactEvidenceNeedle = cleanEvidenceNeedle.toLowerCase().replace(/\s+/g, "");
  const directMentionEvents = candidateEvents.filter((ev) => {
    const txt = `${ev.title || ""} ${ev.content_text || ""}`.toLowerCase();
    if (compactEvidenceNeedle.length >= 4 && txt.includes(compactEvidenceNeedle)) return true;
    if (expandedEvidenceTokens.length >= 2 && expandedEvidenceTokens.slice(0, 2).every((t) => txt.includes(t))) return true;
    const mTerms: string[] = Array.isArray(ev?.matched_terms) ? ev.matched_terms : [];
    return mTerms.some((mt) => {
      const m = String(mt || "").replace(/^#/, "").trim().toLowerCase();
      return m.length >= 4 && txt.includes(m);
    });
  });

  // Emotions & real evidence quotes (prefer direct on-topic posts so off-topic hijacks never appear in tooltips)
  const emo = mapSentimentDataToEmo(latestWithAffect?.sentiment_data);
  const sortByEng = (list: any[]) =>
    [...list].sort(
      (a, b) =>
        Number(b.likes || 0) + Number(b.reposts || 0) - (Number(a.likes || 0) + Number(a.reposts || 0))
    );
  const sortedByEngagement = sortByEng(candidateEvents);
  const directSorted = directMentionEvents.length >= 1 ? sortByEng(directMentionEvents) : sortedByEngagement;

  const emoColorMap: Record<EmotionKey, { label: string; color: string }> = {
    excitement: { label: "Excitement", color: "#34a853" },
    supportive: { label: "Supportive", color: "#12b5cb" },
    anxiety: { label: "Anxiety", color: "#fbbc04" },
    sarcasm: { label: "Sarcasm", color: "#a142f4" },
    against: { label: "Against", color: "#ea4335" },
    neutral: { label: "Neutral", color: "#9aa0a6" },
  };
  const baseAffectScore = Number(latestWithAffect?.sentiment_data?.score || 0.82);

  // Classify each event once so both emotion evidence tooltips and the live feed use post-level labels
  const eventEmotionById = new Map<string, { key: EmotionKey; confidence: number }>();
  for (let i = 0; i < candidateEvents.length; i++) {
    const ev = candidateEvents[i];
    const keyId = String(ev.id || ev.event_id || i);
    const fullText = (ev.title ? `${ev.title} — ${ev.content_text || ""}` : ev.content_text || "").trim();
    eventEmotionById.set(keyId, classifyPostEmotion(fullText, emo, baseAffectScore));
  }

  const emoEvidence: Record<string, { quote: string; conf: string; author?: string; platform?: string }> = {};
  const emoKeys: EmotionKey[] = ["excitement", "supportive", "anxiety", "sarcasm", "against", "neutral"];
  const usedEvidenceIds = new Set<string>();
  const evidencePool = directMentionEvents.length >= 2 ? directSorted : sortedByEngagement;
  emoKeys.forEach((k) => {
    const matchingEv =
      evidencePool.find((ev) => {
        const keyId = String(ev.id || ev.event_id || "");
        return !usedEvidenceIds.has(keyId) && eventEmotionById.get(keyId)?.key === k;
      }) ||
      evidencePool.find((ev) => !usedEvidenceIds.has(String(ev.id || ev.event_id || ""))) ||
      evidencePool[0];

    if (matchingEv) {
      const keyId = String(matchingEv.id || matchingEv.event_id || "");
      usedEvidenceIds.add(keyId);
      const txt = (matchingEv.title || matchingEv.content_text || "").replace(/\s+/g, " ").trim();
      const postClass = eventEmotionById.get(keyId);
      emoEvidence[k] = {
        quote: txt.length > 140 ? txt.slice(0, 137) + "..." : txt,
        conf: String((postClass?.confidence ?? baseAffectScore).toFixed(2)),
        author: matchingEv.handle || undefined,
        platform: normalizePlatformDisplay(matchingEv.platform).name,
      };
    }
  });

  // Narratives: merge global narrative links, per-narrative snapshots & per-post emotion breakdown
  const narratives = buildRealNarratives({
    trendId: id,
    trendName: name,
    totalTrendVol: vol,
    narrativePool,
    snapshots,
    events: candidateEvents,
    narrativeEventLinks,
    narrativeSnapshots,
    topicEmo: emo,
    eventEmotionById,
  });

  // Real feed posts (stratified round-robin across X, Reddit, and Telegram so no single platform crowds out others)
  const feedByPlatform: Record<"X" | "Reddit" | "Telegram" | "YouTube", any[]> = {
    X: [],
    Reddit: [],
    Telegram: [],
    YouTube: [],
  };
  const authorCounts = new Map<string, number>();
  for (const ev of candidateEvents) {
    const p = normalizePlatformDisplay(ev.platform);
    const authorKey = `${p.name}:${String(ev.handle || ev.display_name || "anon").toLowerCase()}`;
    const seenByAuthor = authorCounts.get(authorKey) || 0;
    if (seenByAuthor >= 2 && candidateEvents.length > 10) continue;
    authorCounts.set(authorKey, seenByAuthor + 1);
    feedByPlatform[p.name].push(ev);
  }
  const stratifiedEvents: any[] = [];
  const cursors = { X: 0, Reddit: 0, Telegram: 0, YouTube: 0 };
  const order: Array<"X" | "Reddit" | "Telegram" | "YouTube"> = ["X", "Reddit", "Telegram", "YouTube"];
  const FEED_LIMIT = 36;
  while (stratifiedEvents.length < FEED_LIMIT) {
    let addedAny = false;
    for (const platKey of order) {
      if (stratifiedEvents.length >= FEED_LIMIT) break;
      const list = feedByPlatform[platKey];
      const idx = cursors[platKey];
      if (idx < list.length) {
        stratifiedEvents.push(list[idx]);
        cursors[platKey] = idx + 1;
        addedAny = true;
      }
    }
    if (!addedAny) break;
  }

  const authorHandleByExtId = new Map<string, string>();
  for (const ev of events) {
    if (ev.author_external_id && (ev.handle || ev.display_name)) {
      authorHandleByExtId.set(
        String(ev.author_external_id).toLowerCase(),
        String(ev.handle || ev.display_name).replace(/^@/, "")
      );
    }
  }

  const realFeed = stratifiedEvents.map((ev, idx) => {
    const p = normalizePlatformDisplay(ev.platform);
    const fullText = (ev.title ? `${ev.title} — ${ev.content_text || ""}` : ev.content_text || "").trim();
    const keyId = String(ev.id || ev.event_id || idx);
    const postEmotion =
      eventEmotionById.get(keyId)?.key || classifyPostEmotion(fullText, emo, baseAffectScore).key;
    const meta = emoColorMap[postEmotion] || emoColorMap.neutral;
    const rawAuthor = ev.handle || ev.display_name || `${p.name} user`;
    const author =
      p.name === "X" && !rawAuthor.startsWith("@")
        ? `@${rawAuthor}`
        : p.name === "Reddit" && !rawAuthor.startsWith("u/")
        ? `u/${rawAuthor}`
        : rawAuthor;
    const replyTarget = ev.reply_to_author_id
      ? authorHandleByExtId.get(String(ev.reply_to_author_id).toLowerCase()) || null
      : null;
    return {
      id: ev.id || `ev-${idx}`,
      platform: p.name,
      author,
      text: fullText,
      ago: formatAgeOrDate(ev.published_at || ev.observed_at),
      publishedAt: ev.published_at || ev.observed_at || null,
      likes: Number(ev.likes || 0),
      reposts: Number(ev.reposts || 0),
      replies: Number(ev.replies || 0),
      conversationId: ev.conversation_id ? String(ev.conversation_id) : null,
      isReply: Boolean(ev.reply_to_author_id),
      replyToHandle: replyTarget ? (p.name === "X" ? `@${replyTarget}` : replyTarget) : null,
      emotionKey: postEmotion,
      emotionLabel: meta.label,
      emotionColor: meta.color,
      url: resolveSourcePostUrl(ev),
    };
  });

  // Network graph: explicit social/interaction links, PageRank/KOLs, and user segment + sentiment spread over time
  const networkGraph = buildRealNetworkGraph(networkRels, events, snapshots, narrativeEventLinks);

  const shape = buildWaveShape(
    googleTrendsTimeline,
    snapshots.map((s) => Number(s.post_count || 0))
  );

  const top3Posts = selectCuratedOverviewPosts(candidateEvents, name, name, 3);

  const rawDesc =
    trendDescription ||
    latestSnap?.analytics?.description ||
    narrativePool[0]?.narrative_text ||
    latestWithAffect?.sentiment_data?.narrative?.text ||
    `${allTimeVol} posts collected across X, Reddit, Telegram, and YouTube${hubs.length ? `, centered around ${hubs.slice(0, 3).join(", ")}` : ""}.`;
  const desc = stripMarkdownAndClean(rawDesc);
  const displayName = formatTrendDisplayTitle(name);

  return {
    id,
    trendKey,
    name: displayName,
    cat: inferCategory(displayName, kw, desc),
    vol,
    reach,
    allTimeVol,
    allTimeReach,
    activeRange: range,
    growth: reconciledGrowth,
    desc,
    emo,
    emoEvidence,
    kw: kw.length > 0 ? kw : [name.replace(/^#/, "")],
    hubs: hubs.length > 0 ? hubs : ["India"],
    events: spikeEvents,
    q: name.toLowerCase(),
    label: name,
    mentions: fmtCompact(vol),
    shape,
    posts: top3Posts,
    narratives,
    lastSeenAt,
    status,
    isRealData: true,
    platformMix,
    sampleSize: Number(totalEventCount || events.length),
    uniqueAuthors: Number(uniqueAuthorsFromDb || 0),
    snapshotCount: snapshots.length,
    timeWindowLabel: computeTimeWindowLabel(earliestPostAt, latestPostAt || lastSeenAt),
    growthAvailable: snapshots.length >= 2 && Number(totalEventCount || events.length) >= 10,
    emotionAvailable: Number(totalEventCount || events.length) >= 10 && Boolean(latestWithAffect?.sentiment_data),
    seriesByPlatform,
    stateScores,
    languages,
    realFeed,
    sentimentTimeline,
    networkGraph,
    googleTrendsTimeline,
    ageDistribution,
    genderDistribution,
    cohorts,
    demoMeta,
    geoMeta,
    forecastData,
    pressIntel: latestSnap?.analytics?.pressIntel || [...snapshots].reverse().find((s) => s.analytics?.pressIntel)?.analytics?.pressIntel || null,
    domainIntelligence: (() => {
      const snapPress =
        latestSnap?.analytics?.pressIntel ||
        [...snapshots].reverse().find((s) => s.analytics?.pressIntel)?.analytics?.pressIntel ||
        null;
      const pressArts = Array.isArray(snapPress?.articles) ? snapPress.articles : [];
      const fromDb = analyzeDomainIntelligenceFromDbEvents(events, pressArts);
      return fromDb.totalLinks > 0 ? fromDb : latestSnap?.analytics?.domainIntelligence || null;
    })(),
    coordination,
  };
}

function buildRealTimeSeries(
  events: any[],
  snapshots: any[],
  googleTimeline: { date: string; value: number }[],
  bucketCount: number,
  range: string = "1H",
  rawForecastPayload: any = null,
  totalVol: number = 0
) {
  const allDated = events
    .map((ev) => ({
      pubTs: new Date(ev.published_at || ev.observed_at || 0).getTime(),
      obsTs: new Date(ev.observed_at || ev.published_at || 0).getTime(),
      ts: new Date(ev.published_at || ev.observed_at || 0).getTime(),
      platform: normalizePlatformDisplay(ev.platform).name,
      text: (ev.title || ev.content_text || "").replace(/\s+/g, " ").trim(),
      engagement: Number(ev.likes || 0) + Number(ev.reposts || 0),
    }))
    .filter((e) => Number.isFinite(e.ts) && e.ts > 0)
    .sort((a, b) => a.ts - b.ts);

  const snapTimes = snapshots
    .map((s) => new Date(s.captured_at || s.created_at || 0).getTime())
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);

  const rangeMsMap: Record<string, number> = {
    "1H": 1 * 3600_000,
    "3H": 3 * 3600_000,
    "6H": 6 * 3600_000,
    "12H": 12 * 3600_000,
    "1D": 24 * 3600_000,
    "7D": 7 * 86400_000,
    "30D": 30 * 86400_000,
  };
  const windowMs = rangeMsMap[range] || 30 * 86400_000;
  const minEventsForRange = windowMs <= 3 * 3600_000 ? 2 : 4;

  let datedEvents = allDated;
  let refMaxTs = Date.now();
  if (allDated.length >= 2) {
    refMaxTs = Math.max(
      allDated[allDated.length - 1].pubTs,
      ...allDated.map((e) => e.obsTs),
      snapTimes[snapTimes.length - 1] ?? 0
    );
    const cutoff = refMaxTs - windowMs;

    // For each platform present in the trend, keep native published_at when >= 2 posts fall
    // inside the selected window; otherwise align that platform's recently captured posts by
    // observed_at so live Reddit/Telegram activity isn't wiped to flat 0 on short or 30D views.
    const platformEffective: typeof allDated = [];
    for (const plat of ["X", "Reddit", "Telegram", "YouTube"] as const) {
      const platRows = allDated.filter((e) => e.platform === plat);
      if (platRows.length === 0) continue;

      const byPubInWin = platRows.filter((e) => e.pubTs >= cutoff && e.pubTs <= refMaxTs);
      if (byPubInWin.length >= 2) {
        platformEffective.push(...byPubInWin.map((e) => ({ ...e, ts: e.pubTs })));
      } else {
        const byObsInWin = platRows.filter((e) => e.obsTs >= cutoff && e.obsTs <= refMaxTs);
        if (byObsInWin.length >= 1) {
          platformEffective.push(...byObsInWin.map((e) => ({ ...e, ts: e.obsTs })));
        } else {
          platformEffective.push(...byPubInWin.map((e) => ({ ...e, ts: e.pubTs })));
        }
      }
    }

    if (platformEffective.length >= minEventsForRange) {
      datedEvents = platformEffective.sort((a, b) => a.ts - b.ts);
    } else {
      const within30d = allDated.filter((e) => e.obsTs >= refMaxTs - 30 * 86400_000);
      if (within30d.length >= 4) {
        datedEvents = within30d
          .map((e) => ({ ...e, ts: e.pubTs >= refMaxTs - 30 * 86400_000 ? e.pubTs : e.obsTs }))
          .sort((a, b) => a.ts - b.ts);
      }
    }
  } else if (snapTimes.length > 0) {
    refMaxTs = snapTimes[snapTimes.length - 1];
  }

  const labels: string[] = [];
  const xCounts = new Array<number | null>(bucketCount).fill(0);
  const rCounts = new Array<number | null>(bucketCount).fill(0);
  const tCounts = new Array<number | null>(bucketCount).fill(0);
  const yCounts = new Array<number | null>(bucketCount).fill(0);
  const bucketPosts: Array<Array<{ text: string; engagement: number }>> = Array.from(
    { length: bucketCount },
    () => []
  );

  let effectiveSpanMs = windowMs;
  let coverageStartLabel: string | null = null;

  if (datedEvents.length >= 2) {
    const firstEvTs = datedEvents[0].ts;
    const maxTs = Math.max(datedEvents[datedEvents.length - 1].ts, firstEvTs + 60_000);
    const rawSpan = maxTs - firstEvTs;

    // For 7D / 30D, anchor axis to the true requested window when >= 2 days of data exist
    // so early un-collected days show as missing (null) instead of zero or clipped start date.
    const shouldUseFullWindow = (range === "30D" || range === "7D") && rawSpan >= 2 * 86400_000;
    const minTs = shouldUseFullWindow ? maxTs - windowMs : firstEvTs;
    const span = Math.max(maxTs - minTs, 60_000);
    effectiveSpanMs = rawSpan;

    const firstDateStr = new Date(firstEvTs).toLocaleDateString("en-IN", {
      month: "short",
      day: "numeric",
    });
    if (shouldUseFullWindow && firstEvTs > minTs + 86400_000) {
      coverageStartLabel = `Collection started ${firstDateStr}`;
    }

    const bucketWidth = span / bucketCount;
    for (let i = 0; i < bucketCount; i++) {
      const bTs = new Date(minTs + (i / (bucketCount - 1)) * span);
      labels.push(
        span < 48 * 3600_000
          ? bTs.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })
          : bTs.toLocaleDateString("en-IN", { month: "short", day: "numeric" })
      );
    }

    for (const ev of datedEvents) {
      const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor(((ev.ts - minTs) / span) * bucketCount)));
      if (ev.platform === "X") xCounts[idx] = (xCounts[idx] ?? 0) + 1;
      else if (ev.platform === "Reddit") rCounts[idx] = (rCounts[idx] ?? 0) + 1;
      else if (ev.platform === "YouTube") yCounts[idx] = (yCounts[idx] ?? 0) + 1;
      else tCounts[idx] = (tCounts[idx] ?? 0) + 1;
      if (ev.text) {
        bucketPosts[idx].push({ text: ev.text, engagement: ev.engagement });
      }
    }

    // Mark pre-coverage buckets & multi-day unsampled gaps (no events and no snapshots) as null
    const earliestTrackedTs = Math.min(firstEvTs, snapTimes[0] ?? firstEvTs);
    for (let i = 0; i < bucketCount; i++) {
      const bStart = minTs + i * bucketWidth;
      const bEnd = bStart + bucketWidth;
      const sumBucket = (xCounts[i] ?? 0) + (rCounts[i] ?? 0) + (tCounts[i] ?? 0) + (yCounts[i] ?? 0);
      const hasSnapInBucket = snapTimes.some((st) => st >= bStart && st <= bEnd);

      if (bEnd < earliestTrackedTs && sumBucket === 0) {
        xCounts[i] = null;
        rCounts[i] = null;
        tCounts[i] = null;
        yCounts[i] = null;
      } else if (sumBucket === 0 && !hasSnapInBucket && span >= 4 * 86400_000) {
        xCounts[i] = null;
        rCounts[i] = null;
        tCounts[i] = null;
        yCounts[i] = null;
      }
    }
  } else if (googleTimeline.length >= 2) {
    const step = (googleTimeline.length - 1) / (bucketCount - 1);
    for (let i = 0; i < bucketCount; i++) {
      const pt = googleTimeline[Math.round(i * step)] || googleTimeline[googleTimeline.length - 1];
      labels.push(pt.date || `T${i + 1}`);
      xCounts[i] = pt.value;
    }
  } else {
    for (let i = 0; i < bucketCount; i++) {
      labels.push(`T${i + 1}`);
      const snap = snapshots[Math.min(snapshots.length - 1, i)];
      if (snap) xCounts[i] = Number(snap.post_count || 0);
    }
  }

  const totalCounts: (number | null)[] = xCounts.map((vx, i) => {
    const vr = rCounts[i];
    const vt = tCounts[i];
    const vy = yCounts[i];
    if (vx === null && vr === null && vt === null && vy === null) return null;
    return (vx ?? 0) + (vr ?? 0) + (vt ?? 0) + (vy ?? 0);
  });

  const nonNullTotals = totalCounts.filter((v): v is number => v !== null);
  const platformPeak = Math.max(
    ...xCounts.map((v) => v ?? 0),
    ...rCounts.map((v) => v ?? 0),
    ...tCounts.map((v) => v ?? 0),
    ...yCounts.map((v) => v ?? 0),
    1
  );
  const totalPeak = Math.max(...nonNullTotals, platformPeak, 1);

  const normWith = (arr: (number | null)[], denom: number) =>
    arr.map((v) => (v === null ? null : Math.round((v / denom) * 100)));
  const xNorm = normWith(xCounts, platformPeak);
  const rNorm = normWith(rCounts, platformPeak);
  const tNorm = normWith(tCounts, platformPeak);
  const yNorm = normWith(yCounts, platformPeak);
  const totNorm = normWith(totalCounts, totalPeak);

  // Align spike markers directly with real peaks / sharp upward inflections on the total curve
  const validIndices = totNorm
    .map((v, i) => ({ v: v ?? -1, i }))
    .filter((pt) => pt.v >= 0);
  const candidatePeaks = validIndices
    .filter((pt) => {
      const prevV = pt.i > 0 ? totNorm[pt.i - 1] : null;
      const nextV = pt.i < totNorm.length - 1 ? totNorm[pt.i + 1] : null;
      const isLocalMax = (prevV === null || pt.v >= prevV) && (nextV === null || pt.v >= nextV);
      return pt.v >= 45 && isLocalMax;
    })
    .sort((a, b) => b.v - a.v);

  const chosenPeakIndices: number[] = [];
  for (const cand of candidatePeaks) {
    if (chosenPeakIndices.every((idx) => Math.abs(idx - cand.i) >= 3)) {
      chosenPeakIndices.push(cand.i);
    }
    if (chosenPeakIndices.length >= 2) break;
  }
  if (chosenPeakIndices.length === 0 && validIndices.length > 0) {
    const top = [...validIndices].sort((a, b) => b.v - a.v)[0];
    if (top) chosenPeakIndices.push(top.i);
  }
  chosenPeakIndices.sort((a, b) => a - b);

  const spikeEvents = chosenPeakIndices.map((idx) => {
    const topPost = [...(bucketPosts[idx] || [])].sort((a, b) => b.engagement - a.engagement)[0];
    const cnt = totalCounts[idx] ?? 0;
    const rawSnippet = topPost?.text || `Activity peak (${cnt} collected posts)`;
    const shortSnippet = rawSnippet.length > 84 ? rawSnippet.slice(0, 81) + "..." : rawSnippet;
    return {
      at: bucketCount > 1 ? idx / (bucketCount - 1) : 0.5,
      t: shortSnippet,
      v: `${totNorm[idx] ?? 0} pts (${cnt} posts)`,
    };
  });

  // Compute observed curve momentum so headline growth never contradicts the chart
  const activePts = totNorm.filter((v): v is number => v !== null);
  let observedGrowthPercent: number | null = null;
  if (activePts.length >= 4) {
    const mid = Math.floor(activePts.length / 2);
    const firstHalf = activePts.slice(0, mid);
    const secondHalf = activePts.slice(mid);
    const avgFirst = firstHalf.reduce((a, b) => a + b, 0) / Math.max(1, firstHalf.length);
    const avgSecond = secondHalf.reduce((a, b) => a + b, 0) / Math.max(1, secondHalf.length);
    if (avgFirst >= 4) {
      observedGrowthPercent = Math.max(-95, Math.min(450, Math.round(((avgSecond - avgFirst) / avgFirst) * 100)));
    } else if (avgSecond > avgFirst) {
      observedGrowthPercent = Math.max(25, Math.min(450, Math.round((avgSecond - avgFirst) * 4)));
    }
  }

  // Derive smoothed anchor + backend-informed 6-step forecast tail
  const fc = rawForecastPayload?.forecast;
  const currScore = Number(rawForecastPayload?.currentSnapshot?.score || 50);
  const pred24 = typeof fc?.predictedScore24h === "number" ? fc.predictedScore24h : null;
  const fcScore = typeof fc?.forecastScore === "number" ? fc.forecastScore : 50;
  const direction = String(fc?.direction || "stable");
  const isBrokenZeroPred = pred24 === 0 && currScore >= 25 && fcScore >= 25;

  const recentMean = (arr: (number | null)[]) => {
    const clean = arr.filter((v): v is number => v !== null);
    const n = clean.length;
    if (n === 0) return 0;
    const w0 = clean[n - 1] ?? 0;
    const w1 = clean[Math.max(0, n - 2)] ?? w0;
    const w2 = clean[Math.max(0, n - 3)] ?? w1;
    return Math.round(w0 * 0.55 + w1 * 0.3 + w2 * 0.15);
  };

  const latestBucket = activePts[activePts.length - 1] ?? 0;
  const anchorBaseline = Math.max(recentMean(totNorm), Math.round(latestBucket * 0.85));

  let targetTotalIndex = anchorBaseline;
  if (fc) {
    if (pred24 !== null && !isBrokenZeroPred) {
      let scoreRatio = currScore > 0 ? pred24 / currScore : 1;
      if (Math.abs(scoreRatio - 1) < 0.03 && (direction === "breakout" || direction === "strongly_rising")) {
        scoreRatio = 1.12;
      }
      const clampedRatio = Math.max(0.65, Math.min(1.65, scoreRatio));
      targetTotalIndex = Math.round(Math.max(anchorBaseline, 12) * clampedRatio);
    } else {
      const dirShift =
        direction === "breakout" || direction === "strongly_rising"
          ? 1.28
          : direction === "rising"
            ? 1.14
            : direction === "declining" || direction === "weakening"
              ? 0.85
              : 0.96 + (fcScore - 35) * 0.004;
      targetTotalIndex = Math.round(Math.max(anchorBaseline, currScore * 0.65, 14) * dirShift);
    }
  } else {
    targetTotalIndex = Math.max(12, anchorBaseline);
  }
  targetTotalIndex = Math.max(8, Math.min(100, targetTotalIndex));

  const buildAnchoredTail = (arr: (number | null)[], targetVal: number) => {
    const clean = arr.filter((v): v is number => v !== null);
    const endVal = clean[clean.length - 1] ?? 0;
    const startAnchor = endVal > 0 ? endVal : recentMean(arr);
    return Array.from({ length: 6 }, (_, i) => {
      const t = (i + 1) / 6;
      const eased = 1 - Math.pow(1 - t, 1.5);
      return Math.max(4, Math.min(100, Math.round(startAnchor + (targetVal - startAnchor) * eased)));
    });
  };

  const sumX = xNorm.reduce<number>((a, b) => a + (b ?? 0), 0);
  const sumR = rNorm.reduce<number>((a, b) => a + (b ?? 0), 0);
  const sumT = tNorm.reduce<number>((a, b) => a + (b ?? 0), 0);
  const sumY = yNorm.reduce<number>((a, b) => a + (b ?? 0), 0);
  const sumAll = Math.max(1, sumX + sumR + sumT + sumY);

  const totalTail = buildAnchoredTail(totNorm, targetTotalIndex);
  const projectedPeakIndex = Math.max(
    1,
    Math.min(100, Math.round(Math.max(targetTotalIndex, ...totalTail)))
  );

  const activeDays = Math.max(1, Math.min(30, effectiveSpanMs / 86400_000));
  const observedVol = Math.max(datedEvents.length, Math.round(totalVol * (datedEvents.length / Math.max(1, allDated.length))));
  const baseDailyMentions = Math.max(1, Math.round(observedVol / activeDays));
  const tailEnd = totalTail[totalTail.length - 1] ?? projectedPeakIndex;
  const histRef = Math.max(10, recentMean(totNorm));
  const growthMultiplier = Math.max(0.75, Math.min(1.5, tailEnd / histRef));
  const projectedDailyMentions = Math.max(1, Math.round(baseDailyMentions * growthMultiplier));

  return {
    seriesByPlatform: {
      labels,
      X: xNorm,
      Reddit: rNorm,
      Telegram: tNorm,
      YouTube: yNorm,
      total: totNorm,
      rawCounts: {
        X: xCounts,
        Reddit: rCounts,
        Telegram: tCounts,
        YouTube: yCounts,
        total: totalCounts,
      },
      coverageStartLabel,
      forecastTail: {
        X: buildAnchoredTail(xNorm, Math.round(targetTotalIndex * Math.max(0.25, sumX / sumAll))),
        Reddit: buildAnchoredTail(rNorm, Math.round(targetTotalIndex * Math.max(0.1, sumR / sumAll))),
        Telegram: buildAnchoredTail(tNorm, Math.round(targetTotalIndex * Math.max(0.08, sumT / sumAll))),
        YouTube: buildAnchoredTail(yNorm, Math.round(targetTotalIndex * Math.max(0.08, sumY / sumAll))),
        total: totalTail,
      },
    },
    projectedPeakIndex,
    projectedDailyMentions,
    spikeEvents,
    observedGrowthPercent,
  };
}

function computeEmotionMixFromPosts(
  posts: any[],
  eventEmotionById: Map<string, { key: EmotionKey; confidence: number }>,
  fallbackEmo: Record<string, number>
): Record<string, number> {
  if (!posts || posts.length === 0) return fallbackEmo;
  const counts: Record<EmotionKey, number> = {
    excitement: 0,
    supportive: 0,
    anxiety: 0,
    sarcasm: 0,
    against: 0,
    neutral: 0,
  };
  for (let i = 0; i < posts.length; i++) {
    const ev = posts[i];
    const keyId = String(ev.id || ev.event_id || i);
    const fullText = (ev.title ? `${ev.title} — ${ev.content_text || ""}` : ev.content_text || "").trim();
    const cls = eventEmotionById.get(keyId) || classifyPostEmotion(fullText, fallbackEmo);
    counts[cls.key] = (counts[cls.key] || 0) + 1;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const out: Record<string, number> = {
    excitement: Math.round((counts.excitement / total) * 100),
    supportive: Math.round((counts.supportive / total) * 100),
    anxiety: Math.round((counts.anxiety / total) * 100),
    sarcasm: Math.round((counts.sarcasm / total) * 100),
    against: Math.round((counts.against / total) * 100),
    neutral: Math.round((counts.neutral / total) * 100),
  };
  const diff = 100 - Object.values(out).reduce((a, b) => a + b, 0);
  out.neutral = Math.max(0, out.neutral + diff);
  return out;
}

function buildRealNarratives(params: {
  trendId: string;
  trendName: string;
  totalTrendVol: number;
  narrativePool: any[];
  snapshots: any[];
  events: any[];
  narrativeEventLinks?: any[];
  narrativeSnapshots?: any[];
  topicEmo: Record<string, number>;
  eventEmotionById: Map<string, { key: EmotionKey; confidence: number }>;
}): Narrative[] {
  const {
    trendId,
    trendName,
    totalTrendVol,
    narrativePool,
    snapshots,
    events,
    narrativeEventLinks = [],
    narrativeSnapshots = [],
    topicEmo,
    eventEmotionById,
  } = params;

  if (!narrativePool || narrativePool.length === 0) return [];

  const eventById = new Map<string, any>();
  const eventByExtId = new Map<string, any>();
  for (const ev of events) {
    if (ev.id) eventById.set(String(ev.id), ev);
    if (ev.event_id) eventByExtId.set(String(ev.event_id), ev);
  }

  // Group relational links (`narrative_event_links`) and snapshots (`narrative_snapshots`)
  const linkedEventIdsByNar = new Map<string, Array<{ ev: any; relevance: number }>>();
  for (const link of narrativeEventLinks) {
    const nid = String(link.narrative_id || "");
    const ev = eventById.get(String(link.event_id || ""));
    if (!nid || !ev) continue;
    if (!linkedEventIdsByNar.has(nid)) linkedEventIdsByNar.set(nid, []);
    linkedEventIdsByNar.get(nid)!.push({ ev, relevance: Number(link.relevance || 0.5) });
  }

  const snapsByNar = new Map<string, any[]>();
  for (const ns of narrativeSnapshots) {
    const nid = String(ns.narrative_id || "");
    if (!nid) continue;
    if (!snapsByNar.has(nid)) snapsByNar.set(nid, []);
    snapsByNar.get(nid)!.push(ns);
  }

  // Also check snapshot JSONB `sentiment_data.narratives` if relational rows aren't populated yet
  const latestWithNarSummaries = [...snapshots]
    .reverse()
    .find((s) => Array.isArray(s.sentiment_data?.narratives) && s.sentiment_data.narratives.length > 0);
  const summaryByNarId = new Map<string, any>();
  for (const sNar of latestWithNarSummaries?.sentiment_data?.narratives || []) {
    if (sNar?.id) summaryByNarId.set(String(sNar.id), sNar);
  }

  // Fallback keyword/emotion matcher for any narrative without persisted event links
  const stopWords = new Set(["about", "their", "there", "these", "those", "users", "social", "media", "posts", "discussing", "react", "reactions", "sharing"]);
  const tokenizeNar = (item: any) => {
    const raw = `${item.title || ""} ${item.narrative_text || ""} ${(item.keywords || []).join(" ")}`.toLowerCase();
    return raw
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w));
  };

  const result: Narrative[] = [];
  const totalLinkedCounts = narrativePool.reduce((sum, item) => {
    const nid = String(item.id || "");
    const relCnt = Number(item.relevant_event_count || linkedEventIdsByNar.get(nid)?.length || 0);
    return sum + relCnt;
  }, 0);

  for (let i = 0; i < narrativePool.length; i++) {
    const item = narrativePool[i];
    const narId = String(item.id || `${trendId}-n-${i}`);
    const matchingSnaps = snapsByNar.get(narId) || snapshots.filter((s) => s.sentiment_data?.narrative?.id === item.id);
    const snapSummary = summaryByNarId.get(narId);

    // 1. Resolve events strictly belonging to THIS narrative
    let narEvents: any[] = [];
    const dbLinked = linkedEventIdsByNar.get(narId);
    if (dbLinked && dbLinked.length > 0) {
      narEvents = dbLinked.sort((a, b) => b.relevance - a.relevance).map((x) => x.ev);
    } else if (Array.isArray(snapSummary?.eventIds) && snapSummary.eventIds.length > 0) {
      narEvents = snapSummary.eventIds
        .map((eid: string) => eventByExtId.get(String(eid)) || eventById.get(String(eid)))
        .filter(Boolean);
    } else if (narrativePool.length === 1) {
      narEvents = events;
    } else {
      const toks = tokenizeNar(item);
      const scored = events
        .map((ev) => {
          const txt = `${ev.title || ""} ${ev.content_text || ""}`.toLowerCase();
          const hits = toks.reduce((acc, tok) => acc + (txt.includes(tok) ? 1 : 0), 0);
          return { ev, hits };
        })
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits);
      narEvents = scored.map((x) => x.ev);
      if (narEvents.length === 0 && events.length > 0) {
        narEvents = events.filter((_, idx) => idx % narrativePool.length === i);
      }
    }

    // 2. Assigned post count for THIS narrative
    const rawRelCount = Number(item.relevant_event_count || snapSummary?.relevantEventCount || narEvents.length || 0);
    const assignedPostsCount =
      totalLinkedCounts > 0 && totalTrendVol > 0
        ? Math.max(1, Math.round((rawRelCount / totalLinkedCounts) * totalTrendVol))
        : rawRelCount > 0
          ? rawRelCount
          : Math.max(1, Math.round(totalTrendVol / Math.max(1, narrativePool.length)));

    // 3. Cross-platform mix over ONLY THIS narrative's assigned events (round-robin sample for modal)
    const platMap = new Map<Platform, number>([
      ["X", 0],
      ["Reddit", 0],
      ["Telegram", 0],
      ["YouTube", 0],
    ]);
    const platBuckets: Record<Platform, any[]> = { X: [], Reddit: [], Telegram: [], YouTube: [] };
    for (const ev of narEvents) {
      const p = normalizePlatformDisplay(ev.platform).name;
      platMap.set(p, (platMap.get(p) || 0) + 1);
      platBuckets[p].push(ev);
    }
    const platforms: NarrativePlatformShare[] = Array.from(platMap.entries())
      .filter(([, count]) => count > 0)
      .map(([platform, count]) => ({ platform, count }));

    const stratifiedNarPosts: any[] = [];
    const platOrder: Platform[] = ["X", "Reddit", "Telegram", "YouTube"];
    const pIdx: Record<Platform, number> = { X: 0, Reddit: 0, Telegram: 0, YouTube: 0 };
    while (stratifiedNarPosts.length < 8) {
      let pushed = false;
      for (const pk of platOrder) {
        if (stratifiedNarPosts.length >= 8) break;
        const arr = platBuckets[pk];
        if (pIdx[pk] < arr.length) {
          stratifiedNarPosts.push(arr[pIdx[pk]++]);
          pushed = true;
        }
      }
      if (!pushed) break;
    }

    const posts: NarrativePost[] = stratifiedNarPosts.map((ev, idx) => {
      const p = normalizePlatformDisplay(ev.platform);
      const rawAuthor = ev.handle || ev.display_name || `${p.name} user`;
      const author =
        p.name === "X" && !rawAuthor.startsWith("@")
          ? `@${rawAuthor}`
          : p.name === "Reddit" && !rawAuthor.startsWith("u/")
            ? `u/${rawAuthor}`
            : rawAuthor;
      return {
        id: ev.id || `${narId}-np-${idx}`,
        platform: p.name,
        author,
        text: (ev.title ? `${ev.title} — ${ev.content_text || ""}` : ev.content_text || "").trim(),
        timestamp: formatAgeOrDate(ev.published_at || ev.observed_at),
        likes: Number(ev.likes || 0),
        reposts: Number(ev.reposts || 0),
      };
    });

    // 4. Narrative-specific emotional mix & sentiment badge (NOT copied blindly from overall trend!)
    const latestNarSnap = matchingSnaps[matchingSnaps.length - 1];
    const narAffectPayload = latestNarSnap?.affect || snapSummary?.affect || null;
    const narDistPayload = latestNarSnap?.distribution || snapSummary?.distribution || null;

    const narPostEmo = computeEmotionMixFromPosts(narEvents, eventEmotionById, topicEmo);
    const narJevEmo =
      narAffectPayload || narDistPayload
        ? mapSentimentDataToEmo({ affect: narAffectPayload, distribution: narDistPayload })
        : null;

    // Blend JEV batch affect (when narrative-specific) with narrative-linked post emotion breakdown
    const narrativeEmo: Record<string, number> = narJevEmo && narEvents.length > 0
      ? (() => {
          const blended: Record<string, number> = {};
          const keys = ["excitement", "supportive", "anxiety", "sarcasm", "against", "neutral"];
          for (const k of keys) {
            blended[k] = Math.round((narJevEmo[k] || 0) * 0.45 + (narPostEmo[k] || 0) * 0.55);
          }
          const diff = 100 - Object.values(blended).reduce((a, b) => a + b, 0);
          blended.neutral = Math.max(0, blended.neutral + diff);
          return blended;
        })()
      : narJevEmo || narPostEmo;

    const rawSentimentResult =
      item.latest_sentiment ||
      latestNarSnap?.sentiment_result ||
      snapSummary?.sentimentResult ||
      latestNarSnap?.sentiment_data?.result;

    const rawNarText = String(item.narrative_text || "").trim();
    const firstClause = rawNarText.split(/[.:—]/)[0]?.trim() || "";
    const narTitle =
      item.title && String(item.title).trim().length >= 4
        ? String(item.title).trim().slice(0, 72)
        : firstClause.length >= 16
          ? firstClause.slice(0, 72)
          : rawNarText.slice(0, 72) || `${trendName} discourse`;

    const derivedSentiment = resolveNarrativeSentiment({
      title: narTitle,
      description: rawNarText,
      rawResult: rawSentimentResult,
      dist: narDistPayload,
      emo: narrativeEmo,
      eventCount: narEvents.length,
    });

    // Compute distinct temporal sparkline from THIS narrative's own event timestamps (or matching narrative snapshots)
    const allEvTs = events
      .map((ev) => new Date(ev.published_at || ev.observed_at || 0).getTime())
      .filter((t) => Number.isFinite(t) && t > 0);
    const narEvTs = narEvents
      .map((ev) => new Date(ev.published_at || ev.observed_at || 0).getTime())
      .filter((t) => Number.isFinite(t) && t > 0)
      .sort((a, b) => a - b);

    let activitySeries: number[] | undefined;
    if (matchingSnaps.length >= 2) {
      const candidate = matchingSnaps.map((s) => Number(s.relevant_event_count ?? s.post_count ?? 0));
      if (Math.max(...candidate) > Math.min(...candidate)) {
        activitySeries = candidate;
      }
    }
    if (!activitySeries && narEvTs.length >= 2 && allEvTs.length >= 2) {
      const tMin = Math.min(...allEvTs);
      const tMax = Math.max(...allEvTs, tMin + 60_000);
      const bins = new Array<number>(8).fill(0);
      const tSpan = tMax - tMin;
      for (const ts of narEvTs) {
        const bIdx = Math.min(7, Math.max(0, Math.floor(((ts - tMin) / tSpan) * 8)));
        bins[bIdx] += 1;
      }
      if (Math.max(...bins) > Math.min(...bins)) {
        activitySeries = bins;
      }
    }

    result.push({
      id: narId,
      title: narTitle,
      description: rawNarText,
      assignedPostsCount,
      activitySeries,
      sentiment: derivedSentiment,
      platforms,
      growth: computeGrowth(matchingSnaps.length >= 2 ? matchingSnaps : snapshots, Number(latestNarSnap?.score || 0)),
      updatedAt: item.updated_at || item.created_at,
      posts,
      emo: narrativeEmo,
      ...(item.cluster_id
        ? {
            clusterId: String(item.cluster_id),
            clusterLabel: String(item.cluster_label || ""),
            clusterStatus: String(item.cluster_status || "provisional"),
            clusterNarrativeCount: Number(item.cluster_narrative_count || 1),
          }
        : {}),
    });
  }

  return result;
}

function cleanActorHandle(rawHandle: any, extId?: any): string | null {
  const tryStr = (val: any) => (typeof val === "string" ? val.trim() : "");
  let h = tryStr(rawHandle);
  if (!h && extId) {
    h = tryStr(extId).replace(/^external:[^:]+:/i, "").replace(/^(x|reddit|telegram):/i, "");
  }
  if (!h) return null;
  const low = h.toLowerCase();
  if (low === "unknown" || low === "null" || low === "undefined" || /^\d{12,}$/.test(h)) {
    return null;
  }
  return h.replace(/^@/, "");
}

type NodeSentiment = "positive" | "negative" | "mixed" | "neutral";
type KolRole = "kol" | "bridge" | "seed" | "participant";

const SEGMENT_META: Record<string, { label: string; orderFallback: number }> = {
  community: { label: "Grassroots Community", orderFallback: 1 },
  finance: { label: "Finance & Markets", orderFallback: 2 },
  tech: { label: "Tech & AI", orderFallback: 3 },
  sports: { label: "Sports & Culture", orderFallback: 4 },
  creators: { label: "Creators & Voices", orderFallback: 5 },
  politics: { label: "Politics & Civic", orderFallback: 6 },
  media: { label: "Media & News", orderFallback: 7 },
};

function classifyActorSegment(actor: {
  bio?: string | null;
  displayName?: string;
  label: string;
  subreddit?: string | null;
  verified?: boolean;
  followers: number;
  samplePost?: string | null;
}): { id: string; label: string } {
  const bio = (actor.bio || "").toLowerCase();
  const handle = `${actor.label} ${actor.displayName || ""}`.toLowerCase();
  const sub = (actor.subreddit || "").toLowerCase();
  const text = `${bio} ${handle} ${sub} ${(actor.samplePost || "").toLowerCase()}`;

  // Strong bio/identity match first (highest precision for real accounts)
  const bioIdentity = `${bio} ${handle} ${sub}`;
  if (
    /\b(reuters|apnews|bbc|cnn|cbsnews|nbc|abc|nytimes|wsj|bloomberg|nypost|tmz|franceinfo|folha|noticias|ndtv|timesofindia|thehindu|indianexpress|dna|radio_formula|news|breaking|journal|newspaper|press|magazine|correspondent|editor|reporter|anchor|broadcast|tv|media)\b/.test(
      bioIdentity
    ) ||
    (actor.verified && actor.followers >= 500_000 && /\b(daily|post|times|news|gazette|chronicle|herald)\b/.test(bioIdentity))
  ) {
    return { id: "media", label: SEGMENT_META.media.label };
  }

  if (
    /\b(finance|invest|investor|fund manager|cio|capital|stock|stocks|equity|markets|trader|trading|futures|crypto|bitcoin|btc|eth|defi|hedge|portfolio|wealth|wallstreet|indianstreetbets|yahoofinance|zerohedge|polymarket|kobeissi|fintech|economist)\b/.test(
      text
    )
  ) {
    return { id: "finance", label: SEGMENT_META.finance.label };
  }

  if (
    /\b(politic|policy|minister|mp|mla|senator|congress|parliament|bjp|aap|inc|democrat|republican|conservative|liberal|gov|election|diplomat|breitbart|bennyjohnson|ilhan|scaramucci|whitehouse|pmo|supreme court)\b/.test(
      text
    )
  ) {
    return { id: "politics", label: SEGMENT_META.politics.label };
  }

  if (
    /\b(ai|artificial intelligence|llm|gpt|grok|openai|anthropic|software|developer|engineer|coding|programmer|startup|founder|cto|tech|cloud|devops|cyber|technology|machine learning|ml)\b/.test(
      text
    )
  ) {
    return { id: "tech", label: SEGMENT_META.tech.label };
  }

  if (
    /\b(football|soccer|cricket|ipl|bcci|fifa|uefa|premier league|champions|nba|nfl|f1|athlete|coach|club|fc|fcbarcelona|chelsea|manutd|music|spotify|album|song|concert|movie|cinema|bollywood|hollywood|gaming|esports|gamer)\b/.test(
      text
    )
  ) {
    return { id: "sports", label: SEGMENT_META.sports.label };
  }

  if (
    /\b(creator|podcast|podcaster|youtube|youtuber|streamer|writer|author|columnist|comedian|artist|filmmaker|speaker|curator|entrepreneur|popbase|influencer|host)\b/.test(
      bioIdentity
    ) ||
    actor.followers >= 25_000 ||
    actor.verified
  ) {
    return { id: "creators", label: SEGMENT_META.creators.label };
  }

  return { id: "community", label: SEGMENT_META.community.label };
}

function inferActorSentiment(
  linkedSentiments: { label?: string | null; stance?: string | null }[],
  samplePost?: string | null
): NodeSentiment {
  if (linkedSentiments.length > 0) {
    let pos = 0;
    let neg = 0;
    let mix = 0;
    let neu = 0;
    for (const s of linkedSentiments) {
      const lbl = (s.label || "").toLowerCase();
      const stance = (s.stance || "").toLowerCase();
      if (stance === "oppose" || lbl === "negative") neg += 2;
      else if (lbl === "positive" || stance === "support") pos += 1;
      else if (lbl === "mixed") mix += 1;
      else neu += 1;
    }
    if (neg > pos && neg >= mix) return "negative";
    if (pos > neg && pos > mix) return "positive";
    if (mix > 0) return "mixed";
    if (neu > 0) return "neutral";
  }

  const txt = (samplePost || "").toLowerCase();
  if (!txt) return "neutral";
  const negHits = (
    txt.match(
      /\b(crash|scam|fraud|worst|terrible|angry|fail|failed|disaster|lie|lies|corrupt|boycott|hate|crisis|loss|losses|ban|arrest|protest|toxic|dead|shame|destroy)\b/g
    ) || []
  ).length;
  const posHits = (
    txt.match(
      /\b(legend|honor|honored|brilliant|great|best|win|won|growth|record|success|love|proud|amazing|strong|rally|bullish|celebrate|inspiring|hero|iconic)\b/g
    ) || []
  ).length;
  if (negHits > posHits) return "negative";
  if (posHits > negHits && posHits >= 1) return "positive";
  if (posHits > 0 && negHits > 0) return "mixed";
  return "neutral";
}

function buildRealNetworkGraph(
  networkRels: any[],
  events: any[],
  snapshots: any[],
  narrativeEventLinks: any[] = []
) {
  const tierColor = (tier: "origin" | "catalyst" | "hub") => {
    if (tier === "origin") return "#fbbc04";
    if (tier === "hub") return "#1a73e8";
    return "#5f6368";
  };

  type ActorAcc = {
    id: string;
    label: string;
    displayName?: string;
    bio: string | null;
    subreddit: string | null;
    avatarUrl: string | null;
    verified: boolean;
    platform: string;
    followers: number;
    engagement: number;
    degree: number;
    inDegree: number;
    outDegree: number;
    firstTs: number;
    backendScore: number;
    backendPagerank: number;
    backendBetweenness: number;
    samplePost: string | null;
    linkedSentiments: { label?: string | null; stance?: string | null }[];
  };

  const eventSentimentMap = new Map<string, { label?: string | null; stance?: string | null }[]>();
  for (const nel of narrativeEventLinks) {
    const eid = String(nel.event_id || "");
    if (!eid) continue;
    if (!eventSentimentMap.has(eid)) eventSentimentMap.set(eid, []);
    eventSentimentMap.get(eid)!.push({ label: nel.sentiment_label, stance: nel.stance });
  }

  const actorMap = new Map<string, ActorAcc>();
  const ensureActor = (handle: string, plat: string, ts: number): ActorAcc => {
    const key = handle.toLowerCase();
    if (!actorMap.has(key)) {
      actorMap.set(key, {
        id: handle,
        label: handle,
        bio: null,
        subreddit: null,
        avatarUrl: null,
        verified: false,
        platform: (plat || "x").toLowerCase(),
        followers: 0,
        engagement: 0,
        degree: 0,
        inDegree: 0,
        outDegree: 0,
        firstTs: ts > 0 ? ts : 0,
        backendScore: 0,
        backendPagerank: 0,
        backendBetweenness: 0,
        samplePost: null,
        linkedSentiments: [],
      });
    }
    const existing = actorMap.get(key)!;
    if (ts > 0 && (existing.firstTs === 0 || ts < existing.firstTs)) {
      existing.firstTs = ts;
    }
    return existing;
  };

  // Active recent window floor so ancient archived forwards don't distort propagation order
  const validEventTs = events
    .map((ev) => new Date(ev.published_at || ev.observed_at || 0).getTime())
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);
  const maxRecentTs = validEventTs.length > 0 ? validEventTs[validEventTs.length - 1] : 0;
  const recentFloorTs = maxRecentTs > 0 ? maxRecentTs - 30 * 86400_000 : 0;
  const recentCount = validEventTs.filter((t) => t >= recentFloorTs).length;
  const clampTs = (ts: number) => (recentCount >= 4 && ts > 0 && ts < recentFloorTs ? 0 : ts);

  const handleByExternalAuthorId = new Map<string, string>();
  const handleByEventId = new Map<string, string>();
  const threadParticipants = new Map<string, { handle: string; plat: string; ts: number }[]>();

  // 1. Hydrate actors from events, authors, bios, and event-level narrative sentiment
  for (const ev of events) {
    const handle = cleanActorHandle(ev.handle || ev.display_name);
    if (!handle) continue;
    if (ev.author_external_id) {
      handleByExternalAuthorId.set(String(ev.author_external_id).toLowerCase(), handle);
    }
    if (ev.event_id) {
      handleByEventId.set(String(ev.event_id).toLowerCase(), handle);
    }
    const rawTs = new Date(ev.published_at || ev.observed_at || 0).getTime() || 0;
    const ts = clampTs(rawTs);
    const plat = (ev.platform || "x").toLowerCase();
    const actor = ensureActor(handle, plat, ts);
    if (ev.display_name && !actor.displayName) actor.displayName = String(ev.display_name);
    if (ev.bio && !actor.bio) actor.bio = String(ev.bio);
    const subVal = ev.subreddit ?? ev.platform_data?.subreddit;
    if (subVal && !actor.subreddit) actor.subreddit = String(subVal);
    if (ev.profile_image_url && !actor.avatarUrl) actor.avatarUrl = String(ev.profile_image_url);
    if (ev.verified) actor.verified = true;
    actor.followers = Math.max(actor.followers, Number(ev.follower_count || 0));
    const evEng = Number(ev.likes || 0) + Number(ev.reposts || 0) * 2 + Number(ev.replies || 0);
    actor.engagement += evEng;
    if (!actor.samplePost && typeof ev.content_text === "string" && ev.content_text.trim()) {
      const cleanTxt = ev.content_text.replace(/\s+/g, " ").trim();
      actor.samplePost = cleanTxt.length > 150 ? cleanTxt.slice(0, 147) + "..." : cleanTxt;
    }
    const evSents = eventSentimentMap.get(String(ev.id || ""));
    if (evSents) actor.linkedSentiments.push(...evSents);
    if (ev.conversation_id) {
      const cid = String(ev.conversation_id);
      if (!threadParticipants.has(cid)) threadParticipants.set(cid, []);
      threadParticipants.get(cid)!.push({ handle, plat, ts });
    }
  }

  // 2. Merge backend centrality & topInfluencers signals (PageRank, Betweenness, InfluenceScore)
  const latestNetSnap = [...snapshots]
    .reverse()
    .find((s) => Number(s.net_nodes || 0) > 0 || s.net_data?.topInfluencers?.length > 0);
  const snapNodesList: any[] = Array.isArray(latestNetSnap?.net_data?.nodes)
    ? latestNetSnap.net_data.nodes
    : [];
  const topInfList: any[] = Array.isArray(latestNetSnap?.net_data?.topInfluencers)
    ? latestNetSnap.net_data.topInfluencers
    : [];

  const backendHandleByNodeId = new Map<string, string>();
  for (const nodeItem of [...snapNodesList, ...topInfList]) {
    const handle = cleanActorHandle(nodeItem.username || nodeItem.label, nodeItem.id);
    if (!handle) continue;
    if (nodeItem.id) backendHandleByNodeId.set(String(nodeItem.id), handle);
    const actor = ensureActor(handle, nodeItem.platform || "x", 0);
    if (nodeItem.displayName && !actor.displayName) actor.displayName = String(nodeItem.displayName);
    actor.followers = Math.max(
      actor.followers,
      Number(nodeItem.networkSignals?.followers || nodeItem.networkSignals?.reach || 0)
    );
    actor.engagement = Math.max(
      actor.engagement,
      Number(nodeItem.networkSignals?.totalInteractions || 0)
    );
    actor.backendScore = Math.max(
      actor.backendScore,
      Number(nodeItem.influenceScore || nodeItem.score || 0)
    );
    actor.backendPagerank = Math.max(
      actor.backendPagerank,
      Number(nodeItem.centrality?.pagerank || 0)
    );
    actor.backendBetweenness = Math.max(
      actor.backendBetweenness,
      Number(nodeItem.centrality?.betweennessCentrality || 0)
    );
  }

  // 3. Collect ALL explicit directed social/interaction links
  const rawEdges: { source: string; target: string; ts: number; type: string; weight: number }[] = [];
  const edgeSeen = new Set<string>();
  const relCounts = { follow: 0, reply: 0, quote: 0, mention: 0, repost: 0, total: 0 };

  const addRawEdge = (srcHandle: string, tgtHandle: string, ts: number, type: string, weight = 1) => {
    if (srcHandle.toLowerCase() === tgtHandle.toLowerCase()) return;
    const normType = (type || "mention").toLowerCase();
    const key = `${srcHandle.toLowerCase()}->${tgtHandle.toLowerCase()}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    rawEdges.push({ source: srcHandle, target: tgtHandle, ts, type: normType, weight });
    if (normType === "follow") relCounts.follow += 1;
    else if (normType === "reply") relCounts.reply += 1;
    else if (normType === "quote") relCounts.quote += 1;
    else if (normType === "repost" || normType === "share") relCounts.repost += 1;
    else relCounts.mention += 1;
    relCounts.total += 1;
  };

  for (const rel of networkRels) {
    if (rel.source_handle && rel.source_external_id) {
      handleByExternalAuthorId.set(String(rel.source_external_id).toLowerCase(), String(rel.source_handle).replace(/^@/, ""));
    }
    if (rel.target_handle && rel.target_external_id) {
      handleByExternalAuthorId.set(String(rel.target_external_id).toLowerCase(), String(rel.target_handle).replace(/^@/, ""));
    }
    const src = cleanActorHandle(rel.source_handle, rel.source_external_id);
    const tgt = cleanActorHandle(rel.target_handle, rel.target_external_id);
    if (!src || !tgt) continue;
    const ts = clampTs(new Date(rel.occurred_at || 0).getTime() || 0);
    const plat = (rel.platform || "x").toLowerCase();
    const sActor = ensureActor(src, plat, ts);
    const tActor = ensureActor(tgt, plat, ts);
    if (rel.source_name && !sActor.displayName) sActor.displayName = String(rel.source_name);
    if (rel.target_name && !tActor.displayName) tActor.displayName = String(rel.target_name);
    if (rel.source_bio && !sActor.bio) sActor.bio = String(rel.source_bio);
    if (rel.target_bio && !tActor.bio) tActor.bio = String(rel.target_bio);
    if (rel.source_avatar && !sActor.avatarUrl) sActor.avatarUrl = String(rel.source_avatar);
    if (rel.target_avatar && !tActor.avatarUrl) tActor.avatarUrl = String(rel.target_avatar);
    if (rel.source_verified) sActor.verified = true;
    if (rel.target_verified) tActor.verified = true;
    sActor.followers = Math.max(sActor.followers, Number(rel.source_followers || 0));
    tActor.followers = Math.max(tActor.followers, Number(rel.target_followers || 0));
    sActor.degree += 1;
    tActor.degree += 1;
    sActor.outDegree += 1;
    tActor.inDegree += 1;
    const relType = String(rel.relationship_type || "mention").toLowerCase();
    const w = relType === "quote" ? 3 : relType === "reply" ? 2 : relType === "follow" ? 1.5 : 1;
    addRawEdge(sActor.id, tActor.id, ts, relType, w);
  }

  for (const ev of events) {
    const src = cleanActorHandle(ev.handle || ev.display_name);
    if (!src) continue;
    const ts = clampTs(new Date(ev.published_at || ev.observed_at || 0).getTime() || 0);
    const plat = (ev.platform || "x").toLowerCase();

    // Direct reply_to_author_id resolved to known author handle
    if (ev.reply_to_author_id) {
      const rKey = String(ev.reply_to_author_id).toLowerCase();
      const tgt = handleByExternalAuthorId.get(rKey) || cleanActorHandle(null, ev.reply_to_author_id);
      if (tgt && tgt.toLowerCase() !== src.toLowerCase()) {
        const sActor = ensureActor(src, plat, ts);
        const tActor = ensureActor(tgt, plat, ts);
        sActor.degree += 1;
        tActor.degree += 1;
        sActor.outDegree += 1;
        tActor.inDegree += 1;
        addRawEdge(sActor.id, tActor.id, ts, "reply", 2);
      }
    }

    // Direct quote_of_id or forward_of_id resolved to collected original post author
    const quotedId = ev.quote_of_id || ev.forward_of_id;
    if (quotedId) {
      const tgt = handleByEventId.get(String(quotedId).toLowerCase());
      if (tgt && tgt.toLowerCase() !== src.toLowerCase()) {
        const sActor = ensureActor(src, plat, ts);
        const tActor = ensureActor(tgt, plat, ts);
        sActor.degree += 1;
        tActor.degree += 1;
        sActor.outDegree += 1;
        tActor.inDegree += 1;
        addRawEdge(sActor.id, tActor.id, ts, ev.quote_of_id ? "quote" : "repost", 3);
      }
    }

    const mentions: any[] = Array.isArray(ev.mentions) ? ev.mentions : [];
    for (const m of mentions.slice(0, 4)) {
      const tgt = cleanActorHandle(typeof m === "string" ? m : m?.handle || m?.username);
      if (!tgt || tgt.toLowerCase() === src.toLowerCase()) continue;
      const sActor = ensureActor(src, plat, ts);
      const tActor = ensureActor(tgt, plat, ts);
      sActor.degree += 1;
      tActor.degree += 1;
      sActor.outDegree += 1;
      tActor.inDegree += 1;
      addRawEdge(sActor.id, tActor.id, ts, "mention", 1);
    }
  }

  // Co-thread conversation links (connects participants conversing inside shared discussion threads)
  for (const [, parts] of threadParticipants) {
    if (parts.length < 2) continue;
    const sorted = [...parts].sort((a, b) => (a.ts || Infinity) - (b.ts || Infinity));
    const root = sorted[0];
    const seenInThread = new Set<string>([root.handle.toLowerCase()]);
    for (const p of sorted.slice(1, 10)) {
      const k = p.handle.toLowerCase();
      if (seenInThread.has(k)) continue;
      seenInThread.add(k);
      const sActor = ensureActor(p.handle, p.plat, p.ts);
      const tActor = ensureActor(root.handle, root.plat, root.ts);
      sActor.degree += 1;
      tActor.degree += 1;
      sActor.outDegree += 1;
      tActor.inDegree += 1;
      addRawEdge(sActor.id, tActor.id, p.ts, "reply", 2);
    }
  }

  const netDataEdges: any[] = Array.isArray(latestNetSnap?.net_data?.edges)
    ? latestNetSnap.net_data.edges
    : [];
  for (const e of netDataEdges.slice(0, 120)) {
    const src = backendHandleByNodeId.get(String(e.source)) || cleanActorHandle(null, e.source);
    const tgt = backendHandleByNodeId.get(String(e.target)) || cleanActorHandle(null, e.target);
    if (!src || !tgt) continue;
    const ts = clampTs(new Date(e.firstInteraction || e.lastInteraction || 0).getTime() || 0);
    const sActor = ensureActor(src, "x", ts);
    const tActor = ensureActor(tgt, "x", ts);
    sActor.degree += 1;
    tActor.degree += 1;
    sActor.outDegree += 1;
    tActor.inDegree += 1;
    const edgeType =
      Number(e.interactions?.quotes || 0) > 0
        ? "quote"
        : Number(e.interactions?.replies || 0) > 0
          ? "reply"
          : Number(e.interactions?.follows || 0) > 0
            ? "follow"
            : "mention";
    addRawEdge(sActor.id, tActor.id, ts, edgeType, Number(e.weight || 1));
  }

  // 4. Run real weighted PageRank across the full link graph
  const actorList = Array.from(actorMap.values());
  if (actorList.length === 0) {
    return {
      nodes: [],
      edges: [],
      segments: [],
      segmentFlows: [],
      relationshipBreakdown: relCounts,
      seedLabel: "No influence nodes collected yet",
      topHubLabel: "Pending hub signals",
      amplificationFactor: null,
      density: 0,
      communities: 0,
    };
  }

  const N = actorList.length;
  const idxByKey = new Map<string, number>();
  actorList.forEach((a, i) => idxByKey.set(a.id.toLowerCase(), i));
  const outAdj: { to: number; w: number }[][] = Array.from({ length: N }, () => []);
  const outWeightSum = new Float64Array(N);
  for (const e of rawEdges) {
    const s = idxByKey.get(e.source.toLowerCase());
    const t = idxByKey.get(e.target.toLowerCase());
    if (s !== undefined && t !== undefined && s !== t) {
      outAdj[s].push({ to: t, w: e.weight });
      outWeightSum[s] += e.weight;
    }
  }

  let pr = new Float64Array(N).fill(1 / N);
  const damping = 0.85;
  for (let iter = 0; iter < 15; iter++) {
    const next = new Float64Array(N).fill((1 - damping) / N);
    let sinkSum = 0;
    for (let i = 0; i < N; i++) {
      if (outWeightSum[i] === 0) sinkSum += pr[i];
      else {
        for (const edge of outAdj[i]) {
          next[edge.to] += damping * pr[i] * (edge.w / outWeightSum[i]);
        }
      }
    }
    const sinkShare = (damping * sinkSum) / N;
    for (let i = 0; i < N; i++) next[i] += sinkShare;
    pr = next;
  }
  const maxPr = Math.max(1e-9, ...Array.from(pr));

  // Classify every actor's Segment, Sentiment, PageRank & KOL Score
  const enrichedActors = actorList.map((a, i) => {
    const seg = classifyActorSegment(a);
    const sentiment = inferActorSentiment(a.linkedSentiments, a.samplePost);
    const pagerank = Math.max(a.backendPagerank, pr[i]);
    const prNorm = Math.min(1, pagerank / maxPr);
    const folScore = a.followers > 0 ? Math.min(48, Math.log10(a.followers + 1) * 6.5) : 0;
    const inDegScore = Math.min(26, a.inDegree * 5.2 + prNorm * 16);
    const engScore = a.engagement > 0 ? Math.min(16, Math.log10(a.engagement + 1) * 5.2) : 0;
    const degBonus = Math.min(10, a.degree * 2.0 + a.backendScore * 0.08);
    const influenceScore = Math.round(Math.min(100, Math.max(8, folScore + inDegScore + engScore + degBonus)));
    return {
      ...a,
      segmentId: seg.id,
      segmentLabel: seg.label,
      sentiment,
      pagerank,
      betweenness: a.backendBetweenness,
      influenceScore,
    };
  });

  // 5. Consolidate into active User Segments (keep 3 or 4 segments with meaningful signal)
  const enrichedByKey = new Map(enrichedActors.map((a) => [a.id.toLowerCase(), a]));
  const rawSegStats = new Map<
    string,
    { id: string; label: string; actors: typeof enrichedActors; explicitTouches: number }
  >();
  for (const a of enrichedActors) {
    if (!rawSegStats.has(a.segmentId)) {
      rawSegStats.set(a.segmentId, {
        id: a.segmentId,
        label: a.segmentLabel,
        actors: [],
        explicitTouches: 0,
      });
    }
    const s = rawSegStats.get(a.segmentId)!;
    s.actors.push(a);
    s.explicitTouches += a.degree;
  }

  // Pick up to 4 strongest segments (prioritizing segments that actually have actors + interactions)
  const rankedSegments = Array.from(rawSegStats.values()).sort(
    (a, b) => b.actors.length * 2 + b.explicitTouches - (a.actors.length * 2 + a.explicitTouches)
  );
  const chosenSegments = rankedSegments.slice(0, 4);
  const activeSegIds = new Set(chosenSegments.map((s) => s.id));
  const fallbackSeg =
    chosenSegments.find((s) => s.id === "community") ||
    chosenSegments[chosenSegments.length - 1] ||
    { id: "community", label: SEGMENT_META.community.label };

  // Fold tiny 1-2 outlier segment actors into active fallback segment so every column is substantive
  for (const a of enrichedActors) {
    if (!activeSegIds.has(a.segmentId)) {
      a.segmentId = fallbackSeg.id;
      a.segmentLabel = fallbackSeg.label;
    }
  }

  // Order active segments chronologically from left to right (early onset segment -> peak diffusion segment)
  const segGroups = new Map<string, typeof enrichedActors>();
  for (const a of enrichedActors) {
    if (!segGroups.has(a.segmentId)) segGroups.set(a.segmentId, []);
    segGroups.get(a.segmentId)!.push(a);
  }

  const orderedSegEntries = Array.from(segGroups.entries()).map(([segId, members]) => {
    const dated = members.map((m) => m.firstTs).filter((t) => t > 0).sort((a, b) => a - b);
    const onsetIdx = dated.length > 0 ? Math.min(dated.length - 1, Math.floor(dated.length * 0.2)) : 0;
    const onsetTs = dated.length > 0 ? dated[onsetIdx] : Infinity;
    const avgFol = members.reduce((sum, m) => sum + m.followers, 0) / Math.max(1, members.length);
    return {
      id: segId,
      label: SEGMENT_META[segId]?.label || segId,
      members,
      onsetTs,
      avgFol,
      orderFallback: SEGMENT_META[segId]?.orderFallback || 99,
    };
  });

  orderedSegEntries.sort((a, b) => {
    // If onset timestamps differ meaningfully (> 90s), order strictly chronologically
    if (Number.isFinite(a.onsetTs) && Number.isFinite(b.onsetTs) && Math.abs(a.onsetTs - b.onsetTs) > 90_000) {
      return a.onsetTs - b.onsetTs;
    }
    if (Number.isFinite(a.onsetTs) !== Number.isFinite(b.onsetTs)) {
      return Number.isFinite(a.onsetTs) ? -1 : 1;
    }
    // Otherwise Grassroots -> Domain Segments -> Creators -> Institutional Media
    return a.orderFallback - b.orderFallback || a.avgFol - b.avgFol;
  });

  // 6. Topology-first node selection (keep connected hubs/bridges + explicit link pairs + earliest seeds, <= 24 total)
  const selectedKeys = new Set<string>();
  const perSegCap = orderedSegEntries.length >= 4 ? 6 : 7;
  const segPickedCount = new Map<string, number>();

  const tryPick = (actor: (typeof enrichedActors)[number] | undefined): boolean => {
    if (!actor) return false;
    const k = actor.id.toLowerCase();
    if (selectedKeys.has(k)) return true;
    const curSegCount = segPickedCount.get(actor.segmentId) || 0;
    if (curSegCount >= perSegCap || selectedKeys.size >= 24) return false;
    selectedKeys.add(k);
    segPickedCount.set(actor.segmentId, curSegCount + 1);
    return true;
  };

  // Adjacency for pulling real connected neighbors into selected hubs
  const neighborMap = new Map<string, { handle: string; crossSeg: boolean; weight: number }[]>();
  for (const e of rawEdges) {
    const sAcc = enrichedByKey.get(e.source.toLowerCase());
    const tAcc = enrichedByKey.get(e.target.toLowerCase());
    if (!sAcc || !tAcc) continue;
    const crossSeg = sAcc.segmentId !== tAcc.segmentId;
    const sk = sAcc.id.toLowerCase();
    const tk = tAcc.id.toLowerCase();
    if (!neighborMap.has(sk)) neighborMap.set(sk, []);
    if (!neighborMap.has(tk)) neighborMap.set(tk, []);
    neighborMap.get(sk)!.push({ handle: tk, crossSeg, weight: e.weight });
    neighborMap.get(tk)!.push({ handle: sk, crossSeg, weight: e.weight });
  }

  // Pass A: Anchor each segment's top 2 Key Opinion Leaders + earliest Seed
  for (const seg of orderedSegEntries) {
    const byKol = [...seg.members].sort((a, b) => b.influenceScore - a.influenceScore || b.inDegree - a.inDegree);
    const byEarliest = [...seg.members].filter((m) => m.firstTs > 0).sort((a, b) => a.firstTs - b.firstTs);
    if (byEarliest[0]) tryPick(byEarliest[0]);
    for (const kol of byKol.slice(0, 2)) tryPick(kol);
  }

  // Pass B: Pull connected neighbors of already-selected KOLs (prioritizing cross-segment links & real interaction pairs!)
  const anchorKeys = Array.from(selectedKeys);
  for (const ak of anchorKeys) {
    const nbrs = (neighborMap.get(ak) || []).sort(
      (a, b) => Number(b.crossSeg) - Number(a.crossSeg) || b.weight - a.weight
    );
    for (const nb of nbrs.slice(0, 5)) {
      if (selectedKeys.size >= 24) break;
      tryPick(enrichedByKey.get(nb.handle));
    }
  }

  // Pass C: Pull strongest remaining explicit cross-segment & connected pairs across the graph
  const sortedEdgesForTopology = [...rawEdges].sort((a, b) => {
    const sa = enrichedByKey.get(a.source.toLowerCase());
    const ta = enrichedByKey.get(a.target.toLowerCase());
    const sb = enrichedByKey.get(b.source.toLowerCase());
    const tb = enrichedByKey.get(b.target.toLowerCase());
    const ca = sa && ta && sa.segmentId !== ta.segmentId ? 1 : 0;
    const cb = sb && tb && sb.segmentId !== tb.segmentId ? 1 : 0;
    return cb * 10 + b.weight + (tb?.followers || 0) * 1e-7 - (ca * 10 + a.weight + (ta?.followers || 0) * 1e-7);
  });
  for (const e of sortedEdgesForTopology) {
    if (selectedKeys.size >= 24) break;
    const sA = enrichedByKey.get(e.source.toLowerCase());
    const tA = enrichedByKey.get(e.target.toLowerCase());
    if (sA && tA) {
      const sCount = segPickedCount.get(sA.segmentId) || 0;
      const tCount = segPickedCount.get(tA.segmentId) || 0;
      if (sCount < perSegCap && tCount < perSegCap && selectedKeys.size <= 22) {
        tryPick(tA);
        tryPick(sA);
      }
    }
  }

  // Pass D: Top up each segment cleanly from highest-signal members
  for (const seg of orderedSegEntries) {
    const rest = [...seg.members].sort(
      (a, b) => b.degree * 8 + b.influenceScore - (a.degree * 8 + a.influenceScore)
    );
    for (const m of rest) {
      if (selectedKeys.size >= 24) break;
      tryPick(m);
    }
  }

  const chosenActors = Array.from(selectedKeys)
    .map((k) => enrichedByKey.get(k)!)
    .filter(Boolean);

  // Assign smooth chronological steps (blending real firstTs rank + segment emergence order)
  const datedChosen = chosenActors.filter((a) => a.firstTs > 0).sort((a, b) => a.firstTs - b.firstTs);
  const rankStepByKey = new Map<string, number>();
  datedChosen.forEach((a, idx) => {
    rankStepByKey.set(a.id.toLowerCase(), Math.round((idx / Math.max(1, datedChosen.length - 1)) * 88));
  });

  // Compute Segment X Columns across viewBox 760x380
  const segCount = Math.max(1, orderedSegEntries.length);
  const canvasLeft = 24;
  const canvasWidth = 712;
  const colWidth = Math.round(canvasWidth / segCount);
  const earliestGlobalTs = orderedSegEntries
    .map((s) => s.onsetTs)
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b)[0];

  const formatRelTime = (ts: number, segIdx: number) => {
    if (!Number.isFinite(ts) || !Number.isFinite(earliestGlobalTs) || earliestGlobalTs <= 0) {
      return `Phase ${segIdx + 1}`;
    }
    const diffMin = Math.max(0, Math.round((ts - earliestGlobalTs) / 60_000));
    if (diffMin === 0) return "T+0m";
    if (diffMin < 60) return `T+${diffMin}m`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 48) return `T+${diffHr}h`;
    return `T+${Math.round(diffHr / 24)}d`;
  };

  // Layout chosen nodes vertically inside their segment lane, ordered by influence (KOLs top -> lower reach below)
  const finalNodes: any[] = [];
  const segmentsMeta: any[] = [];

  orderedSegEntries.forEach((seg, segIdx) => {
    const xCenter = Math.round(canvasLeft + colWidth * (segIdx + 0.5));
    const segNodes = chosenActors
      .filter((a) => a.segmentId === seg.id)
      .sort((a, b) => b.influenceScore - a.influenceScore || b.followers - a.followers);

    const count = Math.max(1, segNodes.length);
    const topPad = 76;
    const bottomPad = 336;
    const usableH = bottomPad - topPad;
    const xStagger = segCount >= 4 ? 18 : 26;

    const segStepFloor = Math.round((segIdx / Math.max(1, segCount - 1)) * 66);

    segNodes.forEach((n, i) => {
      const yBase = count === 1 ? (topPad + bottomPad) / 2 : topPad + (i / (count - 1)) * usableH;
      const xOffset = count > 2 ? (i % 2 === 0 ? -1 : 1) * xStagger : 0;
      const tier: "origin" | "catalyst" | "hub" =
        n.influenceScore >= 58 || n.followers >= 200_000
          ? "hub"
          : segIdx === 0 && n.firstTs > 0
            ? "origin"
            : "catalyst";
      const r =
        tier === "hub"
          ? Math.max(12, Math.min(18, Math.round(9 + n.influenceScore * 0.09)))
          : tier === "origin"
            ? Math.max(9, Math.min(13, Math.round(7 + n.influenceScore * 0.06)))
            : Math.max(9, Math.min(13, Math.round(7 + n.influenceScore * 0.07)));

      const baseRankStep = rankStepByKey.get(n.id.toLowerCase());
      const step =
        baseRankStep !== undefined
          ? Math.min(96, Math.max(0, Math.round(baseRankStep * 0.65 + segStepFloor * 0.35)))
          : Math.min(96, segStepFloor + Math.round((i / Math.max(1, count)) * 22));

      finalNodes.push({
        id: n.id,
        label: n.label,
        displayName: n.displayName,
        x: Math.round(xCenter + xOffset),
        y: Math.round(yBase),
        r,
        c: tierColor(tier),
        step,
        platform: n.platform,
        tier,
        kolRole: "participant" as KolRole,
        segmentId: seg.id,
        segmentLabel: seg.label,
        sentiment: n.sentiment,
        influenceScore: n.influenceScore,
        pagerank: Number((n.pagerank * 100).toFixed(2)),
        betweenness: Number(n.betweenness.toFixed(4)),
        followers: n.followers,
        engagement: n.engagement,
        avatarUrl: n.avatarUrl,
        verified: n.verified,
        bio: n.bio,
        degree: n.degree,
        inDegree: 0,
        outDegree: 0,
        firstSeenAt: n.firstTs > 0 ? new Date(n.firstTs).toISOString() : null,
        samplePost: n.samplePost,
      });
    });

    // Aggregate true Sentiment Mix over ALL actors belonging to this segment in the trend
    const sentimentMix = { positive: 0, mixed: 0, negative: 0, neutral: 0 };
    let totalSegFollowers = 0;
    let kolCount = 0;
    for (const m of seg.members) {
      sentimentMix[m.sentiment] += 1;
      totalSegFollowers += m.followers;
      if (m.influenceScore >= 58 || m.followers >= 200_000) kolCount += 1;
    }
    const domEntries = Object.entries(sentimentMix).sort((a, b) => b[1] - a[1]);
    const dominantSentiment = (domEntries[0]?.[0] || "neutral") as NodeSentiment;
    const topSegActor = [...seg.members].sort((a, b) => b.influenceScore - a.influenceScore)[0];

    segmentsMeta.push({
      id: seg.id,
      label: seg.label,
      xCenter,
      colWidth,
      firstSeenAt: Number.isFinite(seg.onsetTs) ? new Date(seg.onsetTs).toISOString() : null,
      relativeTime: formatRelTime(seg.onsetTs, segIdx),
      step: segStepFloor,
      nodeCount: seg.members.length,
      kolCount,
      totalFollowers: totalSegFollowers,
      sentimentMix,
      dominantSentiment,
      topKol: topSegActor ? `@${topSegActor.label}` : null,
    });
  });

  // 7. Wire ONLY real observed explicit edges between rendered nodes (no fake person links!)
  const finalIdxByKey = new Map<string, number>();
  finalNodes.forEach((n, idx) => finalIdxByKey.set(n.id.toLowerCase(), idx));

  const finalEdges: any[] = [];
  const crossSegmentBridgeNodes = new Set<number>();
  const finalEdgeKeys = new Set<string>();

  for (const e of rawEdges) {
    const sIdx = finalIdxByKey.get(e.source.toLowerCase());
    const tIdx = finalIdxByKey.get(e.target.toLowerCase());
    if (sIdx === undefined || tIdx === undefined || sIdx === tIdx) continue;
    const key = `${sIdx}->${tIdx}`;
    if (finalEdgeKeys.has(key)) continue;
    finalEdgeKeys.add(key);

    const sNode = finalNodes[sIdx];
    const tNode = finalNodes[tIdx];
    const crossSegment = sNode.segmentId !== tNode.segmentId;
    if (crossSegment) {
      crossSegmentBridgeNodes.add(sIdx);
      crossSegmentBridgeNodes.add(tIdx);
    }
    sNode.outDegree += 1;
    tNode.inDegree += 1;
    finalEdges.push({
      sIdx,
      tIdx,
      step: Math.max(sNode.step, tNode.step),
      type: e.type,
      weight: e.weight,
      isExplicit: true,
      crossSegment,
    });
  }

  for (const n of finalNodes) {
    n.degree = n.inDegree + n.outDegree;
  }

  // Assign authentic KOL / Bridge / Seed roles
  const earliestOverallNode = [...finalNodes]
    .filter((n) => n.firstSeenAt)
    .sort((a, b) => new Date(a.firstSeenAt).getTime() - new Date(b.firstSeenAt).getTime())[0];

  finalNodes.forEach((n, idx) => {
    if (n.influenceScore >= 58 || n.followers >= 200_000 || n.inDegree >= 2) {
      n.kolRole = "kol";
      n.tier = "hub";
      n.c = "#1a73e8";
    } else if (crossSegmentBridgeNodes.has(idx) || n.betweenness > 0) {
      n.kolRole = "bridge";
    } else if (
      n.segmentId === segmentsMeta[0]?.id &&
      (earliestOverallNode?.id === n.id || n.step <= 18)
    ) {
      n.kolRole = "seed";
      n.tier = "origin";
      n.c = "#fbbc04";
    }
  });

  // 8. Compute strictly chronological directed cross-segment flows (preserving temporal direction & sentiment shifts)
  const segIdxById = new Map<string, number>();
  const segMetaById = new Map<string, (typeof segmentsMeta)[number]>();
  segmentsMeta.forEach((seg, idx) => {
    segIdxById.set(seg.id, idx);
    segMetaById.set(seg.id, seg);
  });

  const directedFlowAgg = new Map<
    string,
    {
      fromId: string;
      fromLabel: string;
      toId: string;
      toLabel: string;
      explicitLinks: number;
      step: number;
      earliestTs: number;
      fromSentiment: NodeSentiment;
      toSentiment: NodeSentiment;
    }
  >();

  for (const e of rawEdges) {
    const sA = enrichedByKey.get(e.source.toLowerCase());
    const tA = enrichedByKey.get(e.target.toLowerCase());
    if (!sA || !tA || sA.segmentId === tA.segmentId) continue;

    const sSegIdx = segIdxById.get(sA.segmentId);
    const tSegIdx = segIdxById.get(tA.segmentId);
    if (sSegIdx === undefined || tSegIdx === undefined) continue;
    // Orient propagation strictly chronologically along observed links (earlier actor -> later actor).
    // When timestamps fall within the same 60s window or are absent, fall back to explicit link direction when ordered.
    let fromActor = sA;
    let toActor = tA;
    if (sA.firstTs > 0 && tA.firstTs > 0 && Math.abs(sA.firstTs - tA.firstTs) > 60_000) {
      if (sA.firstTs > tA.firstTs) {
        fromActor = tA;
        toActor = sA;
      }
    } else if (sSegIdx > tSegIdx) {
      continue;
    }

    const fromSeg = segMetaById.get(fromActor.segmentId);
    const toSeg = segMetaById.get(toActor.segmentId);
    if (!fromSeg || !toSeg || fromSeg.id === toSeg.id) continue;

    const key = `${fromSeg.id}->${toSeg.id}`;
    const edgeTs =
      e.ts > 0
        ? e.ts
        : toActor.firstTs > 0
          ? toActor.firstTs
          : Infinity;
    const cur = directedFlowAgg.get(key);
    if (!cur) {
      directedFlowAgg.set(key, {
        fromId: fromSeg.id,
        fromLabel: fromSeg.label,
        toId: toSeg.id,
        toLabel: toSeg.label,
        explicitLinks: 1,
        step: Math.max(fromSeg.step, toSeg.step),
        earliestTs: edgeTs,
        fromSentiment: fromSeg.dominantSentiment,
        toSentiment: toSeg.dominantSentiment,
      });
    } else {
      cur.explicitLinks += 1;
      cur.earliestTs = Math.min(cur.earliestTs, edgeTs);
    }
  }

  const segmentFlows = Array.from(directedFlowAgg.values())
    .sort((a, b) => {
      if (Number.isFinite(a.earliestTs) && Number.isFinite(b.earliestTs) && a.earliestTs !== b.earliestTs) {
        return a.earliestTs - b.earliestTs;
      }
      return a.step - b.step || b.explicitLinks - a.explicitLinks;
    })
    .map((item) => ({
      fromId: item.fromId,
      fromLabel: item.fromLabel,
      toId: item.toId,
      toLabel: item.toLabel,
      explicitLinks: item.explicitLinks,
      step: item.step,
      fromSentiment: item.fromSentiment,
      toSentiment: item.toSentiment,
      firstTransitionAt: Number.isFinite(item.earliestTs) ? new Date(item.earliestTs).toISOString() : null,
    }));

  // Summary KPIs
  const seedNode =
    earliestOverallNode ||
    finalNodes.find((n) => n.segmentId === segmentsMeta[0]?.id) ||
    finalNodes[0];
  const topHub = [...finalNodes].sort(
    (a, b) => b.influenceScore - a.influenceScore || b.inDegree - a.inDegree || b.followers - a.followers
  )[0];

  let amplificationFactor: string | null = null;
  if (seedNode && topHub && topHub.followers > Math.max(1, seedNode.followers) * 2) {
    const ratio = topHub.followers / Math.max(100, seedNode.followers);
    amplificationFactor = ratio >= 1000 ? `${Math.round(ratio / 1000)}K× reach lift` : `${Math.round(ratio)}× reach lift`;
  }

  return {
    nodes: finalNodes,
    edges: finalEdges.slice(0, 120),
    segments: segmentsMeta,
    segmentFlows,
    relationshipBreakdown: relCounts,
    seedLabel: segmentsMeta[0]?.label
      ? `${segmentsMeta[0].label}${seedNode ? ` (@${seedNode.label})` : ""}`
      : seedNode
        ? `@${seedNode.label}`
        : "Origin pending",
    topHubLabel: topHub
      ? `@${topHub.label}${topHub.followers > 0 ? ` (${fmtCompact(topHub.followers)} fol.)` : ""}`
      : "Hub pending",
    amplificationFactor,
    density: Number(
      latestNetSnap?.density ||
        (finalEdges.length / Math.max(1, finalNodes.length * (finalNodes.length - 1))).toFixed(3)
    ),
    communities: Math.max(segmentsMeta.length, Number(latestNetSnap?.communities || 0)),
  };
}

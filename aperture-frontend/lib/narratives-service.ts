import { getDbPool } from "./db";
import { REGION_OF, STATES } from "./core-data";
import { getSwrJson, setSwrJson } from "./redis-cache";
import {
  type CoordinationIntelligence,
  type CoordinationSummary,
  mapCoordinationDetailRow,
  mapCoordinationSummaryRow,
} from "./coordination-types";

export type ClusterStatus = "established" | "provisional" | "merged" | "archived";
export type NarrativeTimeRange = "1H" | "6H" | "1D" | "7D" | "30D" | "all";

const RANGE_HOURS: Record<Exclude<NarrativeTimeRange, "all">, number> = {
  "1H": 1,
  "6H": 6,
  "1D": 24,
  "7D": 24 * 7,
  "30D": 24 * 30,
};

export function normalizeNarrativeRange(raw?: string | null): NarrativeTimeRange {
  const up = String(raw || "all").trim().toUpperCase();
  if (up === "1H" || up === "6H" || up === "1D" || up === "7D" || up === "30D") return up;
  return "all";
}

export interface StateGeoItem {
  state: string;
  region: string;
  postCount: number;
  authorCount: number;
  score: number;
}

export interface RegionMacroItem {
  region: "North" | "West" | "South" | "East & North-East";
  postCount: number;
  sharePct: number;
  stateCount: number;
}

export interface NarrativeClusterTrendLink {
  trendId: string;
  trendKey: string;
  trendLabel: string;
  category: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  batchCount: number;
  relevantEventCount: number;
  latestSentiment: string | null;
  latestStance: string | null;
}

export interface BreakdownCounts {
  positive: number;
  negative: number;
  neutral: number;
  mixed: number;
}

export interface StanceBreakdownCounts {
  support: number;
  oppose: number;
  neutral: number;
  discussing: number;
}

export interface NarrativeClusterSummary {
  id: string;
  status: ClusterStatus;
  label: string;
  description: string;
  keywords: string[];
  narrativeCount: number;
  meanCohesion: number;
  trendCount: number;
  totalEvents: number;
  totalBatches: number;
  dominantSentiment: string | null;
  dominantStance: string | null;
  sentimentBreakdown: BreakdownCounts;
  stanceBreakdown: StanceBreakdownCounts;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  updatedAt: string;
  topTrends: NarrativeClusterTrendLink[];
  activitySeries: number[];
  growthPct: number | null;
  coordination?: CoordinationSummary | null;
}

export interface NarrativeExplorerSummary {
  totalClusters: number;
  establishedClusters: number;
  provisionalClusters: number;
  mergedClusters: number;
  crossTrendClusters: number;
  totalNarratives: number;
  clusteredNarratives: number;
  totalEventsCovered: number;
  coordinatedClusters?: number;
  mixedClusters?: number;
}

export interface NarrativeMemberDetail {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  assignedSimilarity: number;
  assignmentMethod: string;
  assignmentMetadata: Record<string, unknown>;
  assignedAt: string;
  eventCount: number;
  dominantSentiment: string | null;
  dominantStance: string | null;
  trends: Array<{
    trendId: string;
    trendKey: string;
    trendLabel: string;
    relevantEventCount: number;
    latestSentiment: string | null;
    latestStance: string | null;
  }>;
}

export interface NarrativeGrowthPoint {
  capturedAt: string;
  batchVolume: number;
  relevantEventCount: number;
  snapshotCount: number;
  dominantSentiment: string | null;
}

export interface NarrativeEvidencePost {
  id: string;
  platform: string;
  authorHandle: string;
  authorName: string;
  authorVerified: boolean;
  text: string;
  publishedAt: string | null;
  url: string | null;
  likes: number;
  reposts: number;
  replies: number;
  relevance: number;
  sentimentLabel: string | null;
  stance: string | null;
  trendLabel: string;
  narrativeTitle: string;
}

export interface RelatedNarrativeCluster {
  id: string;
  status: string;
  label: string;
  description: string;
  narrativeCount: number;
  trendCount: number;
  similarity: number;
}

export interface PlatformMixShares {
  X: number;
  Reddit: number;
  Telegram: number;
  YouTube: number;
}

export interface NarrativeClusterDetail extends NarrativeClusterSummary {
  range: NarrativeTimeRange;
  labelVersion: number;
  promotedAt: string | null;
  createdAt: string;
  mergedFromCount: number;
  platformMix: PlatformMixShares;
  uniqueAuthors: number;
  totalEngagement: number;
  emotionMix: Record<string, number> | null;
  stateScores: Record<string, number>;
  hubs: string[];
  stateBreakdown: StateGeoItem[];
  regionTotals: RegionMacroItem[];
  geoSource: "authors_profile" | "none";
  memberNarratives: NarrativeMemberDetail[];
  trends: NarrativeClusterTrendLink[];
  growthTimeline: NarrativeGrowthPoint[];
  evidencePosts: NarrativeEvidencePost[];
  mergeHistory: Array<{
    id: string;
    sourcePoolId: string;
    sourceLabel: string | null;
    centroidSimilarity: number | null;
    movedNarratives: number;
    mergeReason: string;
    mergedAt: string;
  }>;
  relatedClusters: RelatedNarrativeCluster[];
  coordination?: CoordinationIntelligence | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanProseText(raw: unknown): string {
  const cleaned = String(raw || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:Online\s+)?[Dd]iscussions\s+(?:primarily\s+)?(?:center|focus)\s+on\s+/i, "")
    .replace(/,?\s+(?:often\s+)?(?:highlighting|underscoring)\s+/gi, ", focusing on ");
  if (!cleaned) return "";
  return /^[a-z]/.test(cleaned) ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : cleaned;
}

function normalizeSentiment(val: string | null | undefined): keyof BreakdownCounts | null {
  const s = String(val || "").toLowerCase().trim();
  if (!s) return null;
  if (s === "positive" || s === "pos") return "positive";
  if (s === "negative" || s === "neg") return "negative";
  if (s === "mixed" || s === "uncertain") return "mixed";
  if (s === "neutral") return "neutral";
  return null;
}

function normalizeStance(val: string | null | undefined): keyof StanceBreakdownCounts | null {
  const s = String(val || "").toLowerCase().trim();
  if (!s) return null;
  if (s === "support" || s === "supporting") return "support";
  if (s === "oppose" || s === "against" || s === "critical") return "oppose";
  if (s === "discussing" || s === "questioning") return "discussing";
  if (s === "neutral") return "neutral";
  return null;
}

function computeDominantKey(counts: BreakdownCounts | StanceBreakdownCounts): string | null {
  let bestKey: string | null = null;
  let bestVal = 0;
  for (const [k, v] of Object.entries(counts as unknown as Record<string, number>)) {
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  return bestKey;
}

function parseKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item || "").trim();
    const low = clean.toLowerCase();
    if (!clean || seen.has(low)) continue;
    seen.add(low);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

function scaleBreakdownToTotal<T extends object>(raw: T, targetTotal: number): T {
  const entries = Object.entries(raw as unknown as Record<string, number>);
  const sum = entries.reduce((a, [, v]) => a + Number(v || 0), 0);
  if (sum <= 0 || targetTotal <= 0) return raw;
  const scaled: Record<string, number> = {};
  for (const [k, v] of entries) {
    scaled[k] = Math.round((Number(v || 0) / sum) * targetTotal);
  }
  return scaled as unknown as T;
}

function extractPostUrl(row: {
  canonical?: unknown;
  source?: unknown;
  urls?: unknown;
}): string | null {
  const canonical = row.canonical as Record<string, any> | undefined;
  const source = row.source as Record<string, any> | undefined;
  const urls = Array.isArray(row.urls) ? row.urls : [];
  const candidate =
    canonical?.post?.url ||
    canonical?.url ||
    source?.url ||
    source?.permalink ||
    (typeof urls[0] === "string" ? urls[0] : urls[0]?.url);
  return typeof candidate === "string" && candidate.startsWith("http") ? candidate : null;
}

const GEO_ALIAS_MAP: Array<[RegExp, string]> = [
  [/\b(new delhi|nct of delhi|delhi ncr|delhi)\b/i, "Delhi"],
  [/\b(jammu\s*&?\s*kashmir|jammu and kashmir|srinagar|jammu|j\s*&\s*k)\b/i, "Jammu & Kashmir"],
  [/\b(ladakh|leh)\b/i, "Ladakh"],
  [/\b(bengaluru|bangalore|mysuru|mysore|mangalore|mangaluru|hubballi|hubli|belagavi|belgaum|karnataka)\b/i, "Karnataka"],
  [/\b(mumbai|navi mumbai|pune|nagpur|thane|nashik|aurangabad|solapur|kolhapur|maharashtra)\b/i, "Maharashtra"],
  [/\b(hyderabad|secunderabad|warangal|nizamabad|telangana)\b/i, "Telangana"],
  [/\b(chennai|madras|coimbatore|madurai|trichy|tiruchirappalli|salem|puducherry|pondicherry|tamil nadu)\b/i, "Tamil Nadu"],
  [/\b(kolkata|calcutta|howrah|durgapur|siliguri|asansol|west bengal)\b/i, "West Bengal"],
  [/\b(ahmedabad|surat|vadodara|baroda|rajkot|gandhinagar|bhavnagar|gujarat)\b/i, "Gujarat"],
  [/\b(jaipur|udaipur|jodhpur|kota|ajmer|bikaner|rajasthan)\b/i, "Rajasthan"],
  [/\b(lucknow|noida|greater noida|kanpur|varanasi|banaras|agra|prayagraj|allahabad|ghaziabad|meerut|gorakhpur|uttar pradesh)\b/i, "Uttar Pradesh"],
  [/\b(gurugram|gurgaon|faridabad|panipat|ambala|rohtak|hisar|haryana)\b/i, "Haryana"],
  [/\b(patna|gaya|muzaffarpur|bhagalpur|bihar)\b/i, "Bihar"],
  [/\b(bhopal|indore|gwalior|jabalpur|ujjain|madhya pradesh)\b/i, "Madhya Pradesh"],
  [/\b(bhubaneswar|cuttack|rourkela|puri|orissa|odisha)\b/i, "Odisha"],
  [/\b(kochi|cochin|thiruvananthapuram|trivandrum|kozhikode|calicut|thrissur|kerala)\b/i, "Kerala"],
  [/\b(guwahati|dispur|dibrugarh|silchar|assam)\b/i, "Assam"],
  [/\b(ranchi|jamshedpur|dhanbad|bokaro|jharkhand)\b/i, "Jharkhand"],
  [/\b(raipur|bhilai|bilaspur|chhattisgarh)\b/i, "Chhattisgarh"],
  [/\b(dehradun|haridwar|rishikesh|nainital|haldwani|uttarakhand)\b/i, "Uttarakhand"],
  [/\b(shimla|manali|dharamshala|solan|himachal Pradesh|himachal)\b/i, "Himachal"],
  [/\b(amritsar|ludhiana|jalandhar|patiala|mohali|chandigarh|punjab)\b/i, "Punjab"],
  [/\b(vijayawada|visakhapatnam|vizag|tirupati|guntur|nellore|andhra pradesh)\b/i, "Andhra Pradesh"],
  [/\b(panaji|panjim|margao|vasco|goa)\b/i, "Goa"],
  [/\b(imphal|manipur)\b/i, "Manipur"],
  [/\b(shillong|meghalaya)\b/i, "Meghalaya"],
  [/\b(agartala|tripura)\b/i, "Tripura"],
  [/\b(aizawl|mizoram)\b/i, "Mizoram"],
  [/\b(kohima|dimapur|nagaland)\b/i, "Nagaland"],
  [/\b(itanagar|arunachal pradesh|arunachal)\b/i, "Arunachal"],
  [/\b(andaman|nicobar|port blair)\b/i, "Andaman"],
  [/\b(gangtok|sikkim)\b/i, "Sikkim"],
];

const CANONICAL_STATE_SET = new Set<string>(STATES.map((s) => String(s[0])));

function resolveIndianState(raw: string | null | undefined): string | null {
  const cleaned = String(raw || "").replace(/[_|]+/g, " ").trim();
  if (!cleaned) return null;
  for (const st of CANONICAL_STATE_SET) {
    if (cleaned.toLowerCase() === st.toLowerCase()) return st;
  }
  for (const [re, target] of GEO_ALIAS_MAP) {
    if (re.test(cleaned)) return target;
  }
  return null;
}

export interface ListClustersOptions {
  q?: string;
  status?: "all" | "established" | "provisional";
  sentiment?: string;
  stance?: string;
  minTrends?: number;
  range?: string;
  authenticity?: "all" | "organic" | "mixed" | "coordinated";
  sort?: "cross-trend" | "most-active" | "most-narratives" | "highest-cohesion" | "most-recent" | "most-coordinated";
  limit?: number;
  offset?: number;
}

export type ListClustersResult = {
  summary: NarrativeExplorerSummary;
  clusters: NarrativeClusterSummary[];
  totalMatched: number;
};

const NARRATIVES_SOFT_TTL_MS = 45_000;
const NARRATIVES_REDIS_TTL_SEC = 300;
const NARRATIVES_REDIS_PREFIX = "aperture:cache:narratives:list:";

interface NarrativesCacheEntry {
  fetchedAt: number;
  expiresAt: number;
  data: ListClustersResult;
}

const globalForNarratives = globalThis as unknown as {
  __apertureNarrativesCache?: {
    entries: Map<string, NarrativesCacheEntry>;
    inFlight: Map<string, Promise<ListClustersResult>>;
    refreshing: Set<string>;
  };
};

function getNarrativesCache() {
  if (!globalForNarratives.__apertureNarrativesCache) {
    globalForNarratives.__apertureNarrativesCache = {
      entries: new Map(),
      inFlight: new Map(),
      refreshing: new Set(),
    };
  }
  return globalForNarratives.__apertureNarrativesCache;
}

function buildDefaultBrowseCacheKey(opts: ListClustersOptions): string | null {
  if (String(opts.q || "").trim()) return null;
  if (opts.status && opts.status !== "all") return null;
  if (opts.sentiment) return null;
  if (opts.stance) return null;
  if (Number(opts.minTrends || 0) > 0) return null;
  if (opts.range && opts.range !== "all") return null;
  if (opts.authenticity && opts.authenticity !== "all") return null;
  const sort = opts.sort || "cross-trend";
  const limit = Math.min(100, Math.max(1, Number(opts.limit || 36)));
  const offset = Math.max(0, Number(opts.offset || 0));
  return `${sort}:${limit}:${offset}`;
}

export async function listNarrativeClusters(opts: ListClustersOptions = {}): Promise<ListClustersResult> {
  const pool = getDbPool();
  if (!pool) {
    throw new Error("PostgreSQL DATABASE_URL is not configured");
  }

  const cacheKey = buildDefaultBrowseCacheKey(opts);
  if (!cacheKey) {
    return listNarrativeClustersFromDb(pool, opts);
  }

  const cache = getNarrativesCache();
  const now = Date.now();
  const existing = cache.entries.get(cacheKey);
  if (existing) {
    if (existing.expiresAt <= now && !cache.refreshing.has(cacheKey)) {
      cache.refreshing.add(cacheKey);
      void listNarrativeClustersFromDb(pool, opts)
        .then((fresh) => {
          const ts = Date.now();
          cache.entries.set(cacheKey, {
            fetchedAt: ts,
            expiresAt: ts + NARRATIVES_SOFT_TTL_MS,
            data: fresh,
          });
          void setSwrJson(`${NARRATIVES_REDIS_PREFIX}${cacheKey}`, fresh, NARRATIVES_REDIS_TTL_SEC, ts);
        })
        .catch(() => {})
        .finally(() => {
          cache.refreshing.delete(cacheKey);
        });
    }
    return existing.data;
  }

  const pending = cache.inFlight.get(cacheKey);
  if (pending) return pending;

  const work = (async () => {
    const redisHit = await getSwrJson<ListClustersResult>(`${NARRATIVES_REDIS_PREFIX}${cacheKey}`);
    if (redisHit && redisHit.data && Array.isArray(redisHit.data.clusters)) {
      const hitNow = Date.now();
      cache.entries.set(cacheKey, {
        fetchedAt: redisHit.fetchedAt,
        expiresAt: Math.max(hitNow + 15_000, redisHit.fetchedAt + NARRATIVES_SOFT_TTL_MS),
        data: redisHit.data,
      });
      if (hitNow - redisHit.fetchedAt >= NARRATIVES_SOFT_TTL_MS && !cache.refreshing.has(cacheKey)) {
        cache.refreshing.add(cacheKey);
        void listNarrativeClustersFromDb(pool, opts)
          .then((fresh) => {
            const ts = Date.now();
            cache.entries.set(cacheKey, {
              fetchedAt: ts,
              expiresAt: ts + NARRATIVES_SOFT_TTL_MS,
              data: fresh,
            });
            void setSwrJson(`${NARRATIVES_REDIS_PREFIX}${cacheKey}`, fresh, NARRATIVES_REDIS_TTL_SEC, ts);
          })
          .catch(() => {})
          .finally(() => {
            cache.refreshing.delete(cacheKey);
          });
      }
      return redisHit.data;
    }

    const fresh = await listNarrativeClustersFromDb(pool, opts);
    const ts = Date.now();
    cache.entries.set(cacheKey, {
      fetchedAt: ts,
      expiresAt: ts + NARRATIVES_SOFT_TTL_MS,
      data: fresh,
    });
    void setSwrJson(`${NARRATIVES_REDIS_PREFIX}${cacheKey}`, fresh, NARRATIVES_REDIS_TTL_SEC, ts);
    return fresh;
  })().finally(() => {
    cache.inFlight.delete(cacheKey);
  });

  cache.inFlight.set(cacheKey, work);
  return work;
}

async function listNarrativeClustersFromDb(
  pool: NonNullable<ReturnType<typeof getDbPool>>,
  opts: ListClustersOptions = {}
): Promise<ListClustersResult> {

  const q = String(opts.q || "").trim();
  const statusFilter =
    opts.status === "established" || opts.status === "provisional" ? opts.status : "all";
  const sentimentFilter = normalizeSentiment(opts.sentiment);
  const stanceFilter = normalizeStance(opts.stance);
  const minTrends = Math.max(0, Number(opts.minTrends || 0));
  const range = normalizeNarrativeRange(opts.range);
  const cutoffIso =
    range === "all" ? null : new Date(Date.now() - RANGE_HOURS[range] * 3_600_000).toISOString();
  const limit = Math.min(100, Math.max(1, Number(opts.limit || 36)));
  const offset = Math.max(0, Number(opts.offset || 0));
  const sort = opts.sort || "cross-trend";

  const summaryRes = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE status IN ('established', 'provisional'))::int AS total_clusters,
      COUNT(*) FILTER (WHERE status = 'established')::int AS established_clusters,
      COUNT(*) FILTER (WHERE status = 'provisional')::int AS provisional_clusters,
      COUNT(*) FILTER (WHERE status = 'merged')::int AS merged_clusters,
      (SELECT COUNT(*)::int FROM narratives) AS total_narratives,
      (SELECT COUNT(*)::int FROM narrative_pool_memberships WHERE is_active = TRUE) AS clustered_narratives,
      (
        SELECT COUNT(*)::int FROM (
          SELECT m.pool_id
          FROM narrative_pool_memberships m
          JOIN narrative_pools p ON p.id = m.pool_id
          JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
          WHERE m.is_active = TRUE AND p.status IN ('established', 'provisional')
          GROUP BY m.pool_id
          HAVING COUNT(DISTINCT ntl.trend_id) >= 2
        ) ct
      ) AS cross_trend_clusters,
      (
        SELECT COALESCE(SUM(ntl.relevant_event_count), 0)::int
        FROM narrative_pool_memberships m
        JOIN narrative_pools p ON p.id = m.pool_id
        JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
        WHERE m.is_active = TRUE AND p.status IN ('established', 'provisional')
      ) AS total_events_covered,
      (
        SELECT COUNT(*)::int
        FROM narrative_pool_coordination npc
        JOIN narrative_pools p ON p.id = npc.pool_id
        WHERE p.status IN ('established', 'provisional')
          AND npc.authenticity_label = 'Coordinated Push'
      ) AS coordinated_clusters,
      (
        SELECT COUNT(*)::int
        FROM narrative_pool_coordination npc
        JOIN narrative_pools p ON p.id = npc.pool_id
        WHERE p.status IN ('established', 'provisional')
          AND npc.authenticity_label = 'Mixed'
      ) AS mixed_clusters
    FROM narrative_pools
  `);

  const sRow = summaryRes.rows[0] || {};
  const summary: NarrativeExplorerSummary = {
    totalClusters: Number(sRow.total_clusters || 0),
    establishedClusters: Number(sRow.established_clusters || 0),
    provisionalClusters: Number(sRow.provisional_clusters || 0),
    mergedClusters: Number(sRow.merged_clusters || 0),
    crossTrendClusters: Number(sRow.cross_trend_clusters || 0),
    totalNarratives: Number(sRow.total_narratives || 0),
    clusteredNarratives: Number(sRow.clustered_narratives || 0),
    totalEventsCovered: Number(sRow.total_events_covered || 0),
    coordinatedClusters: Number(sRow.coordinated_clusters || 0),
    mixedClusters: Number(sRow.mixed_clusters || 0),
  };

  const whereParts = [`p.status IN ('established', 'provisional')`];
  const params: Array<string | number> = [];

  if (statusFilter !== "all") {
    params.push(statusFilter);
    whereParts.push(`p.status = $${params.length}`);
  }

  if (q) {
    params.push(`%${q}%`);
    const likeIdx = params.length;
    params.push(q);
    const ftsIdx = params.length;
    whereParts.push(`(
      p.label ILIKE $${likeIdx}
      OR p.description ILIKE $${likeIdx}
      OR p.keywords::text ILIKE $${likeIdx}
      OR to_tsvector('english', coalesce(p.label, '') || ' ' || coalesce(p.description, '')) @@ websearch_to_tsquery('english', $${ftsIdx})
      OR EXISTS (
        SELECT 1
        FROM narrative_pool_memberships mq
        JOIN narratives nq ON nq.id = mq.narrative_id
        LEFT JOIN narrative_trend_links ntlq ON ntlq.narrative_id = nq.id
        LEFT JOIN trends tq ON tq.id = ntlq.trend_id
        WHERE mq.pool_id = p.id
          AND mq.is_active = TRUE
          AND (
            nq.title ILIKE $${likeIdx}
            OR nq.description ILIKE $${likeIdx}
            OR tq.canonical_label ILIKE $${likeIdx}
          )
      )
    )`);
  }

  const orderSql =
    sort === "most-active"
      ? `total_events DESC, trend_count DESC, p.narrative_count DESC`
      : sort === "most-narratives"
      ? `p.narrative_count DESC, trend_count DESC, total_events DESC`
      : sort === "highest-cohesion"
      ? `COALESCE(p.mean_cohesion, 0) DESC, p.narrative_count DESC`
      : sort === "most-recent"
      ? `COALESCE(MAX(ntl.last_seen_at), p.updated_at) DESC`
      : sort === "most-coordinated"
      ? `COALESCE(p.coordination_score, 0) DESC, total_events DESC`
      : `trend_count DESC, p.narrative_count DESC, total_events DESC`;

  const havings: string[] = [];
  if (minTrends > 0) {
    params.push(minTrends);
    havings.push(`COUNT(DISTINCT ntl.trend_id) >= $${params.length}`);
  }
  let cutoffParamIdx: number | null = null;
  if (cutoffIso) {
    params.push(cutoffIso);
    cutoffParamIdx = params.length;
    havings.push(`MAX(ntl.last_seen_at) >= $${cutoffParamIdx}::timestamptz`);
  }
  const havingSql = havings.length > 0 ? `HAVING ${havings.join(" AND ")}` : "";

  const baseCte = `
    WITH pool_post_stats AS (
      SELECT
        mp.pool_id,
        COUNT(DISTINCT nel.event_id)::int AS post_distinct_events,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.stance, '')) IN ('support', 'supporting'))::int AS post_support,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.stance, '')) IN ('oppose', 'against', 'critical'))::int AS post_oppose,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.stance, '')) = 'neutral')::int AS post_neutral,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.stance, '')) IN ('discussing', 'questioning'))::int AS post_discussing,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.sentiment_label, '')) IN ('positive', 'pos'))::int AS post_pos,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.sentiment_label, '')) IN ('negative', 'neg'))::int AS post_neg,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.sentiment_label, '')) = 'neutral')::int AS post_neu,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(nel.sentiment_label, '')) IN ('mixed', 'uncertain'))::int AS post_mix
      FROM narrative_pool_memberships mp
      JOIN narrative_event_links nel ON nel.narrative_id = mp.narrative_id
      WHERE mp.is_active = TRUE
      ${cutoffParamIdx ? `AND nel.created_at >= $${cutoffParamIdx}::timestamptz` : ""}
      GROUP BY mp.pool_id
    ),
    agg AS (
      SELECT
        p.id,
        p.status,
        p.label,
        p.description,
        p.keywords,
        p.narrative_count,
        COALESCE(p.mean_cohesion, 1)::float8 AS mean_cohesion,
        p.updated_at,
        COUNT(DISTINCT ntl.trend_id)::int AS trend_count,
        GREATEST(COALESCE(SUM(ntl.relevant_event_count), 0), MAX(COALESCE(pps.post_distinct_events, 0)))::int AS total_events,
        COALESCE(SUM(ntl.batch_count), 0)::int AS total_batches,
        MIN(ntl.first_seen_at) AS first_seen_at,
        MAX(ntl.last_seen_at) AS last_seen_at,
        MAX(COALESCE(pps.post_support, 0))::int AS post_support,
        MAX(COALESCE(pps.post_oppose, 0))::int AS post_oppose,
        MAX(COALESCE(pps.post_neutral, 0))::int AS post_neutral,
        MAX(COALESCE(pps.post_discussing, 0))::int AS post_discussing,
        MAX(COALESCE(pps.post_pos, 0))::int AS post_pos,
        MAX(COALESCE(pps.post_neg, 0))::int AS post_neg,
        MAX(COALESCE(pps.post_neu, 0))::int AS post_neu,
        MAX(COALESCE(pps.post_mix, 0))::int AS post_mix,
        MAX(npc.coordination_score)::float8 AS coordination_score,
        MAX(npc.authenticity_label) AS authenticity_label,
        MAX(npc.campaign_type) AS campaign_type,
        MAX(npc.confidence)::float8 AS coord_confidence,
        MAX(npc.flagged_trend_count)::int AS flagged_trend_count,
        (ARRAY_AGG(npc.signals) FILTER (WHERE npc.signals IS NOT NULL))[1] AS coord_signals,
        jsonb_agg(DISTINCT jsonb_build_object(
          'trendId', t.id,
          'trendKey', t.trend_key,
          'trendLabel', t.canonical_label,
          'category', t.category,
          'firstSeenAt', ntl.first_seen_at,
          'lastSeenAt', ntl.last_seen_at,
          'batchCount', ntl.batch_count,
          'relevantEventCount', ntl.relevant_event_count,
          'latestSentiment', ntl.latest_sentiment,
          'latestStance', ntl.latest_stance
        )) FILTER (WHERE t.id IS NOT NULL) AS raw_trends
      FROM narrative_pools p
      LEFT JOIN pool_post_stats pps
        ON pps.pool_id = p.id
      LEFT JOIN narrative_pool_memberships m
        ON m.pool_id = p.id AND m.is_active = TRUE
      LEFT JOIN narrative_trend_links ntl
        ON ntl.narrative_id = m.narrative_id
      LEFT JOIN trends t
        ON t.id = ntl.trend_id
      LEFT JOIN narrative_pool_coordination npc
        ON npc.pool_id = p.id
      WHERE ${whereParts.join(" AND ")}
      GROUP BY p.id
      ${havingSql}
    )
  `;

  const rowsRes = await pool.query(
    `
      ${baseCte}
      SELECT *, COUNT(*) OVER()::int AS total_matched
      FROM agg p
      ORDER BY ${orderSql}
      LIMIT 250
    `,
    params
  );

  // Build summaries & compute post-aggregation sentiment/stance filters accurately
  const allMatched: NarrativeClusterSummary[] = rowsRes.rows.map((row) => {
    const trendAggMap = new Map<string, NarrativeClusterTrendLink>();
    if (Array.isArray(row.raw_trends)) {
      for (const rt of row.raw_trends as any[]) {
        const tid = String(rt.trendId);
        const firstIso = rt.firstSeenAt ? new Date(rt.firstSeenAt).toISOString() : null;
        const lastIso = rt.lastSeenAt ? new Date(rt.lastSeenAt).toISOString() : null;
        const prev = trendAggMap.get(tid);
        if (!prev) {
          trendAggMap.set(tid, {
            trendId: tid,
            trendKey: String(rt.trendKey || ""),
            trendLabel: String(rt.trendLabel || "Unknown Trend"),
            category: rt.category || null,
            firstSeenAt: firstIso,
            lastSeenAt: lastIso,
            batchCount: Number(rt.batchCount || 0),
            relevantEventCount: Number(rt.relevantEventCount || 0),
            latestSentiment: rt.latestSentiment || null,
            latestStance: rt.latestStance || null,
          });
        } else {
          prev.batchCount += Number(rt.batchCount || 0);
          prev.relevantEventCount += Number(rt.relevantEventCount || 0);
          if (firstIso && (!prev.firstSeenAt || firstIso < prev.firstSeenAt)) prev.firstSeenAt = firstIso;
          if (lastIso && (!prev.lastSeenAt || lastIso > prev.lastSeenAt)) {
            prev.lastSeenAt = lastIso;
            prev.latestSentiment = rt.latestSentiment || prev.latestSentiment;
            prev.latestStance = rt.latestStance || prev.latestStance;
          }
        }
      }
    }
    const rawTrends: NarrativeClusterTrendLink[] = Array.from(trendAggMap.values()).sort(
      (a, b) => b.relevantEventCount - a.relevantEventCount
    );

    const postStanceTotal =
      Number(row.post_support || 0) +
      Number(row.post_oppose || 0) +
      Number(row.post_neutral || 0) +
      Number(row.post_discussing || 0);
    const postSentimentTotal =
      Number(row.post_pos || 0) +
      Number(row.post_neg || 0) +
      Number(row.post_neu || 0) +
      Number(row.post_mix || 0);

    const sentimentBreakdown: BreakdownCounts =
      postSentimentTotal > 0
        ? {
            positive: Number(row.post_pos || 0),
            negative: Number(row.post_neg || 0),
            neutral: Number(row.post_neu || 0),
            mixed: Number(row.post_mix || 0),
          }
        : { positive: 0, negative: 0, neutral: 0, mixed: 0 };

    const stanceBreakdown: StanceBreakdownCounts =
      postStanceTotal > 0
        ? {
            support: Number(row.post_support || 0),
            oppose: Number(row.post_oppose || 0),
            neutral: Number(row.post_neutral || 0),
            discussing: Number(row.post_discussing || 0),
          }
        : { support: 0, oppose: 0, neutral: 0, discussing: 0 };

    if (postSentimentTotal === 0 || postStanceTotal === 0) {
      for (const tr of rawTrends) {
        const weight = Math.max(1, tr.relevantEventCount || 1);
        if (postSentimentTotal === 0) {
          const sk = normalizeSentiment(tr.latestSentiment);
          if (sk) sentimentBreakdown[sk] += weight;
        }
        if (postStanceTotal === 0) {
          const stk = normalizeStance(tr.latestStance);
          if (stk) stanceBreakdown[stk] += weight;
        }
      }
    }

    return {
      id: row.id,
      status: row.status,
      label: cleanProseText(row.label),
      description: cleanProseText(row.description),
      keywords: parseKeywords(row.keywords),
      narrativeCount: Number(row.narrative_count || 0),
      meanCohesion: Number(row.mean_cohesion || 1),
      trendCount: Number(row.trend_count || 0),
      totalEvents: Number(row.total_events || 0),
      totalBatches: Number(row.total_batches || 0),
      dominantSentiment: computeDominantKey(sentimentBreakdown),
      dominantStance: computeDominantKey(stanceBreakdown),
      sentimentBreakdown,
      stanceBreakdown,
      firstSeenAt: row.first_seen_at ? new Date(row.first_seen_at).toISOString() : null,
      lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
      updatedAt: new Date(row.updated_at).toISOString(),
      topTrends: rawTrends.slice(0, 6),
      activitySeries: [],
      growthPct: null,
      coordination: mapCoordinationSummaryRow(row),
    };
  });

  const authenticityFilter = opts.authenticity || "all";
  const filtered = allMatched.filter((c) => {
    if (sentimentFilter && c.dominantSentiment !== sentimentFilter) return false;
    if (stanceFilter && c.dominantStance !== stanceFilter) return false;
    if (authenticityFilter === "coordinated" && c.coordination?.label !== "Coordinated Push") return false;
    if (authenticityFilter === "mixed" && c.coordination?.label !== "Mixed" && c.coordination?.label !== "Coordinated Push") return false;
    if (authenticityFilter === "organic" && c.coordination && c.coordination.label !== "Organic") return false;
    return true;
  });

  const pageSlice = filtered.slice(offset, offset + limit);

  // Hydrate compact snapshot sparkline series for visible page clusters (with event timeline fallback)
  if (pageSlice.length > 0) {
    const pageIds = pageSlice.map((c) => c.id);
    const snapParams: unknown[] = cutoffIso ? [pageIds, cutoffIso] : [pageIds];
    const snapRes = await pool.query(
      `
        SELECT
          m.pool_id,
          date_trunc('hour', ns.captured_at) AS bucket,
          SUM(ns.relevant_event_count)::int AS vol
        FROM narrative_pool_memberships m
        JOIN narrative_snapshots ns ON ns.narrative_id = m.narrative_id
        WHERE m.pool_id = ANY($1::uuid[])
          AND m.is_active = TRUE
          ${cutoffIso ? "AND ns.captured_at >= $2::timestamptz" : ""}
        GROUP BY m.pool_id, bucket
        ORDER BY m.pool_id, bucket ASC
      `,
      snapParams
    );

    const seriesByPool = new Map<string, number[]>();
    for (const r of snapRes.rows) {
      const list = seriesByPool.get(r.pool_id) || [];
      list.push(Number(r.vol || 0));
      seriesByPool.set(r.pool_id, list);
    }

    const needFallbackIds = pageSlice
      .filter((c) => (seriesByPool.get(c.id)?.length || 0) < 2)
      .map((c) => c.id);

    if (needFallbackIds.length > 0) {
      const evParams: unknown[] = cutoffIso ? [needFallbackIds, cutoffIso] : [needFallbackIds];
      const evSeriesRes = await pool.query(
        `
          SELECT
            m.pool_id,
            date_trunc('hour', COALESCE(e.published_at, e.observed_at)) AS bucket,
            COUNT(DISTINCT e.id)::int AS vol
          FROM narrative_pool_memberships m
          JOIN narrative_event_links nel ON nel.narrative_id = m.narrative_id
          JOIN events e ON e.id = nel.event_id
          WHERE m.pool_id = ANY($1::uuid[])
            AND m.is_active = TRUE
            AND COALESCE(e.published_at, e.observed_at) IS NOT NULL
            ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
          GROUP BY m.pool_id, bucket
          ORDER BY m.pool_id, bucket ASC
        `,
        evParams
      );
      const evMap = new Map<string, number[]>();
      for (const r of evSeriesRes.rows) {
        const list = evMap.get(r.pool_id) || [];
        list.push(Number(r.vol || 0));
        evMap.set(r.pool_id, list);
      }
      for (const id of needFallbackIds) {
        const evPts = evMap.get(id) || [];
        if (evPts.length >= 2) seriesByPool.set(id, evPts);
      }
    }

    for (const item of pageSlice) {
      const pts = seriesByPool.get(item.id) || [];
      item.activitySeries = pts.slice(-16);
      if (pts.length >= 2 && pts[pts.length - 2] > 0) {
        item.growthPct = Math.round(((pts[pts.length - 1] - pts[pts.length - 2]) / pts[pts.length - 2]) * 100);
      }
    }
  }

  return {
    summary,
    clusters: pageSlice,
    totalMatched: filtered.length,
  };
}

export async function getNarrativeClusterDetail(
  rawId: string,
  rawRange?: string | null
): Promise<NarrativeClusterDetail | null> {
  if (!UUID_RE.test(String(rawId || "").trim())) return null;
  const pool = getDbPool();
  if (!pool) throw new Error("PostgreSQL DATABASE_URL is not configured");
  const range = normalizeNarrativeRange(rawRange);
  const cutoffIso =
    range === "all" ? null : new Date(Date.now() - RANGE_HOURS[range] * 3_600_000).toISOString();

  // Resolve pool (following merged_into_pool_id redirect if merged)
  const poolRes = await pool.query(`SELECT * FROM narrative_pools WHERE id = $1 LIMIT 1`, [rawId]);
  if (poolRes.rows.length === 0) return null;
  let p = poolRes.rows[0];
  if (p.status === "merged" && (p.merged_into_pool_id || p.canonical_pool_id)) {
    const targetId = p.merged_into_pool_id || p.canonical_pool_id;
    const redirRes = await pool.query(`SELECT * FROM narrative_pools WHERE id = $1 LIMIT 1`, [targetId]);
    if (redirRes.rows.length > 0) p = redirRes.rows[0];
  }

  const scopedParams: unknown[] = cutoffIso ? [p.id, cutoffIso] : [p.id];
  const [membersRes, snapsRes, batchesRes, postSignalsRes, postsRes, mergesRes, relatedRes, platRes, geoRes, coordRes] = await Promise.all([
    pool.query(
      `
        SELECT
          n.id,
          n.title,
          n.description,
          n.keywords,
          m.assigned_similarity::float8 AS assigned_similarity,
          m.assignment_method,
          m.assignment_metadata,
          m.assigned_at,
          COALESCE(SUM(ntl.relevant_event_count), 0)::int AS event_count,
          jsonb_agg(
            jsonb_build_object(
              'trendId', t.id,
              'trendKey', t.trend_key,
              'trendLabel', t.canonical_label,
              'category', t.category,
              'firstSeenAt', ntl.first_seen_at,
              'lastSeenAt', ntl.last_seen_at,
              'batchCount', ntl.batch_count,
              'relevantEventCount', ntl.relevant_event_count,
              'latestSentiment', ntl.latest_sentiment,
              'latestStance', ntl.latest_stance
            )
            ORDER BY ntl.relevant_event_count DESC
          ) FILTER (WHERE t.id IS NOT NULL) AS trends
        FROM narrative_pool_memberships m
        JOIN narratives n ON n.id = m.narrative_id
        LEFT JOIN narrative_trend_links ntl ON ntl.narrative_id = n.id
        LEFT JOIN trends t ON t.id = ntl.trend_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        GROUP BY n.id, n.title, n.description, n.keywords, m.assigned_similarity, m.assignment_method, m.assignment_metadata, m.assigned_at
        ORDER BY m.assigned_similarity DESC, event_count DESC
      `,
      [p.id]
    ),
    pool.query(
      `
        SELECT
          date_trunc('hour', ns.captured_at) AS bucket,
          SUM(ns.batch_volume)::int AS batch_volume,
          SUM(ns.relevant_event_count)::int AS relevant_event_count,
          COUNT(*)::int AS snapshot_count,
          MODE() WITHIN GROUP (ORDER BY ns.sentiment_result) AS dominant_sentiment
        FROM narrative_pool_memberships m
        JOIN narrative_snapshots ns ON ns.narrative_id = m.narrative_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        ${cutoffIso ? "AND ns.captured_at >= $2::timestamptz" : ""}
        GROUP BY bucket
        ORDER BY bucket ASC
        LIMIT 120
      `,
      scopedParams
    ),
    pool.query(
      `
        SELECT
          nb.sentiment_result,
          nb.stance,
          nb.event_count,
          nb.affect
        FROM narrative_pool_memberships m
        JOIN narrative_batches nb ON nb.primary_narrative_id = m.narrative_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        ${cutoffIso ? "AND nb.created_at >= $2::timestamptz" : ""}
      `,
      scopedParams
    ),
    pool.query(
      `
        SELECT
          nel.narrative_id,
          nel.stance,
          nel.sentiment_label,
          COUNT(*)::int AS cnt
        FROM narrative_pool_memberships m
        JOIN narrative_event_links nel ON nel.narrative_id = m.narrative_id
        ${cutoffIso ? "JOIN events e ON e.id = nel.event_id" : ""}
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
        GROUP BY 1, 2, 3
      `,
      scopedParams
    ),
    pool.query(
      `
        SELECT
          e.id,
          e.platform,
          e.content_text,
          e.title AS event_title,
          e.published_at,
          e.likes,
          e.reposts,
          e.replies,
          e.canonical,
          e.source,
          e.urls,
          COALESCE(a.handle, 'unknown') AS author_handle,
          COALESCE(a.display_name, a.handle, 'Unknown Author') AS author_name,
          COALESCE(e.author_verified, a.verified, FALSE) AS author_verified,
          nel.relevance::float8 AS relevance,
          nel.sentiment_label,
          nel.stance,
          t.canonical_label AS trend_label,
          n.title AS narrative_title
        FROM narrative_pool_memberships m
        JOIN narratives n ON n.id = m.narrative_id
        JOIN narrative_event_links nel ON nel.narrative_id = n.id
        JOIN events e ON e.id = nel.event_id
        JOIN trends t ON t.id = nel.trend_id
        LEFT JOIN authors a ON a.id = e.author_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
        ORDER BY nel.relevance DESC, COALESCE(e.likes, 0) + COALESCE(e.reposts, 0) DESC, e.published_at DESC NULLS LAST
        LIMIT 30
      `,
      scopedParams
    ),
    pool.query(
      `
        SELECT
          h.id,
          h.source_pool_id,
          sp.label AS source_label,
          h.centroid_similarity::float8 AS centroid_similarity,
          h.moved_narratives,
          h.merge_reason,
          h.merged_at
        FROM narrative_pool_merge_history h
        LEFT JOIN narrative_pools sp ON sp.id = h.source_pool_id
        WHERE h.target_pool_id = $1
        ORDER BY h.merged_at DESC
        LIMIT 20
      `,
      [p.id]
    ),
    pool.query(
      `
        SELECT
          other.id,
          other.status,
          other.label,
          other.description,
          other.narrative_count,
          COUNT(DISTINCT ntl.trend_id)::int AS trend_count,
          (1 - (other.centroid_embedding <=> $2::vector))::float8 AS similarity
        FROM narrative_pools other
        LEFT JOIN narrative_pool_memberships m ON m.pool_id = other.id AND m.is_active = TRUE
        LEFT JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
        WHERE other.id <> $1
          AND other.status IN ('established', 'provisional')
          AND other.embedding_model = $3
          AND other.embedding_version = $4
        GROUP BY other.id
        ORDER BY other.centroid_embedding <=> $2::vector ASC
        LIMIT 5
      `,
      [p.id, p.centroid_embedding, p.embedding_model, p.embedding_version]
    ),
    pool.query(
      `
        SELECT
          LOWER(COALESCE(e.platform, 'x')) AS plat,
          COUNT(DISTINCT e.id)::int AS cnt,
          COUNT(DISTINCT e.author_id)::int AS auth_cnt,
          COALESCE(SUM(COALESCE(e.likes, 0) + COALESCE(e.reposts, 0) + COALESCE(e.replies, 0)), 0)::bigint AS engagement
        FROM narrative_pool_memberships m
        JOIN narrative_event_links nel ON nel.narrative_id = m.narrative_id
        JOIN events e ON e.id = nel.event_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
        GROUP BY plat
      `,
      scopedParams
    ),
    pool.query(
      `
        SELECT
          COALESCE(NULLIF(TRIM(a.region), ''), NULLIF(TRIM(a.location), '')) AS raw_geo,
          COUNT(DISTINCT e.id)::int AS post_count,
          COUNT(DISTINCT e.author_id)::int AS author_count
        FROM narrative_pool_memberships m
        JOIN narrative_event_links nel ON nel.narrative_id = m.narrative_id
        JOIN events e ON e.id = nel.event_id
        LEFT JOIN authors a ON a.id = e.author_id
        WHERE m.pool_id = $1
          AND m.is_active = TRUE
          AND COALESCE(NULLIF(TRIM(a.region), ''), NULLIF(TRIM(a.location), '')) IS NOT NULL
          ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
        GROUP BY raw_geo
        ORDER BY post_count DESC
        LIMIT 400
      `,
      scopedParams
    ),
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
            trend_count AS analyzed_author_count,
            flagged_trend_count,
            analyzed_at
          FROM narrative_pool_coordination
          WHERE pool_id = $1
          LIMIT 1
        `,
        [p.id]
      )
      .catch(() => ({ rows: [] as any[] })),
  ]);

  const memberSignalMap = new Map<string, { sent: BreakdownCounts; stance: StanceBreakdownCounts }>();
  const postSentimentBreakdown: BreakdownCounts = { positive: 0, negative: 0, neutral: 0, mixed: 0 };
  const postStanceBreakdown: StanceBreakdownCounts = { support: 0, oppose: 0, neutral: 0, discussing: 0 };
  let postSentCount = 0;
  let postStanceCount = 0;

  for (const ps of postSignalsRes.rows) {
    const nid = String(ps.narrative_id || "");
    const w = Math.max(1, Number(ps.cnt || 0));
    if (nid && !memberSignalMap.has(nid)) {
      memberSignalMap.set(nid, {
        sent: { positive: 0, negative: 0, neutral: 0, mixed: 0 },
        stance: { support: 0, oppose: 0, neutral: 0, discussing: 0 },
      });
    }
    const sk = normalizeSentiment(ps.sentiment_label);
    if (sk) {
      postSentimentBreakdown[sk] += w;
      postSentCount += w;
      if (nid) memberSignalMap.get(nid)!.sent[sk] += w;
    }
    const stk = normalizeStance(ps.stance);
    if (stk) {
      postStanceBreakdown[stk] += w;
      postStanceCount += w;
      if (nid) memberSignalMap.get(nid)!.stance[stk] += w;
    }
  }

  const trendMap = new Map<string, NarrativeClusterTrendLink>();
  const memberNarratives: NarrativeMemberDetail[] = membersRes.rows.map((m) => {
    const mTrends = Array.isArray(m.trends) ? m.trends : [];
    for (const tr of mTrends) {
      const tid = String(tr.trendId);
      const prev = trendMap.get(tid);
      const firstIso = tr.firstSeenAt ? new Date(tr.firstSeenAt).toISOString() : null;
      const lastIso = tr.lastSeenAt ? new Date(tr.lastSeenAt).toISOString() : null;
      if (!prev) {
        trendMap.set(tid, {
          trendId: tid,
          trendKey: String(tr.trendKey || ""),
          trendLabel: String(tr.trendLabel || "Unknown Trend"),
          category: tr.category || null,
          firstSeenAt: firstIso,
          lastSeenAt: lastIso,
          batchCount: Number(tr.batchCount || 0),
          relevantEventCount: Number(tr.relevantEventCount || 0),
          latestSentiment: tr.latestSentiment || null,
          latestStance: tr.latestStance || null,
        });
      } else {
        prev.batchCount += Number(tr.batchCount || 0);
        prev.relevantEventCount += Number(tr.relevantEventCount || 0);
        if (firstIso && (!prev.firstSeenAt || firstIso < prev.firstSeenAt)) prev.firstSeenAt = firstIso;
        if (lastIso && (!prev.lastSeenAt || lastIso > prev.lastSeenAt)) {
          prev.lastSeenAt = lastIso;
          prev.latestSentiment = tr.latestSentiment || prev.latestSentiment;
          prev.latestStance = tr.latestStance || prev.latestStance;
        }
      }
    }

    const mPostSig = memberSignalMap.get(String(m.id));
    const hasMemberPostSent =
      mPostSig && Object.values(mPostSig.sent).reduce((a, b) => a + b, 0) > 0;
    const hasMemberPostStance =
      mPostSig && Object.values(mPostSig.stance).reduce((a, b) => a + b, 0) > 0;

    const mSentiment: BreakdownCounts = hasMemberPostSent
      ? mPostSig!.sent
      : { positive: 0, negative: 0, neutral: 0, mixed: 0 };
    const mStance: StanceBreakdownCounts = hasMemberPostStance
      ? mPostSig!.stance
      : { support: 0, oppose: 0, neutral: 0, discussing: 0 };
    if (!hasMemberPostSent || !hasMemberPostStance) {
      for (const tr of mTrends) {
        const w = Math.max(1, Number(tr.relevantEventCount || 1));
        if (!hasMemberPostSent) {
          const sk = normalizeSentiment(tr.latestSentiment);
          if (sk) mSentiment[sk] += w;
        }
        if (!hasMemberPostStance) {
          const stk = normalizeStance(tr.latestStance);
          if (stk) mStance[stk] += w;
        }
      }
    }

    return {
      id: m.id,
      title: cleanProseText(m.title),
      description: cleanProseText(m.description),
      keywords: parseKeywords(m.keywords),
      assignedSimilarity: Number(m.assigned_similarity || 0),
      assignmentMethod: m.assignment_method,
      assignmentMetadata:
        m.assignment_metadata && typeof m.assignment_metadata === "object" ? m.assignment_metadata : {},
      assignedAt: new Date(m.assigned_at).toISOString(),
      eventCount: Number(m.event_count || 0),
      dominantSentiment: computeDominantKey(mSentiment),
      dominantStance: computeDominantKey(mStance),
      trends: mTrends.map((tr: any) => ({
        trendId: String(tr.trendId),
        trendKey: String(tr.trendKey || ""),
        trendLabel: String(tr.trendLabel || "Unknown Trend"),
        relevantEventCount: Number(tr.relevantEventCount || 0),
        latestSentiment: tr.latestSentiment || null,
        latestStance: tr.latestStance || null,
      })),
    };
  });

  const trends = Array.from(trendMap.values()).sort(
    (a, b) => b.relevantEventCount - a.relevantEventCount
  );

  const sentimentBreakdown: BreakdownCounts =
    postSentCount > 0
      ? { ...postSentimentBreakdown }
      : { positive: 0, negative: 0, neutral: 0, mixed: 0 };
  const stanceBreakdown: StanceBreakdownCounts =
    postStanceCount > 0
      ? { ...postStanceBreakdown }
      : { support: 0, oppose: 0, neutral: 0, discussing: 0 };
  const affectSums: Record<string, number> = {
    excitement: 0,
    supportive: 0,
    anxiety: 0,
    sarcasm: 0,
    against: 0,
    neutral: 0,
  };
  let affectWeightTotal = 0;

  if (batchesRes.rows.length > 0) {
    for (const b of batchesRes.rows) {
      const w = Math.max(1, Number(b.event_count || 1));
      if (postSentCount === 0) {
        const sk = normalizeSentiment(b.sentiment_result);
        if (sk) sentimentBreakdown[sk] += w;
      }
      if (postStanceCount === 0) {
        const stk = normalizeStance(b.stance);
        if (stk) stanceBreakdown[stk] += w;
      }
      if (b.affect && typeof b.affect === "object") {
        const aff = b.affect as Record<string, unknown>;
        const joyVal = Number(aff.joy ?? 0) || 0;
        const hopeVal = Number(aff.hope ?? 0) || 0;
        const excVal = Number(aff.excitement ?? 0) || 0;
        const supBase = Number(aff.supportive ?? aff.trust ?? aff.approval ?? 0) || 0;
        const anxVal = Number(aff.anxiety ?? aff.fear ?? aff.concern ?? 0) || 0;
        const agVal =
          (Number(aff.against ?? 0) || 0) +
          (Number(aff.anger ?? 0) || 0) +
          (Number(aff.outrage ?? 0) || 0) +
          (Number(aff.sadness ?? 0) || 0) * 0.4;
        const rawMap: Record<string, number> = {
          excitement: excVal > 0 ? excVal + joyVal * 0.25 : joyVal * 0.5,
          supportive: supBase > 0 ? supBase + hopeVal + joyVal * 0.5 : hopeVal + joyVal * 0.75,
          anxiety: anxVal,
          sarcasm: Number(aff.sarcasm ?? aff.irony ?? aff.surprise ?? 0) || 0,
          against: agVal,
          neutral: Number(aff.neutral ?? 0) || 0,
        };
        const rowSum = Object.values(rawMap).reduce((a, n) => a + n, 0);
        if (rowSum > 0) {
          for (const k of Object.keys(affectSums)) {
            affectSums[k] += (rawMap[k] / rowSum) * w;
          }
          affectWeightTotal += w;
        }
      }
    }
  } else if (postSentCount === 0 || postStanceCount === 0) {
    for (const tr of trends) {
      const w = Math.max(1, tr.relevantEventCount || 1);
      if (postSentCount === 0) {
        const sk = normalizeSentiment(tr.latestSentiment);
        if (sk) sentimentBreakdown[sk] += w;
      }
      if (postStanceCount === 0) {
        const stk = normalizeStance(tr.latestStance);
        if (stk) stanceBreakdown[stk] += w;
      }
    }
  }

  let growthTimeline: NarrativeGrowthPoint[] = snapsRes.rows.map((s) => ({
    capturedAt: new Date(s.bucket).toISOString(),
    batchVolume: Number(s.batch_volume || 0),
    relevantEventCount: Number(s.relevant_event_count || 0),
    snapshotCount: Number(s.snapshot_count || 0),
    dominantSentiment: s.dominant_sentiment || null,
  }));

  if (growthTimeline.length < 2) {
    const evHistRes = await pool.query(
      `
        SELECT
          date_trunc('hour', COALESCE(e.published_at, e.observed_at)) AS bucket,
          COUNT(DISTINCT e.id)::int AS relevant_event_count
        FROM narrative_pool_memberships m
        JOIN narrative_event_links nel ON nel.narrative_id = m.narrative_id
        JOIN events e ON e.id = nel.event_id
        WHERE m.pool_id = $1
          AND m.is_active = TRUE
          AND COALESCE(e.published_at, e.observed_at) IS NOT NULL
          ${cutoffIso ? "AND COALESCE(e.published_at, e.observed_at) >= $2::timestamptz" : ""}
        GROUP BY bucket
        ORDER BY bucket ASC
        LIMIT 120
      `,
      scopedParams
    );
    if (evHistRes.rows.length >= 2) {
      growthTimeline = evHistRes.rows.map((r) => ({
        capturedAt: new Date(r.bucket).toISOString(),
        batchVolume: Number(r.relevant_event_count || 0),
        relevantEventCount: Number(r.relevant_event_count || 0),
        snapshotCount: 1,
        dominantSentiment: null,
      }));
    }
  }

  const dedupedPostsMap = new Map<string, NarrativeEvidencePost>();
  const seenTextSigs = new Set<string>();
  for (const e of postsRes.rows) {
    if (dedupedPostsMap.has(e.id)) continue;
    const cleanText = String(e.content_text || e.event_title || "").trim();
    const coreText = cleanText
      .replace(/\s+via\s+[^\n]+(?:https?:\/\/\S+)?\s*$/i, "")
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    const textSig = coreText.slice(0, 68);
    if (textSig && seenTextSigs.has(textSig)) continue;
    if (textSig) seenTextSigs.add(textSig);
    dedupedPostsMap.set(e.id, {
      id: e.id,
      platform: String(e.platform || "x"),
      authorHandle: String(e.author_handle || "unknown"),
      authorName: String(e.author_name || "Unknown"),
      authorVerified: Boolean(e.author_verified),
      text: cleanText,
      publishedAt: e.published_at ? new Date(e.published_at).toISOString() : null,
      url: extractPostUrl(e),
      likes: Number(e.likes || 0),
      reposts: Number(e.reposts || 0),
      replies: Number(e.replies || 0),
      relevance: Number(e.relevance || 0.5),
      sentimentLabel: e.sentiment_label || null,
      stance: e.stance || null,
      trendLabel: String(e.trend_label || ""),
      narrativeTitle: cleanProseText(e.narrative_title || ""),
    });
  }
  const evidencePosts: NarrativeEvidencePost[] = Array.from(dedupedPostsMap.values());

  const trendRelSum = trends.reduce((acc, t) => acc + t.relevantEventCount, 0);
  const linkedDistinctEvents = platRes.rows.reduce((acc, pr) => acc + Number(pr.cnt || 0), 0);
  const peakTimelineEvents = growthTimeline.reduce(
    (mx, pt) => Math.max(mx, Number(pt.relevantEventCount || 0)),
    0
  );
  const totalEvents = Math.max(trendRelSum, linkedDistinctEvents, evidencePosts.length, peakTimelineEvents);
  const totalBatches = trends.reduce((acc, t) => acc + t.batchCount, 0);
  const scaledSentiment = scaleBreakdownToTotal(sentimentBreakdown, Math.max(totalEvents, 100));
  const scaledStance = scaleBreakdownToTotal(stanceBreakdown, Math.max(totalEvents, 100));

  const platCounts = { X: 0, Reddit: 0, Telegram: 0, YouTube: 0 };
  let uniqueAuthors = 0;
  let totalEngagement = 0;
  for (const pr of platRes.rows) {
    const k = String(pr.plat || "").toLowerCase();
    const n = Number(pr.cnt || 0);
    uniqueAuthors += Number(pr.auth_cnt || 0);
    totalEngagement += Number(pr.engagement || 0);
    if (k.includes("reddit")) platCounts.Reddit += n;
    else if (k.includes("telegram")) platCounts.Telegram += n;
    else if (k.includes("youtube")) platCounts.YouTube += n;
    else platCounts.X += n;
  }

  let emotionMix: Record<string, number> | null = null;
  if (affectWeightTotal > 0) {
    const adjusted = { ...affectSums };
    const sentTotal =
      sentimentBreakdown.positive +
      sentimentBreakdown.negative +
      sentimentBreakdown.neutral +
      sentimentBreakdown.mixed;
    if (postSentCount > 0 && sentTotal > 0) {
      const posFrac = (sentimentBreakdown.positive + sentimentBreakdown.mixed * 0.5) / sentTotal;
      const negFrac = (sentimentBreakdown.negative + sentimentBreakdown.mixed * 0.5) / sentTotal;
      const neuFrac = sentimentBreakdown.neutral / sentTotal;

      const curPos = adjusted.excitement + adjusted.supportive;
      const curNeg = adjusted.anxiety + adjusted.against;
      const curNeu = adjusted.neutral + adjusted.sarcasm;
      const totalAff = Math.max(0.0001, curPos + curNeg + curNeu);

      // Reconcile coarse batch-level affect polarity to match post-level Mood Mix shares
      const targetPos = posFrac * totalAff;
      const targetNeg = negFrac * totalAff;
      const targetNeu = neuFrac * totalAff;

      if (curPos > 0) {
        const s = targetPos / curPos;
        adjusted.excitement *= s;
        adjusted.supportive *= s;
      } else {
        adjusted.excitement = targetPos * 0.45;
        adjusted.supportive = targetPos * 0.55;
      }
      if (curNeg > 0) {
        const s = targetNeg / curNeg;
        adjusted.anxiety *= s;
        adjusted.against *= s;
      } else {
        adjusted.anxiety = targetNeg * 0.45;
        adjusted.against = targetNeg * 0.55;
      }
      if (curNeu > 0) {
        const s = targetNeu / curNeu;
        adjusted.neutral *= s;
        adjusted.sarcasm *= s;
      } else {
        adjusted.neutral = targetNeu;
      }
    }

    const rawEntries = Object.entries(adjusted);
    const tot = rawEntries.reduce((acc, [, v]) => acc + v, 0);
    if (tot > 0) {
      emotionMix = {};
      let assigned = 0;
      rawEntries.forEach(([k, v], idx) => {
        if (idx === rawEntries.length - 1) {
          emotionMix![k] = Math.max(0, 100 - assigned);
        } else {
          const pct = Math.round((v / tot) * 100);
          emotionMix![k] = pct;
          assigned += pct;
        }
      });
    }
  }
  const platTotal = platCounts.X + platCounts.Reddit + platCounts.Telegram + platCounts.YouTube;
  const platformMix: PlatformMixShares =
    platTotal > 0
      ? (() => {
          const xPct = Math.round((platCounts.X / platTotal) * 100);
          const rPct = Math.round((platCounts.Reddit / platTotal) * 100);
          const tPct = Math.round((platCounts.Telegram / platTotal) * 100);
          const yPct = Math.max(0, 100 - xPct - rPct - tPct);
          return { X: xPct, Reddit: rPct, Telegram: tPct, YouTube: yPct };
        })()
      : { X: 40, Reddit: 20, Telegram: 20, YouTube: 20 };
  const firstSeenAt = trends.reduce<string | null>(
    (min, t) => (t.firstSeenAt && (!min || t.firstSeenAt < min) ? t.firstSeenAt : min),
    null
  );
  const lastSeenAt = trends.reduce<string | null>(
    (max, t) => (t.lastSeenAt && (!max || t.lastSeenAt > max) ? t.lastSeenAt : max),
    null
  );

  const series = growthTimeline.map((pt) => pt.relevantEventCount);
  const growthPct =
    series.length >= 2 && series[series.length - 2] > 0
      ? Math.round(((series[series.length - 1] - series[series.length - 2]) / series[series.length - 2]) * 100)
      : null;

  const geoStateCounts = new Map<string, { posts: number; authors: number }>();
  for (const gr of geoRes.rows) {
    const st = resolveIndianState(gr.raw_geo);
    if (!st) continue;
    const prev = geoStateCounts.get(st) || { posts: 0, authors: 0 };
    prev.posts += Number(gr.post_count || 0);
    prev.authors += Number(gr.author_count || 0);
    geoStateCounts.set(st, prev);
  }
  const maxStatePosts = Math.max(
    1,
    ...Array.from(geoStateCounts.values()).map((v) => v.posts)
  );
  const stateBreakdown: StateGeoItem[] = Array.from(geoStateCounts.entries())
    .map(([state, counts]) => ({
      state,
      region: REGION_OF[state] || "Other",
      postCount: counts.posts,
      authorCount: counts.authors,
      score: Math.max(8, Math.round((counts.posts / maxStatePosts) * 100)),
    }))
    .sort((a, b) => b.postCount - a.postCount);

  const stateScores: Record<string, number> = {};
  for (const s of stateBreakdown) {
    stateScores[s.state] = s.score;
  }
  const hubs = stateBreakdown.slice(0, 5).map((s) => s.state);
  const totalGeoPosts = stateBreakdown.reduce((acc, s) => acc + s.postCount, 0);
  const macroList: Array<"North" | "West" | "South" | "East & North-East"> = [
    "North",
    "West",
    "South",
    "East & North-East",
  ];
  const regionTotals: RegionMacroItem[] = macroList.map((reg) => {
    const matching = stateBreakdown.filter((s) => s.region === reg);
    const postCount = matching.reduce((acc, s) => acc + s.postCount, 0);
    return {
      region: reg,
      postCount,
      sharePct: totalGeoPosts > 0 ? Math.round((postCount / totalGeoPosts) * 100) : 0,
      stateCount: matching.length,
    };
  });

  return {
    id: p.id,
    range,
    status: p.status,
    label: cleanProseText(p.label),
    description: cleanProseText(p.description),
    keywords: parseKeywords(p.keywords),
    narrativeCount: Number(p.narrative_count || memberNarratives.length),
    meanCohesion: p.mean_cohesion !== null ? Number(p.mean_cohesion) : 1,
    trendCount: trends.length,
    totalEvents,
    totalBatches,
    dominantSentiment: computeDominantKey(scaledSentiment),
    dominantStance: computeDominantKey(scaledStance),
    sentimentBreakdown: scaledSentiment,
    stanceBreakdown: scaledStance,
    platformMix,
    uniqueAuthors,
    totalEngagement,
    emotionMix,
    stateScores,
    hubs,
    stateBreakdown,
    regionTotals,
    geoSource: stateBreakdown.length > 0 ? "authors_profile" : "none",
    firstSeenAt,
    lastSeenAt,
    updatedAt: new Date(p.updated_at).toISOString(),
    createdAt: new Date(p.created_at).toISOString(),
    promotedAt: p.promoted_at ? new Date(p.promoted_at).toISOString() : null,
    labelVersion: Number(p.label_version || 0),
    topTrends: trends.slice(0, 6),
    activitySeries: series,
    growthPct,
    mergedFromCount: mergesRes.rows.length,
    memberNarratives,
    trends,
    growthTimeline,
    evidencePosts,
    mergeHistory: mergesRes.rows.map((h) => ({
      id: h.id,
      sourcePoolId: h.source_pool_id,
      sourceLabel: h.source_label || null,
      centroidSimilarity: h.centroid_similarity !== null ? Number(h.centroid_similarity) : null,
      movedNarratives: Number(h.moved_narratives || 0),
      mergeReason: h.merge_reason,
      mergedAt: new Date(h.merged_at).toISOString(),
    })),
    relatedClusters: relatedRes.rows.map((r) => ({
      id: r.id,
      status: r.status,
      label: r.label,
      description: r.description,
      narrativeCount: Number(r.narrative_count || 0),
      trendCount: Number(r.trend_count || 0),
      similarity: Number(r.similarity || 0),
    })),
    coordination: mapCoordinationDetailRow(coordRes.rows[0] || null),
  };
}

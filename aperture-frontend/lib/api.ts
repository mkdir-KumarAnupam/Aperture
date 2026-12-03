import { Trend } from "./types";
import { TOPICS } from "./data";
import type { LiveTrendDetail, LiveTrendSummary } from "./trends-service";

const emotions = (values: number[]) =>
  Object.fromEntries(
    ["Excitement", "Supportive", "Anxiety", "Sarcasm", "Against", "Neutral"].map((name, index) => [name, values[index]])
  ) as Trend["emotion"];

const series = (seed: number, growth: number) =>
  Array.from({ length: 25 }, (_, i) =>
    Math.max(15, Math.round(31 + (i * growth) / 80 + Math.sin(i * 0.8 + seed) * 11 + ((i * seed) % 9)))
  );

export const demoTrends: Trend[] = [
  { id: "genai", name: "Generative AI", category: "Technology", mentions: 5100000, reach: 38700000, growth: 94, leadingEmotion: "Excitement", description: "Large language models, image generators and code assistants are driving the defining technology conversation across urban India.", keywords: ["agentic workflows", "GPU import duty", "prompt engineer salary", "on-device models", "AI in campus placements"], hubs: ["Bengaluru", "Hyderabad", "Delhi", "Mumbai"], series: series(2, 94), emotion: emotions([34,22,17,12,9,6]), platforms: [{name:"X",share:48,color:"#1a73e8"},{name:"Reddit",share:30,color:"#9dbef5"},{name:"Telegram",share:22,color:"#d8e7ff"}], events: [{label:"Bengaluru dev meetup thread",value:"41K mentions/hr",at:42},{label:"Pricing change announcement",value:"63K mentions/hr",at:78}], narratives: (TOPICS.find(t => t.id === "genai")?.narratives as any) },
  { id: "ipl", name: "IPL auction buzz", category: "Sports", mentions: 4300000, reach: 52100000, growth: 265, leadingEmotion: "Excitement", description: "Retention lists, marquee-lot bidding and captaincy speculation are driving explosive short-term fan conversation.", keywords: ["retention list leak", "marquee lot price", "captaincy rumour", "auction purse cap", "impact player rule"], hubs: ["Mumbai", "Chennai", "Kolkata", "Bengaluru"], series: series(4, 265), emotion: emotions([41,18,9,19,7,6]), platforms: [{name:"X",share:52,color:"#1a73e8"},{name:"Reddit",share:28,color:"#9dbef5"},{name:"Telegram",share:20,color:"#d8e7ff"}], events: [{label:"Retention list leak",value:"88K mentions/hr",at:20},{label:"Auction day live bidding",value:"132K mentions/hr",at:70}], narratives: (TOPICS.find(t => t.id === "ipl")?.narratives as any) },
  { id: "upsc", name: "UPSC 2026 prep", category: "Education", mentions: 2800000, reach: 21400000, growth: 212, leadingEmotion: "Anxiety", description: "Notification dates, mock series and coaching-fee complaints dominate aspirant channels in this window.", keywords: ["prelims date shift", "optional subject swap", "free mock series", "Delhi coaching fees", "answer key row"], hubs: ["Lucknow", "Patna", "Delhi", "Jaipur"], series: series(6, 212), emotion: emotions([16,24,31,9,6,14]), platforms: [{name:"X",share:25,color:"#1a73e8"},{name:"Reddit",share:25,color:"#9dbef5"},{name:"Telegram",share:50,color:"#d8e7ff"}], events: [{label:"Notification date leak",value:"28K mentions/hr",at:35},{label:"Result thread",value:"52K mentions/hr",at:88}], narratives: (TOPICS.find(t => t.id === "upsc")?.narratives as any) },
  { id: "monsoon", name: "Monsoon flooding", category: "Weather & Civic", mentions: 2600000, reach: 30800000, growth: 181, leadingEmotion: "Supportive", description: "Relief-camp coordination, IMD alerts and waterlogging complaints are spiking across flood-hit districts.", keywords: ["relief camp list", "IMD red alert", "waterlogging complaint", "boat rescue request", "flood relief fund"], hubs: ["Assam", "Mumbai", "Kochi", "Patna"], series: series(8, 181), emotion: emotions([4,26,33,8,21,8]), platforms: [{name:"X",share:42,color:"#1a73e8"},{name:"Reddit",share:18,color:"#9dbef5"},{name:"Telegram",share:40,color:"#d8e7ff"}], events: [{label:"IMD red alert issued",value:"71K mentions/hr",at:15},{label:"Relief-camp list shared",value:"61K mentions/hr",at:55}], narratives: (TOPICS.find(t => t.id === "monsoon")?.narratives as any) },
  { id: "escoot", name: "Electric two-wheelers", category: "Auto", mentions: 1940000, reach: 14200000, growth: 57, leadingEmotion: "Excitement", description: "Charging access and a subsidy circular are driving most of the conversation, led by Maharashtra and Gujarat riders.", keywords: ["charging near me", "battery swap pilot", "subsidy rollback", "service centre wait", "range in monsoon"], hubs: ["Maharashtra", "Gujarat", "Tamil Nadu", "Karnataka"], series: series(5, 57), emotion: emotions([27,21,15,12,18,7]), platforms: [{name:"X",share:40,color:"#1a73e8"},{name:"Reddit",share:35,color:"#9dbef5"},{name:"Telegram",share:25,color:"#d8e7ff"}], events: [{label:"Subsidy circular",value:"19K mentions/hr",at:55}], narratives: (TOPICS.find(t => t.id === "escoot")?.narratives as any) },
  { id: "creator", name: "Creator monetisation", category: "Media & Creators", mentions: 1400000, reach: 18200000, growth: 72, leadingEmotion: "Against", description: "A payout-structure change is reshaping how regional-language creators talk about brand deals and platform trust.", keywords: ["payout change", "rate card leak", "brand deal pricing", "watch-time shift", "platform trust"], hubs: ["Maharashtra", "Uttar Pradesh", "Tamil Nadu", "Delhi"], series: series(7, 72), emotion: emotions([14,19,16,20,23,8]), platforms: [{name:"Reddit",share:45,color:"#1a73e8"},{name:"X",share:32,color:"#9dbef5"},{name:"Telegram",share:23,color:"#d8e7ff"}], events: [{label:"Payout-change post goes viral",value:"26K mentions/hr",at:30},{label:"Rate-card spreadsheet shared",value:"34K mentions/hr",at:80}], narratives: (TOPICS.find(t => t.id === "creator")?.narratives as any) }
];

export async function fetchLiveTrends(query?: string): Promise<{
  source: "postgres" | "demo";
  trends: LiveTrendSummary[];
}> {
  try {
    const qs = query ? `?q=${encodeURIComponent(query)}` : "";
    const response = await fetch(`/api/trends${qs}`, { cache: "no-store" });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.trends) && (data.trends.length > 0 || query)) {
        return { source: "postgres", trends: data.trends };
      }
    }
  } catch {
    // Fall back to static demo topics if API/DB is unreachable
  }

  return {
    source: "demo",
    trends: TOPICS.map((t) => ({
      ...t,
      trendKey: `demo:${t.id}`,
      lastSeenAt: null,
      status: "demo",
      isRealData: false,
    })) as unknown as LiveTrendSummary[],
  };
}

export async function fetchLiveTrendDetail(
  idOrQuery: string,
  range: string = "30D",
  region: string = "All India"
): Promise<{
  source: "postgres" | "demo";
  trend: LiveTrendDetail | null;
}> {
  try {
    const encoded = encodeURIComponent(idOrQuery);
    const response = await fetch(
      `/api/trends/${encoded}?range=${encodeURIComponent(range)}&region=${encodeURIComponent(region)}`,
      { cache: "no-store" }
    );
    if (response.ok) {
      const data = await response.json();
      if (data.trend) {
        return { source: "postgres", trend: data.trend };
      }
    }
    if (response.status === 404) {
      return { source: "postgres", trend: null };
    }
  } catch {
    // Fall back below if network fails
  }

  const fallback = TOPICS.find((t) => t.id === idOrQuery) || TOPICS[0];
  return {
    source: "demo",
    trend: {
      ...fallback,
      trendKey: `demo:${fallback.id}`,
      lastSeenAt: null,
      status: "demo",
      isRealData: false,
    } as unknown as LiveTrendDetail,
  };
}

export async function getTrends(): Promise<Trend[]> {
  const { trends } = await fetchLiveTrends();
  return trends as unknown as Trend[];
}

export async function getTrend(id: string) {
  return (await getTrends()).find((trend) => trend.id === id) ?? demoTrends[0];
}

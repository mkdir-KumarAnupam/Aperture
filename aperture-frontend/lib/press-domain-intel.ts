import { getCachedJson, setCachedJson } from "./redis-cache";

export interface PressArticleItem {
  title: string;
  link: string;
  publisher: string;
  publisherDomain?: string | null;
  publishedAt: string | null;
  lang: string;
  sentimentLabel: "positive" | "negative" | "neutral";
}

export interface PressIntelData {
  queries?: string[];
  articleCount: number;
  uniqueOutlets: number;
  pressToneScore: number | null;
  socialToneScore: number | null;
  divergenceGap: number | null;
  divergenceLabel: string;
  pressSentiment?: { positive: number; negative: number; neutral: number };
  summary: string;
  topPublishers?: { name: string; count: number }[];
  articles: PressArticleItem[];
  fetchedAt?: string;
}

export interface DomainIntelligenceItem {
  domain: string;
  count: number;
  sharePct: number;
  category: string;
}

export interface DomainIntelligenceData {
  totalLinks: number;
  uniqueDomains: number;
  pressSharePct: number;
  officialSharePct: number;
  topDomains: DomainIntelligenceItem[];
}

const NEWS_DOMAINS = new Set([
  "ndtv.com",
  "thehindu.com",
  "indianexpress.com",
  "hindustantimes.com",
  "timesofindia.indiatimes.com",
  "economictimes.indiatimes.com",
  "indiatimes.com",
  "livemint.com",
  "moneycontrol.com",
  "theprint.in",
  "scroll.in",
  "thewire.in",
  "bhaskar.com",
  "jagran.com",
  "amarujala.com",
  "livehindustan.com",
  "aajtak.in",
  "abplive.com",
  "news18.com",
  "indiatoday.in",
  "firstpost.com",
  "business-standard.com",
  "financialexpress.com",
  "deccanherald.com",
  "telegraphindia.com",
  "tribuneindia.com",
  "outlookindia.com",
  "barandbench.com",
  "livelaw.in",
  "aninews.in",
  "cnbctv18.com",
  "inshorts.com",
  "thelallantop.com",
  "zeenews.india.com",
  "republicworld.com",
  "opindia.com",
  "altnews.in",
  "thequint.com",
  "newslaundry.com",
  "inc42.com",
  "yourstory.com",
  "reuters.com",
  "apnews.com",
  "bbc.com",
  "bbc.co.uk",
  "bloomberg.com",
  "ft.com",
  "nytimes.com",
  "wsj.com",
  "aljazeera.com",
  "espncricinfo.com",
  "cricbuzz.com",
  "bollywoodhungama.com",
  "pinkvilla.com",
  "news.google.com",
]);

const SHORTENER_DOMAINS = new Set([
  "t.co",
  "bit.ly",
  "tinyurl.com",
  "goo.gl",
  "ow.ly",
  "dlvr.it",
  "buff.ly",
  "ift.tt",
  "shorturl.at",
]);

const SOCIAL_DOMAINS = new Set([
  "x.com",
  "twitter.com",
  "reddit.com",
  "old.reddit.com",
  "redd.it",
  "t.me",
  "telegram.me",
  "threads.net",
  "facebook.com",
  "fb.com",
]);

const VIDEO_DOMAINS = new Set(["youtube.com", "youtu.be", "vimeo.com", "instagram.com"]);

const TECH_REF_DOMAINS = new Set([
  "en.wikipedia.org",
  "wikipedia.org",
  "github.com",
  "arxiv.org",
  "medium.com",
  "substack.com",
  "huggingface.co",
]);

const POSITIVE_HEADLINE_RE =
  /\b(wins?|won|victory|historic|record|surge[sd]?|boost|growth|approve[sd]?|launch(?:es|ed)?|breakthrough|greets?|greetings|celebrat(?:e|es|ed|ing)|relief|rescue[sd]?|award(?:ed)?|milestone|hits?\s+\d+|soars?|gains?|succeeds?|success|peace|pride|triumph|best|hero(?:ic)?|support)\b|जीत|सफल|गौरव|बधाई|राहत|स्वागत|रिकॉर्ड/i;

const NEGATIVE_HEADLINE_RE =
  /\b(arrest(?:ed)?|clash(?:es)?|protest(?:s|ed)?|ban(?:ned)?|scam|fraud|accused|killed?|dead|death|crash(?:es|ed)?|crisis|fail(?:s|ed)?|drop(?:s|ped)?|slump(?:s|ed)?|row|controversy|dispute|attack(?:ed)?|probe|jail|custody|flood(?:s|ed)?|warning|concern|boycott|slam(?:s|med)?|oppos(?:e|es|ed)|strike|outrage|allegation)\b|विवाद|गिरफ्तार|विरोध|हमला|हादसा|संकट|मौत|आरोप|बैन|हंगामा|निंदा/i;

const INDIC_GLOSSARY: Array<[string, string]> = [
  ["भारतीय नौसेना दिवस", "Indian Navy Day"],
  ["भारतीय नौसेना", "Indian Navy"],
  ["वंदे भारत एक्सप्रेस", "Vande Bharat Express"],
  ["वंदे भारत", "Vande Bharat"],
  ["रिंकू सिंह", "Rinku Singh"],
  ["हर्षित राणा", "Harshit Rana"],
  ["विराट कोहली", "Virat Kohli"],
  ["रोहित शर्मा", "Rohit Sharma"],
  ["नरेंद्र मोदी", "Narendra Modi"],
  ["राहुल गांधी", "Rahul Gandhi"],
  ["अमित शाह", "Amit Shah"],
  ["ప్రశాంత్ కిషోర్", "Prashant Kishor"],
  ["రాబర్ట్ కియోసాకి", "Robert Kiyosaki"],
  ["వందే భారత్", "Vande Bharat"],
  ["कबीर", "Kabir"],
];

function cleanHost(rawHost = ""): string {
  return String(rawHost || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:www\.|m\.|mobile\.|amp\.)+/, "");
}

function hostFromUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  let s = rawUrl.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s) && s.includes(".")) s = `https://${s}`;
  try {
    const h = cleanHost(new URL(s).hostname);
    return h && h.includes(".") ? h : null;
  } catch {
    return null;
  }
}

export function classifyDomainCategory(domain: string): string {
  const host = cleanHost(domain);
  if (!host) return "Other Web";
  if (NEWS_DOMAINS.has(host) || Array.from(NEWS_DOMAINS).some((d) => host.endsWith(`.${d}`))) {
    return "News & Press";
  }
  if (
    host.endsWith(".gov.in") ||
    host.endsWith(".nic.in") ||
    host.endsWith(".org.in") ||
    host.endsWith(".gov") ||
    host.endsWith(".ac.in") ||
    host.endsWith(".edu")
  ) {
    return "Official / Gov";
  }
  if (VIDEO_DOMAINS.has(host) || host.endsWith(".youtube.com")) return "Video / Creator";
  if (SOCIAL_DOMAINS.has(host)) return "Social / Forum";
  if (TECH_REF_DOMAINS.has(host) || host.endsWith(".wikipedia.org")) return "Reference / Tech";
  if (/(news|times|herald|post|tribune|express|daily|chronicle|journal|live|tv|media)/.test(host)) {
    return "News & Press";
  }
  return "Other Web";
}

export function analyzeDomainIntelligenceFromDbEvents(
  events: any[],
  pressArticles: PressArticleItem[] = []
): DomainIntelligenceData {
  const counts = new Map<string, number>();
  let totalLinks = 0;

  for (const ev of events || []) {
    const rawUrls = Array.isArray(ev?.urls) ? ev.urls : [];
    for (const entry of rawUrls) {
      let host: string | null = null;
      if (typeof entry === "string") {
        host = hostFromUrl(entry);
      } else if (entry && typeof entry === "object") {
        const candidate = entry.resolved || entry.url || entry.raw;
        host = cleanHost(entry.domain || "") || hostFromUrl(candidate);
      }
      if (!host || SHORTENER_DOMAINS.has(host)) continue;
      totalLinks += 1;
      counts.set(host, (counts.get(host) || 0) + 1);
    }
  }

  for (const art of pressArticles || []) {
    const host = cleanHost(art?.publisherDomain || "") || hostFromUrl(art?.link || "");
    if (!host || host === "news.google.com" || SHORTENER_DOMAINS.has(host)) continue;
    totalLinks += 1;
    counts.set(host, (counts.get(host) || 0) + 1);
  }

  const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  let pressLinks = 0;
  let officialLinks = 0;
  for (const [domain, count] of entries) {
    const cat = classifyDomainCategory(domain);
    if (cat === "News & Press") pressLinks += count;
    if (cat === "Official / Gov") officialLinks += count;
  }
  const denom = Math.max(1, totalLinks);
  const topDomains = entries.slice(0, 8).map(([domain, count]) => ({
    domain,
    count,
    sharePct: Math.round((count / denom) * 100),
    category: classifyDomainCategory(domain),
  }));

  return {
    totalLinks,
    uniqueDomains: entries.length,
    pressSharePct: totalLinks > 0 ? Math.round((pressLinks / denom) * 100) : 0,
    officialSharePct: totalLinks > 0 ? Math.round((officialLinks / denom) * 100) : 0,
    topDomains,
  };
}

function decodeXmlEntities(str = ""): string {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .trim();
}

function scoreHeadline(title: string): "positive" | "negative" | "neutral" {
  const pos = (title.match(new RegExp(POSITIVE_HEADLINE_RE, "gi")) || []).length;
  const neg = (title.match(new RegExp(NEGATIVE_HEADLINE_RE, "gi")) || []).length;
  if (pos > neg) return "positive";
  if (neg > pos) return "negative";
  return "neutral";
}

function parseGoogleNewsRss(xmlText: string, lang: string): PressArticleItem[] {
  const articles: PressArticleItem[] = [];
  if (!xmlText) return articles;
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xmlText)) !== null) {
    const block = m[1];
    const rawTitle = decodeXmlEntities((block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "");
    const link = decodeXmlEntities((block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || "");
    const rawPubDate = decodeXmlEntities((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || "");
    const srcMatch = block.match(/<source(?:\s+url="([^"]*)")?>([\s\S]*?)<\/source>/i);

    let publisher = srcMatch ? decodeXmlEntities(srcMatch[2] || "") : "";
    const publisherDomain = srcMatch && srcMatch[1] ? hostFromUrl(decodeXmlEntities(srcMatch[1])) : null;
    let cleanTitle = rawTitle;
    if (!publisher && rawTitle.includes(" - ")) {
      const idx = rawTitle.lastIndexOf(" - ");
      if (idx > 8) {
        publisher = rawTitle.slice(idx + 3).trim();
        cleanTitle = rawTitle.slice(0, idx).trim();
      }
    } else if (publisher && rawTitle.endsWith(` - ${publisher}`)) {
      cleanTitle = rawTitle.slice(0, -(` - ${publisher}`.length)).trim();
    }
    if (!cleanTitle || !link) continue;

    let publishedAt: string | null = null;
    if (rawPubDate) {
      const ts = Date.parse(rawPubDate);
      if (Number.isFinite(ts)) publishedAt = new Date(ts).toISOString();
    }

    articles.push({
      title: cleanTitle,
      link,
      publisher: publisher || publisherDomain || "Indian Press",
      publisherDomain,
      publishedAt,
      lang,
      sentimentLabel: scoreHeadline(cleanTitle),
    });
  }
  return articles;
}

async function fetchGoogleNewsRssBatch(
  query: string,
  hl: string,
  ceid: string,
  lang: string
): Promise<PressArticleItem[]> {
  try {
    const url =
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}` +
      `&hl=${encodeURIComponent(hl)}&gl=IN&ceid=${encodeURIComponent(ceid)}`;
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(3200),
      headers: { Accept: "application/rss+xml, application/xml, text/xml" },
    });
    if (!resp.ok) return [];
    const xml = await resp.text();
    return parseGoogleNewsRss(xml, lang);
  } catch {
    return [];
  }
}

export function computeDivergenceWithSocial(
  articles: PressArticleItem[],
  socialEmo?: Record<string, number> | null
): Omit<PressIntelData, "articles" | "queries" | "topPublishers" | "fetchedAt"> {
  const posSocial = Number(socialEmo?.excitement ?? 0) + Number(socialEmo?.supportive ?? 0);
  const negSocial = Number(socialEmo?.against ?? 0) + Number(socialEmo?.anxiety ?? 0);
  const socialToneScore =
    socialEmo && posSocial + negSocial + Number(socialEmo?.neutral ?? 0) > 0
      ? Math.max(-100, Math.min(100, Math.round(posSocial - negSocial)))
      : null;

  if (!articles || articles.length === 0) {
    return {
      articleCount: 0,
      uniqueOutlets: 0,
      pressToneScore: null,
      socialToneScore,
      divergenceGap: null,
      divergenceLabel: "No Press Coverage",
      pressSentiment: { positive: 0, negative: 0, neutral: 0 },
      summary: "No mainstream Indian news RSS coverage matched this trend window yet.",
    };
  }

  let pos = 0;
  let neg = 0;
  const outlets = new Set<string>();
  for (const a of articles) {
    if (a.sentimentLabel === "positive") pos += 1;
    else if (a.sentimentLabel === "negative") neg += 1;
    if (a.publisher) outlets.add(a.publisher);
  }
  const total = Math.max(1, articles.length);
  const pressToneScore = Math.max(-100, Math.min(100, Math.round(((pos - neg) / total) * 100)));
  const posPct = Math.round((pos / total) * 100);
  const negPct = Math.round((neg / total) * 100);
  const pressSentiment = {
    positive: posPct,
    negative: negPct,
    neutral: Math.max(0, 100 - posPct - negPct),
  };

  if (socialToneScore === null) {
    return {
      articleCount: articles.length,
      uniqueOutlets: outlets.size,
      pressToneScore,
      socialToneScore: null,
      divergenceGap: null,
      divergenceLabel: pressToneScore > 15 ? "Press Positive" : pressToneScore < -15 ? "Press Critical" : "Press Neutral",
      pressSentiment,
      summary: `${articles.length} articles across ${outlets.size} Indian outlets (${pressToneScore >= 0 ? "+" : ""}${pressToneScore} press tone).`,
    };
  }

  const gap = Math.abs(pressToneScore - socialToneScore);
  let label = "Aligned";
  if (Math.abs(pressToneScore) <= 18 && posSocial >= 20 && negSocial >= 20 && gap <= 25) {
    label = "Polarized Debate";
  } else if (gap > 22) {
    label = socialToneScore < pressToneScore ? "Social More Critical" : "Social More Optimistic";
  }

  const pressDesc =
    pressToneScore > 15 ? `positive (+${pressToneScore})` : pressToneScore < -15 ? `critical (${pressToneScore})` : `factual-neutral (${pressToneScore >= 0 ? "+" : ""}${pressToneScore})`;
  const socialDesc =
    socialToneScore > 15 ? `optimistic (+${socialToneScore})` : socialToneScore < -15 ? `critical (${socialToneScore})` : `mixed (${socialToneScore >= 0 ? "+" : ""}${socialToneScore})`;

  return {
    articleCount: articles.length,
    uniqueOutlets: outlets.size,
    pressToneScore,
    socialToneScore,
    divergenceGap: gap,
    divergenceLabel: label,
    pressSentiment,
    summary:
      label === "Aligned"
        ? `Press reporting (${outlets.size} outlets, ${pressDesc}) closely mirrors social tone (${socialDesc}).`
        : `Press reporting (${outlets.size} outlets, ${pressDesc}) diverges by ${gap} pts from social discourse (${socialDesc}).`,
  };
}

const INDIA_REGIONAL_FEEDS: Array<{ hl: string; ceid: string; lang: string }> = [
  { hl: "hi", ceid: "IN:hi", lang: "hi" },
  { hl: "ta", ceid: "IN:ta", lang: "ta" },
  { hl: "te", ceid: "IN:te", lang: "te" },
  { hl: "mr", ceid: "IN:mr", lang: "mr" },
  { hl: "bn", ceid: "IN:bn", lang: "bn" },
];

function expandPressSearchPhrase(raw: string): string {
  const clean = String(raw || "")
    .replace(/^#/, "")
    .replace(/[_-]+/g, " ")
    .replace(/([A-Za-z])(\d+(?:st|nd|rd|th)(?=[A-Z]|$))/g, "$1 $2")
    .replace(/(\d(?:st|nd|rd|th))([A-Z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([a-z])([0-9])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  const toks = clean.split(" ").filter(Boolean);
  while (toks.length >= 3 && /^(live|updates?|today|official|news|breaking|trending?)$/i.test(toks[toks.length - 1])) {
    toks.pop();
  }
  return toks.length >= 2 ? toks.join(" ") : clean;
}

function detectPressScriptFeeds(text: string): Array<{ hl: string; ceid: string; lang: string }> {
  if (/[\u0B80-\u0BFF]/.test(text)) return [{ hl: "ta", ceid: "IN:ta", lang: "ta" }];
  if (/[\u0C00-\u0C7F]/.test(text)) return [{ hl: "te", ceid: "IN:te", lang: "te" }];
  if (/[\u0980-\u09FF]/.test(text)) return [{ hl: "bn", ceid: "IN:bn", lang: "bn" }];
  if (/[\u0D00-\u0D7F]/.test(text)) return [{ hl: "ml", ceid: "IN:ml", lang: "ml" }];
  if (/[\u0900-\u097F]/.test(text)) {
    return [
      { hl: "hi", ceid: "IN:hi", lang: "hi" },
      { hl: "mr", ceid: "IN:mr", lang: "mr" },
    ];
  }
  return [];
}

export async function getOrFetchPressIntel(
  trendName: string,
  options: {
    snapshotPressIntel?: any;
    socialEmo?: Record<string, number> | null;
  } = {}
): Promise<PressIntelData | null> {
  const existing = options.snapshotPressIntel;
  if (existing && typeof existing === "object" && Array.isArray(existing.articles) && existing.articles.length > 0) {
    const articles: PressArticleItem[] = existing.articles;
    const recomputed = computeDivergenceWithSocial(articles, options.socialEmo);
    return {
      ...existing,
      ...recomputed,
      articles,
    };
  }

  const cleanPrimary = expandPressSearchPhrase(trendName);
  if (!cleanPrimary) return null;

  const cacheKey = `aperture:press:v2:${cleanPrimary.toLowerCase()}`;
  let cachedArticles = await getCachedJson<PressArticleItem[]>(cacheKey);

  if (!cachedArticles) {
    let enAlias: string | null = /^[\x00-\x7F]+$/.test(cleanPrimary) ? cleanPrimary : null;
    const nonAsciiQuery: string | null = /[^\x00-\x7F]/.test(cleanPrimary) ? cleanPrimary : null;
    if (!enAlias && nonAsciiQuery) {
      for (const [src, dst] of INDIC_GLOSSARY) {
        if (nonAsciiQuery.includes(src)) {
          enAlias = dst;
          break;
        }
      }
    }

    const tasks: Promise<PressArticleItem[]>[] = [];
    if (enAlias) {
      tasks.push(fetchGoogleNewsRssBatch(enAlias, "en-IN", "IN:en", "en"));
      for (const rf of INDIA_REGIONAL_FEEDS) {
        tasks.push(fetchGoogleNewsRssBatch(enAlias, rf.hl, rf.ceid, rf.lang));
      }
    }
    if (nonAsciiQuery) {
      const feeds = detectPressScriptFeeds(nonAsciiQuery);
      for (const rf of feeds.length > 0 ? feeds : [{ hl: "hi", ceid: "IN:hi", lang: "hi" }]) {
        tasks.push(fetchGoogleNewsRssBatch(nonAsciiQuery, rf.hl, rf.ceid, rf.lang));
      }
    }
    if (tasks.length === 0) tasks.push(fetchGoogleNewsRssBatch(cleanPrimary, "en-IN", "IN:en", "en"));

    const settled = await Promise.allSettled(tasks);
    const merged: PressArticleItem[] = [];
    const seen = new Set<string>();
    for (const s of settled) {
      if (s.status !== "fulfilled") continue;
      for (const art of s.value) {
        const k = `${art.publisher.toLowerCase()}::${art.title.toLowerCase().slice(0, 80)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push(art);
      }
    }
    merged.sort((a, b) => (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0));
    cachedArticles = merged.slice(0, 14);
    await setCachedJson(cacheKey, cachedArticles, 1200);
  }

  const divergence = computeDivergenceWithSocial(cachedArticles, options.socialEmo);
  const pubMap = new Map<string, number>();
  for (const a of cachedArticles) {
    pubMap.set(a.publisher || "Indian Press", (pubMap.get(a.publisher || "Indian Press") || 0) + 1);
  }
  const topPublishers = Array.from(pubMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));

  return {
    articleCount: divergence.articleCount,
    uniqueOutlets: divergence.uniqueOutlets,
    pressToneScore: divergence.pressToneScore,
    socialToneScore: divergence.socialToneScore,
    divergenceGap: divergence.divergenceGap,
    divergenceLabel: divergence.divergenceLabel,
    pressSentiment: divergence.pressSentiment,
    summary: divergence.summary,
    topPublishers,
    articles: cachedArticles,
    fetchedAt: new Date().toISOString(),
  };
}

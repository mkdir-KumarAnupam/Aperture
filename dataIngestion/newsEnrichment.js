/**
 * Google News India RSS enrichment, Media vs. Social Divergence scoring,
 * and shared URL Domain Intelligence for Aperture trend workers.
 */

const NEWS_CACHE_TTL_SEC = 20 * 60;
const MEM_NEWS_CACHE = new Map();
const MEM_NEWS_MAX = 150;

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

const VIDEO_DOMAINS = new Set([
  "youtube.com",
  "youtu.be",
  "vimeo.com",
  "instagram.com",
]);

const TECH_REF_DOMAINS = new Set([
  "en.wikipedia.org",
  "wikipedia.org",
  "github.com",
  "arxiv.org",
  "medium.com",
  "substack.com",
  "huggingface.co",
  "docs.python.org",
]);

const POSITIVE_HEADLINE_RE =
  /\b(wins?|won|victory|historic|record|surge[sd]?|boost|growth|approve[sd]?|launch(?:es|ed)?|breakthrough|greets?|greetings|celebrat(?:e|es|ed|ing)|relief|rescue[sd]?|award(?:ed)?|milestone|hits?\s+\d+|soars?|gains?|succeeds?|success|peace|pride|triumph|best|hero(?:ic)?|support)\b|जीत|सफल|गौरव|बधाई|राहत|स्वागत|रिकॉर्ड/i;

const NEGATIVE_HEADLINE_RE =
  /\b(arrest(?:ed)?|clash(?:es)?|protest(?:s|ed)?|ban(?:ned)?|scam|fraud|accused|killed?|dead|death|crash(?:es|ed)?|crisis|fail(?:s|ed)?|drop(?:s|ped)?|slump(?:s|ed)?|row|controversy|dispute|attack(?:ed)?|probe|jail|custody|flood(?:s|ed)?|warning|concern|boycott|slam(?:s|med)?|oppos(?:e|es|ed)|strike|outrage|fraud|allegation)\b|विवाद|गिरफ्तार|विरोध|हमला|हादसा|संकट|मौत|आरोप|बैन|हंगामा|निंदा/i;

function decodeXmlEntities(str = "") {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .trim();
}

function cleanDomainHost(rawHost = "") {
  const host = String(rawHost || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:www\.|m\.|mobile\.|amp\.)+/, "");
  return host;
}

function extractHostnameFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let s = rawUrl.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s) && s.includes(".")) {
    s = `https://${s}`;
  }
  try {
    const parsed = new URL(s);
    const host = cleanDomainHost(parsed.hostname);
    return host && host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

function classifyDomainCategory(domain) {
  const host = cleanDomainHost(domain);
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

function analyzeDomainIntelligence(events = []) {
  const domainCounts = new Map();
  let totalLinks = 0;

  for (const ev of events || []) {
    const rawUrls = Array.isArray(ev?.content?.urls)
      ? ev.content.urls
      : Array.isArray(ev?.urls)
        ? ev.urls
        : [];

    for (const entry of rawUrls) {
      let host = null;
      if (typeof entry === "string") {
        host = extractHostnameFromUrl(entry);
      } else if (entry && typeof entry === "object") {
        const candidateUrl = entry.resolved || entry.url || entry.raw;
        host =
          cleanDomainHost(entry.domain) ||
          extractHostnameFromUrl(typeof candidateUrl === "string" ? candidateUrl : "");
      }
      if (!host || SHORTENER_DOMAINS.has(host)) continue;

      totalLinks += 1;
      domainCounts.set(host, (domainCounts.get(host) || 0) + 1);
    }
  }

  const entries = Array.from(domainCounts.entries()).sort((a, b) => b[1] - a[1]);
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

function scoreHeadlineSentiment(title) {
  const posMatches = (String(title || "").match(new RegExp(POSITIVE_HEADLINE_RE, "gi")) || []).length;
  const negMatches = (String(title || "").match(new RegExp(NEGATIVE_HEADLINE_RE, "gi")) || []).length;
  if (posMatches > negMatches) return { label: "positive", score: 1 };
  if (negMatches > posMatches) return { label: "negative", score: -1 };
  return { label: "neutral", score: 0 };
}

function parseGoogleNewsRss(xmlText, lang = "en") {
  const articles = [];
  if (!xmlText || typeof xmlText !== "string") return articles;

  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xmlText)) !== null) {
    const block = match[1];
    const rawTitle = decodeXmlEntities((block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "");
    const rawLink = decodeXmlEntities((block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || "");
    const rawPubDate = decodeXmlEntities((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || "");
    const srcMatch = block.match(/<source(?:\s+url="([^"]*)")?>([\s\S]*?)<\/source>/i);

    let publisher = srcMatch ? decodeXmlEntities(srcMatch[2] || "") : "";
    let publisherDomain = srcMatch && srcMatch[1] ? extractHostnameFromUrl(decodeXmlEntities(srcMatch[1])) : null;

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

    if (!cleanTitle || !rawLink) continue;

    let publishedAt = null;
    if (rawPubDate) {
      const ts = Date.parse(rawPubDate);
      if (Number.isFinite(ts)) {
        publishedAt = new Date(ts).toISOString();
      }
    }

    const sent = scoreHeadlineSentiment(cleanTitle);
    articles.push({
      title: cleanTitle,
      link: rawLink,
      publisher: publisher || publisherDomain || "Indian Press",
      publisherDomain,
      publishedAt,
      lang,
      sentimentLabel: sent.label,
    });
  }

  return articles;
}

async function fetchRssQuery(query, { hl = "en-IN", ceid = "IN:en", lang = "en" } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const url =
    `https://news.google.com/rss/search?q=${encodeURIComponent(q)}` +
    `&hl=${encodeURIComponent(hl)}&gl=IN&ceid=${encodeURIComponent(ceid)}`;
  try {
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(4500),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; ApertureNewsBot/1.0)",
        Accept: "application/rss+xml, application/xml, text/xml",
      },
    });
    if (!resp.ok) return [];
    const xml = await resp.text();
    return parseGoogleNewsRss(xml, lang);
  } catch {
    return [];
  }
}

function computeSocialToneScore(socialSentiment = null) {
  const dist =
    socialSentiment?.sentimentDistribution ||
    socialSentiment?.distribution ||
    socialSentiment ||
    null;
  if (!dist || typeof dist !== "object") return null;

  const pos = Number(dist.positive ?? dist.pos ?? 0);
  const neg = Number(dist.negative ?? dist.neg ?? 0);
  const neu = Number(dist.neutral ?? dist.neu ?? 0);
  const sum = pos + neg + neu;
  if (!Number.isFinite(sum) || sum <= 0) return null;

  const posPct = (pos / sum) * 100;
  const negPct = (neg / sum) * 100;
  return {
    toneScore: Math.max(-100, Math.min(100, Math.round(posPct - negPct))),
    posPct: Math.round(posPct),
    negPct: Math.round(negPct),
    neuPct: Math.max(0, 100 - Math.round(posPct) - Math.round(negPct)),
  };
}

function buildDivergenceSummary({ articles = [], socialSentiment = null }) {
  const socialStats = computeSocialToneScore(socialSentiment);
  if (!articles.length) {
    return {
      articleCount: 0,
      uniqueOutlets: 0,
      pressToneScore: null,
      socialToneScore: socialStats ? socialStats.toneScore : null,
      divergenceGap: null,
      divergenceLabel: "No Press Coverage",
      pressSentiment: { positive: 0, negative: 0, neutral: 0 },
      summary: "No mainstream Indian news RSS coverage matched this trend window yet.",
    };
  }

  let pos = 0;
  let neg = 0;
  let neu = 0;
  const outlets = new Set();
  for (const art of articles) {
    if (art.sentimentLabel === "positive") pos += 1;
    else if (art.sentimentLabel === "negative") neg += 1;
    else neu += 1;
    if (art.publisher) outlets.add(art.publisher);
  }

  const total = Math.max(1, articles.length);
  const pressToneScore = Math.max(-100, Math.min(100, Math.round(((pos - neg) / total) * 100)));
  const pressSentiment = {
    positive: Math.round((pos / total) * 100),
    negative: Math.round((neg / total) * 100),
    neutral: Math.max(0, 100 - Math.round((pos / total) * 100) - Math.round((neg / total) * 100)),
  };

  if (!socialStats) {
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

  const gap = Math.abs(pressToneScore - socialStats.toneScore);
  let label = "Aligned";
  if (Math.abs(pressToneScore) <= 18 && socialStats.posPct >= 20 && socialStats.negPct >= 20 && gap <= 25) {
    label = "Polarized Debate";
  } else if (gap > 22) {
    label = socialStats.toneScore < pressToneScore ? "Social More Critical" : "Social More Optimistic";
  }

  const pressDesc =
    pressToneScore > 15 ? `positive (+${pressToneScore})` : pressToneScore < -15 ? `critical (${pressToneScore})` : `factual-neutral (${pressToneScore >= 0 ? "+" : ""}${pressToneScore})`;
  const socialDesc =
    socialStats.toneScore > 15 ? `optimistic (+${socialStats.toneScore})` : socialStats.toneScore < -15 ? `critical (${socialStats.toneScore})` : `mixed (${socialStats.toneScore >= 0 ? "+" : ""}${socialStats.toneScore})`;

  const summary =
    label === "Aligned"
      ? `Press reporting (${outlets.size} outlets, ${pressDesc}) closely mirrors social tone (${socialDesc}).`
      : `Press reporting (${outlets.size} outlets, ${pressDesc}) diverges by ${gap} pts from social discourse (${socialDesc}).`;

  return {
    articleCount: articles.length,
    uniqueOutlets: outlets.size,
    pressToneScore,
    socialToneScore: socialStats.toneScore,
    divergenceGap: gap,
    divergenceLabel: label,
    pressSentiment,
    summary,
  };
}

const INDIA_REGIONAL_FEEDS = [
  { hl: "hi", ceid: "IN:hi", lang: "hi" },
  { hl: "ta", ceid: "IN:ta", lang: "ta" },
  { hl: "te", ceid: "IN:te", lang: "te" },
  { hl: "mr", ceid: "IN:mr", lang: "mr" },
  { hl: "bn", ceid: "IN:bn", lang: "bn" },
];

function expandNewsQueryPhrase(raw = "") {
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

function detectScriptFeedSpecs(text = "") {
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

async function fetchGoogleNewsIndia(
  trendLabel,
  { bilingualAliases = [], socialSentiment = null, redis = null } = {},
) {
  const cleanPrimary = expandNewsQueryPhrase(trendLabel);
  if (!cleanPrimary) return null;

  const aliases = Array.isArray(bilingualAliases)
    ? bilingualAliases.map((a) => expandNewsQueryPhrase(String(a || ""))).filter(Boolean)
    : [];

  const nonAsciiCandidate = [cleanPrimary, ...aliases].find((q) => /[^\x00-\x7F]/.test(q)) || null;
  const asciiCandidate =
    [cleanPrimary, ...aliases].find((q) => /^[\x00-\x7F]+$/.test(q)) ||
    (/[^\x00-\x7F]/.test(cleanPrimary) ? null : cleanPrimary);

  const cacheKey = `news:google_in:v2:${cleanPrimary.toLowerCase()}`;
  const now = Date.now();
  let cachedArticles = null;

  const memHit = MEM_NEWS_CACHE.get(cacheKey);
  if (memHit && memHit.expiresAt > now) {
    cachedArticles = memHit.articles;
  } else if (redis) {
    try {
      const rawRedis = await redis.get(cacheKey);
      if (rawRedis) {
        const parsed = JSON.parse(rawRedis);
        if (Array.isArray(parsed)) cachedArticles = parsed;
      }
    } catch {
      // cache read miss
    }
  }

  let articles = cachedArticles;
  if (!articles) {
    const tasks = [];
    if (asciiCandidate) {
      tasks.push(fetchRssQuery(asciiCandidate, { hl: "en-IN", ceid: "IN:en", lang: "en" }));
      for (const feed of INDIA_REGIONAL_FEEDS) {
        tasks.push(fetchRssQuery(asciiCandidate, feed));
      }
    }
    if (nonAsciiCandidate) {
      const scriptFeeds = detectScriptFeedSpecs(nonAsciiCandidate);
      const feedsToUse = scriptFeeds.length > 0 ? scriptFeeds : [{ hl: "hi", ceid: "IN:hi", lang: "hi" }];
      for (const feed of feedsToUse) {
        tasks.push(fetchRssQuery(nonAsciiCandidate, feed));
      }
    }
    if (tasks.length === 0) {
      tasks.push(fetchRssQuery(cleanPrimary, { hl: "en-IN", ceid: "IN:en", lang: "en" }));
    }

    const fetched = await Promise.allSettled(tasks);
    const merged = [];
    const seenTitles = new Set();
    for (const item of fetched) {
      if (item.status !== "fulfilled" || !Array.isArray(item.value)) continue;
      for (const art of item.value) {
        const key = `${art.publisher.toLowerCase()}::${art.title.toLowerCase().slice(0, 80)}`;
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        merged.push(art);
      }
    }

    merged.sort((a, b) => {
      const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
      const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
      return tb - ta;
    });

    articles = merged.slice(0, 16);

    if (MEM_NEWS_CACHE.size >= MEM_NEWS_MAX) {
      const firstKey = MEM_NEWS_CACHE.keys().next().value;
      if (firstKey) MEM_NEWS_CACHE.delete(firstKey);
    }
    MEM_NEWS_CACHE.set(cacheKey, {
      expiresAt: now + NEWS_CACHE_TTL_SEC * 1000,
      articles,
    });
    if (redis) {
      try {
        await redis.set(cacheKey, JSON.stringify(articles), "EX", NEWS_CACHE_TTL_SEC);
      } catch {
        // non-fatal cache write
      }
    }
  }

  const divergence = buildDivergenceSummary({ articles, socialSentiment });
  const topPublishers = [];
  const pubMap = new Map();
  const languageMix = {};
  for (const art of articles) {
    const p = art.publisher || "Indian Press";
    pubMap.set(p, (pubMap.get(p) || 0) + 1);
    const l = art.lang || "en";
    languageMix[l] = (languageMix[l] || 0) + 1;
  }
  for (const [name, count] of Array.from(pubMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    topPublishers.push({ name, count });
  }

  return {
    queries: [asciiCandidate, nonAsciiCandidate].filter(Boolean),
    ...divergence,
    topPublishers,
    languageMix,
    articles: articles.slice(0, 12),
    fetchedAt: new Date().toISOString(),
  };
}

module.exports = {
  analyzeDomainIntelligence,
  buildDivergenceSummary,
  classifyDomainCategory,
  fetchGoogleNewsIndia,
  parseGoogleNewsRss,
  scoreHeadlineSentiment,
};

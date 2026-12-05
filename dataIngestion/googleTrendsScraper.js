const countries = require('i18n-iso-countries');
countries.registerLocale(require('i18n-iso-countries/langs/en.json'));

const GT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

let cachedCookie = null;
let cachedCookieAt = 0;
const exploreCache = new Map();
const resultCache = new Map();
let gtCacheClient = null;
let gtCooldownUntil = 0;
let gtLastRequestAt = 0;
let gtQueuePromise = Promise.resolve();

const GT_CACHE_TTL_MS = Math.max(60_000, Number(process.env.GT_CACHE_TTL_MS || 45 * 60_000));
const GT_COOLDOWN_MS = Math.max(15_000, Number(process.env.GT_COOLDOWN_MS || 5 * 60_000));
const MIN_GT_GAP_MS = Math.max(500, Number(process.env.MIN_GT_GAP_MS || 3_000));

function setCacheClient(redisClient) {
  gtCacheClient = redisClient || null;
}

function normalizeGtQuery(label) {
  return String(label || '')
    .trim()
    .replace(/^#+/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function getCooldownRemainingMs() {
  const now = Date.now();
  if (gtCooldownUntil > now) {
    return gtCooldownUntil - now;
  }
  if (gtCacheClient) {
    try {
      const val = await gtCacheClient.get('gt:cooldown_until');
      if (val) {
        const until = Number(val);
        if (Number.isFinite(until) && until > now) {
          gtCooldownUntil = until;
          return until - now;
        }
      }
    } catch {}
  }
  return 0;
}

async function triggerGtCooldown() {
  gtCooldownUntil = Date.now() + GT_COOLDOWN_MS;
  if (gtCacheClient) {
    try {
      await gtCacheClient.set('gt:cooldown_until', String(gtCooldownUntil), 'EX', Math.ceil(GT_COOLDOWN_MS / 1000));
    } catch {}
  }
}

async function readCachedGtResult(cacheKey) {
  const mem = resultCache.get(cacheKey);
  if (mem && Date.now() - mem.at < GT_CACHE_TTL_MS) {
    return mem.value;
  }
  if (gtCacheClient) {
    try {
      const raw = await gtCacheClient.get(`gt:cache:${cacheKey}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        resultCache.set(cacheKey, { at: Date.now(), value: parsed });
        return parsed;
      }
    } catch {}
  }
  return null;
}

async function writeCachedGtResult(cacheKey, value) {
  resultCache.set(cacheKey, { at: Date.now(), value });
  if (resultCache.size > 200) {
    resultCache.clear();
  }
  if (gtCacheClient) {
    try {
      await gtCacheClient.set(`gt:cache:${cacheKey}`, JSON.stringify(value), 'EX', Math.ceil(GT_CACHE_TTL_MS / 1000));
    } catch {}
  }
}

function enqueueGtRequest(fn) {
  const run = gtQueuePromise.then(async () => {
    const cooldownMs = await getCooldownRemainingMs();
    if (cooldownMs > 0) {
      throw new Error(`Google Trends cooldown active (${Math.ceil(cooldownMs / 1000)}s remaining)`);
    }
    const elapsed = Date.now() - gtLastRequestAt;
    if (elapsed < MIN_GT_GAP_MS) {
      await new Promise((r) => setTimeout(r, MIN_GT_GAP_MS - elapsed));
    }
    gtLastRequestAt = Date.now();
    return fn();
  });
  gtQueuePromise = run.catch(() => {});
  return run;
}

function resolveCountryCode(country) {
  if (!country) return undefined;
  const trimmed = String(country).trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const code = countries.getAlpha2Code(trimmed, 'en');
  if (!code) {
    throw new Error(`Could not resolve country "${country}" to an ISO country code`);
  }
  return code;
}

function round(num) {
  return Math.round(num * 100) / 100;
}

function stripJsonPrefix(text) {
  const idx = text.indexOf('{');
  if (idx === -1) {
    throw new Error(`Google Trends returned non-JSON response (${text.slice(0, 80).replace(/\s+/g, ' ')})`);
  }
  return JSON.parse(text.slice(idx));
}

async function getGoogleTrendsCookie(geo, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCookie && now - cachedCookieAt < 10 * 60_000) {
    return cachedCookie;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`https://trends.google.com/trends/?geo=${encodeURIComponent(geo || 'IN')}`, {
      headers: { 'User-Agent': GT_UA },
      signal: controller.signal,
    });
    const rawCookie = res.headers.get('set-cookie') || '';
    const nid = rawCookie.split(';')[0];
    if (nid) {
      cachedCookie = nid;
      cachedCookieAt = now;
    }
    return cachedCookie || '';
  } finally {
    clearTimeout(timer);
  }
}

async function gtFetchJson(url, geo, timeoutMs = 15000) {
  return enqueueGtRequest(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 2000));
      }
      const cookie = await getGoogleTrendsCookie(geo, attempt > 0);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': GT_UA,
            Accept: 'application/json, text/plain, */*',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          signal: controller.signal,
        });
        const text = await res.text();
        if (res.status === 429) {
          await triggerGtCooldown();
          throw new Error('HTTP 429');
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return stripJsonPrefix(text);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('Google Trends request failed after retry');
  });
}

function formatGtTimeRange(startTime, endTime) {
  const start = startTime.toISOString().slice(0, 10);
  const end = endTime.toISOString().slice(0, 10);
  return `${start} ${end}`;
}

async function fetchExploreWidgets(trendLabel, geo, startTime, endTime, category = 0, timeoutMs = 15000) {
  const timeRange = formatGtTimeRange(startTime, endTime);
  const cacheKey = `${trendLabel}|${geo || ''}|${timeRange}|${category || 0}`;
  const cached = exploreCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) {
    return cached.widgets;
  }

  const reqPayload = {
    comparisonItem: [
      {
        keyword: trendLabel,
        geo: geo || '',
        time: timeRange,
      },
    ],
    category: category || 0,
    property: '',
  };
  const url = `https://trends.google.com/trends/api/explore?hl=en-US&tz=-330&req=${encodeURIComponent(JSON.stringify(reqPayload))}`;
  const data = await gtFetchJson(url, geo, timeoutMs);
  const widgets = Array.isArray(data?.widgets) ? data.widgets : [];
  exploreCache.set(cacheKey, { at: Date.now(), widgets });
  return widgets;
}

async function getGoogleTrendScore(trendLabel, country, options = {}) {
  if (!trendLabel || typeof trendLabel !== 'string') {
    throw new Error('trendLabel is required and must be a string');
  }

  const queryLabel = normalizeGtQuery(trendLabel) || trendLabel.trim();
  const geo = resolveCountryCode(country);
  const endTime = options.endTime ? new Date(options.endTime) : new Date();
  const startTime = options.startTime
    ? new Date(options.startTime)
    : new Date(new Date(endTime).setMonth(endTime.getMonth() - 12));
  const timeoutMs = options.timeoutMs || 15000;
  const cacheKey = `score:${queryLabel.toLowerCase()}:${geo || 'WORLDWIDE'}:${options.category || 0}`;

  const cached = await readCachedGtResult(cacheKey);
  if (cached) {
    return { ...cached, trendLabel };
  }

  let timelineData = [];
  try {
    const widgets = await fetchExploreWidgets(queryLabel, geo, startTime, endTime, options.category, timeoutMs);
    const tsWidget = widgets.find((w) => w.id === 'TIMESERIES');
    if (tsWidget?.token && tsWidget?.request) {
      const mlUrl = `https://trends.google.com/trends/api/widgetdata/multiline?hl=en-US&tz=-330&req=${encodeURIComponent(
        JSON.stringify(tsWidget.request)
      )}&token=${encodeURIComponent(tsWidget.token)}`;
      const parsed = await gtFetchJson(mlUrl, geo, timeoutMs);
      timelineData = parsed?.default?.timelineData || [];
    }
  } catch (err) {
    throw new Error(`Google Trends request failed for "${trendLabel}" (${geo || 'WORLDWIDE'}): ${err.message}`);
  }

  const values = timelineData.map((point) => Number((point.value && point.value[0]) || 0));
  const timeline = timelineData.map((point) => ({
    date: point.formattedAxisTime,
    timestamp: Number(point.time) * 1000,
    value: Number((point.value && point.value[0]) || 0),
  }));

  const score = values.length
    ? {
        average: round(values.reduce((a, b) => a + b, 0) / values.length),
        latest: values[values.length - 1],
        max: Math.max(...values),
        min: Math.min(...values),
      }
    : { average: 0, latest: 0, max: 0, min: 0 };

  const result = {
    trendLabel,
    country: { input: country || null, geo: geo || 'WORLDWIDE' },
    range: { start: startTime.toISOString().slice(0, 10), end: endTime.toISOString().slice(0, 10) },
    score,
    timeline,
    fetchedAt: new Date().toISOString(),
  };
  await writeCachedGtResult(cacheKey, result);
  return result;
}

async function getGoogleTrendRegionScore(trendLabel, country, options = {}) {
  if (!trendLabel || typeof trendLabel !== 'string') {
    throw new Error('trendLabel is required and must be a string');
  }

  const queryLabel = normalizeGtQuery(trendLabel) || trendLabel.trim();
  const geo = resolveCountryCode(country);
  const endTime = options.endTime ? new Date(options.endTime) : new Date();
  const startTime = options.startTime
    ? new Date(options.startTime)
    : new Date(new Date(endTime).setMonth(endTime.getMonth() - 12));
  const resolution = options.resolution || 'REGION';
  const timeoutMs = options.timeoutMs || 15000;
  const cacheKey = `region:${queryLabel.toLowerCase()}:${geo || 'WORLDWIDE'}:${resolution}`;

  const cached = await readCachedGtResult(cacheKey);
  if (cached) {
    return { ...cached, trendLabel };
  }

  let geoMapData = [];
  try {
    const widgets = await fetchExploreWidgets(queryLabel, geo, startTime, endTime, options.category, timeoutMs);
    const geoWidget = widgets.find((w) => w.id === 'GEO_MAP' || String(w.id || '').startsWith('GEO_MAP'));
    if (geoWidget?.token && geoWidget?.request) {
      const reqObj = { ...geoWidget.request, resolution };
      const cgUrl = `https://trends.google.com/trends/api/widgetdata/comparedgeo?hl=en-US&tz=-330&req=${encodeURIComponent(
        JSON.stringify(reqObj)
      )}&token=${encodeURIComponent(geoWidget.token)}`;
      const parsed = await gtFetchJson(cgUrl, geo, timeoutMs);
      geoMapData = parsed?.default?.geoMapData || [];
    }
  } catch (err) {
    throw new Error(`Google Trends region request failed for "${trendLabel}" (${geo || 'WORLDWIDE'}): ${err.message}`);
  }

  const regions = geoMapData
    .map((r) => ({
      region: r.geoName,
      geoCode: r.geoCode,
      value: Number((r.value && r.value[0]) || 0),
    }))
    .sort((a, b) => b.value - a.value);

  const result = {
    trendLabel,
    country: { input: country || null, geo: geo || 'WORLDWIDE' },
    resolution,
    range: { start: startTime.toISOString().slice(0, 10), end: endTime.toISOString().slice(0, 10) },
    regions,
    fetchedAt: new Date().toISOString(),
  };
  await writeCachedGtResult(cacheKey, result);
  return result;
}

module.exports = { getGoogleTrendScore, getGoogleTrendRegionScore, resolveCountryCode, setCacheClient };

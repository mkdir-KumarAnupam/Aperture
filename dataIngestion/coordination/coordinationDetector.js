const crypto = require("crypto");

/**
 * Deterministic Bot & Coordinated Campaign Detection engine.
 *
 * Computes five structural signals using zero LLM API calls:
 *  1. Normalized copy-paste / toolkit / giveaway script clusters
 *  2. Synchronized posting burst concentration
 *  3. Cross-trend unverified amplifier pack co-occurrence
 *  4. Author footprint anomalies (digit-tail, empty bio, low-follower multi-posters, young accounts)
 *  5. Composite weighted Coordination Score (0-100) + Authenticity Label
 */

const GIVEAWAY_CUE_RE =
  /\b(win|giveaway|contest|prize|participate|lucky\s*winner|voucher|reward|unboxing|contestalert|vivo\w*|oneplus|realme|iqoo|poco|redmi|samsung|iphone)\b|#win[a-z0-9_]+|^\s*(?:@_+\s+)?[a-d][).:\s]/i;

const DIGIT_TAIL_HANDLE_RE = /[0-9]{4,}$/;
const MULTI_URL_RE = /https?:\/\/\S+|t\.co\/\S+|www\.\S+/gi;
const KNOWN_SYSTEM_BOT_RE = /^(?:automoderator|auto[_-]?mod|welcome[_-]?bot(?:[_-]?neo)?|remindmebot|tweetposter|savevideo|savevideobot|videodownloadbot|reddit[_-]?mod(?:bot)?|sub[_-]?mod|mod[_-]?bot|anti[_-]?evil[_-]?operations|bot[_-]?sentinel)$/i;

function isKnownSystemBot(handle) {
  const normalized = String(handle || "").replace(/^@+/, "").trim();
  return KNOWN_SYSTEM_BOT_RE.test(normalized);
}
const MENTION_RE = /(^|\s)@[a-z0-9_]{1,30}\b/gi;
const RT_PREFIX_RE = /^rt\s+@?[a-z0-9_]+\s*:\s*/i;
const PUNCT_EDGE_RE = /^[\s\-:|.,;!?'"`~]+|[\s\-:|.,;!?'"`~]+$/g;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'");
}

/**
 * Canonicalize post copy for campaign script clustering without mutating raw text.
 * Strips RT prefixes, URLs, normalizes @mentions into a placeholder token, collapses
 * whitespace, and lowercases Latin characters while preserving Indic/Unicode scripts.
 */
function normalizeScriptCopy(rawText) {
  if (typeof rawText !== "string") {
    return "";
  }

  let cleaned = decodeHtmlEntities(rawText)
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(RT_PREFIX_RE, "")
    .replace(MULTI_URL_RE, " ")
    .replace(MENTION_RE, "$1@_")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(PUNCT_EDGE_RE, "");

  return cleaned;
}

/**
 * Generate deterministic SHA-256 prefix (24 hex chars) for normalized campaign script copy.
 * Returns null when the substantive body (excluding @mentions and hashtags) is too short
 * to avoid false clustering on generic 1-word hashtag replies.
 */
function normalizeScriptFingerprint(rawText) {
  const canonical = normalizeScriptCopy(rawText);
  if (!canonical) {
    return null;
  }

  const substantive = canonical
    .replace(/@_/g, " ")
    .replace(/#[^\s#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Require enough non-hashtag, non-mention body text OR strong structured template length
  if (substantive.length < 18 && canonical.length < 36) {
    return null;
  }

  return crypto
    .createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function classifyScriptCluster(sampleText, uniqueAuthors) {
  if (GIVEAWAY_CUE_RE.test(sampleText)) {
    return "giveaway_contest";
  }
  const normalizedLen = normalizeScriptCopy(sampleText).length;
  if (normalizedLen >= 90 || uniqueAuthors >= 8) {
    return "toolkit_script";
  }
  return "slogan_amplification";
}

/**
 * Group events by normalized script fingerprint across >= 3 distinct authors.
 */
function computeScriptClusters(events) {
  if (!Array.isArray(events) || events.length === 0) {
    return {
      score: 0,
      scriptSharePct: 0,
      clusterCount: 0,
      participatingAuthorCount: 0,
      participatingPostCount: 0,
      maxClusterAuthors: 0,
      dominantType: null,
      topScripts: [],
    };
  }

  const buckets = new Map();
  let eligibleEvents = 0;

  for (const ev of events) {
    const fp = ev.script_fingerprint || normalizeScriptFingerprint(ev.content_text);
    const authorKey = ev.author_id ? String(ev.author_id) : ev.handle ? `@${ev.handle}` : null;
    if (ev.content_text && String(ev.content_text).trim().length > 0) {
      eligibleEvents += 1;
    }
    if (!fp || !authorKey) {
      continue;
    }

    let bucket = buckets.get(fp);
    if (!bucket) {
      bucket = {
        fingerprint: fp,
        sampleText: String(ev.content_text || "").trim(),
        authors: new Set(),
        handles: new Set(),
        postCount: 0,
        platforms: new Set(),
      };
      buckets.set(fp, bucket);
    }

    bucket.postCount += 1;
    bucket.authors.add(authorKey);
    if (ev.handle) {
      bucket.handles.add(String(ev.handle).replace(/^@/, ""));
    }
    if (ev.platform) {
      bucket.platforms.add(ev.platform);
    }
    const candidateText = String(ev.content_text || "").trim();
    if (candidateText.length > bucket.sampleText.length && bucket.sampleText.length < 180) {
      bucket.sampleText = candidateText;
    }
  }

  const detected = [];
  const participatingAuthors = new Set();
  let participatingPosts = 0;

  for (const bucket of buckets.values()) {
    const uniqueAuthors = bucket.authors.size;
    if (uniqueAuthors < 3) {
      continue;
    }

    const classification = classifyScriptCluster(bucket.sampleText, uniqueAuthors);
    // For short slogans (< 55 chars canonical), require >= 4 distinct authors
    if (classification === "slogan_amplification" && normalizeScriptCopy(bucket.sampleText).length < 55 && uniqueAuthors < 4) {
      continue;
    }

    for (const a of bucket.authors) {
      participatingAuthors.add(a);
    }
    participatingPosts += bucket.postCount;

    detected.push({
      fingerprint: bucket.fingerprint,
      classification,
      sampleText: bucket.sampleText.slice(0, 260),
      uniqueAuthors,
      postCount: bucket.postCount,
      platforms: Array.from(bucket.platforms),
      sampleHandles: Array.from(bucket.handles).slice(0, 6),
    });
  }

  detected.sort((a, b) => b.uniqueAuthors - a.uniqueAuthors || b.postCount - a.postCount);

  if (detected.length === 0) {
    return {
      score: 0,
      scriptSharePct: 0,
      clusterCount: 0,
      participatingAuthorCount: 0,
      participatingPostCount: 0,
      maxClusterAuthors: 0,
      dominantType: null,
      topScripts: [],
    };
  }

  const maxClusterAuthors = detected[0].uniqueAuthors;
  const scriptSharePct = round1((participatingPosts / Math.max(1, eligibleEvents)) * 100);
  const authorBreadth = Math.min(1, maxClusterAuthors / 15);
  const shareIntensity = Math.min(1, scriptSharePct / 35);
  const clusterCountBoost = Math.min(1, detected.length / 3) * 15;
  const score = clamp(Math.round(shareIntensity * 55 + authorBreadth * 30 + clusterCountBoost), 0, 100);

  return {
    score,
    scriptSharePct,
    clusterCount: detected.length,
    participatingAuthorCount: participatingAuthors.size,
    participatingPostCount: participatingPosts,
    maxClusterAuthors,
    dominantType: detected[0].classification,
    topScripts: detected.slice(0, 5),
  };
}

/**
 * Evaluate synchronized 5-minute / 15-minute posting burst concentration from published_at.
 * Normalizes for total active time span so fresh 10-minute scrapes aren't false-flagged.
 */
function computeBurstScore(events) {
  const dated = [];
  for (const ev of events || []) {
    if (!ev.published_at) continue;
    const ms = new Date(ev.published_at).getTime();
    if (!Number.isFinite(ms)) continue;
    dated.push({
      ms,
      authorKey: ev.author_id ? String(ev.author_id) : ev.handle || null,
    });
  }

  if (dated.length < 10) {
    return {
      score: 0,
      timestampedCount: dated.length,
      peak15MinSharePct: 0,
      peak5MinUniqueAuthors: 0,
      spanMinutes: 0,
      peakBurstWindow: null,
    };
  }

  dated.sort((a, b) => a.ms - b.ms);
  const minMs = dated[0].ms;
  const maxMs = dated[dated.length - 1].ms;
  const spanMinutes = Math.max(5, Math.round((maxMs - minMs) / 60_000));

  const BUCKET_MS = 5 * 60_000;
  const buckets = new Map();
  for (const item of dated) {
    const key = Math.floor(item.ms / BUCKET_MS) * BUCKET_MS;
    let b = buckets.get(key);
    if (!b) {
      b = { key, count: 0, authors: new Set() };
      buckets.set(key, b);
    }
    b.count += 1;
    if (item.authorKey) {
      b.authors.add(item.authorKey);
    }
  }

  let peak5Bucket = null;
  for (const b of buckets.values()) {
    if (!peak5Bucket || b.authors.size > peak5Bucket.authors.size || (b.authors.size === peak5Bucket.authors.size && b.count > peak5Bucket.count)) {
      peak5Bucket = b;
    }
  }

  // Sliding 15-minute window across sorted 5-min bucket keys
  const sortedKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  let best15 = { startMs: sortedKeys[0], endMs: sortedKeys[0] + 15 * 60_000, count: 0, authors: new Set() };
  for (const startKey of sortedKeys) {
    let winCount = 0;
    const winAuthors = new Set();
    for (let offset = 0; offset < 3; offset += 1) {
      const b = buckets.get(startKey + offset * BUCKET_MS);
      if (b) {
        winCount += b.count;
        for (const a of b.authors) winAuthors.add(a);
      }
    }
    if (winCount > best15.count || (winCount === best15.count && winAuthors.size > best15.authors.size)) {
      best15 = {
        startMs: startKey,
        endMs: startKey + 3 * BUCKET_MS,
        count: winCount,
        authors: winAuthors,
      };
    }
  }

  const peak15MinSharePct = round1((best15.count / dated.length) * 100);
  const peak5MinUniqueAuthors = peak5Bucket ? peak5Bucket.authors.size : 0;

  const expectedUniform15Pct = Math.min(100, (15 / Math.max(15, spanMinutes)) * 100);
  const denominator = Math.max(15, 100 - expectedUniform15Pct);
  const excessBurstRatio = spanMinutes >= 25
    ? clamp((peak15MinSharePct - expectedUniform15Pct) / denominator, 0, 1)
    : 0;

  const velocitySurge = clamp((peak5MinUniqueAuthors - 4) / 14, 0, 1);
  const score = clamp(Math.round(excessBurstRatio * 65 + velocitySurge * 35), 0, 100);

  return {
    score,
    timestampedCount: dated.length,
    peak15MinSharePct,
    peak5MinUniqueAuthors,
    spanMinutes,
    peakBurstWindow: {
      windowStart: new Date(best15.startMs).toISOString(),
      windowEnd: new Date(best15.endMs).toISOString(),
      postCount: best15.count,
      uniqueAuthors: best15.authors.size,
      sharePct: peak15MinSharePct,
    },
  };
}

/**
 * Evaluate account-level footprint anomalies cleanly without over-penalizing missing data.
 */
function computeAccountAnomalies(authors, events) {
  if (!Array.isArray(authors) || authors.length === 0) {
    return {
      score: 0,
      authorCount: 0,
      digitTailRatePct: 0,
      emptyBioRatePct: 0,
      lowFollowerRatePct: 0,
      youngAccountRatePct: null,
      multiPostSpamRatePct: 0,
      suspiciousAuthorPct: 0,
      authorEvaluations: [],
    };
  }

  const postsPerAuthor = new Map();
  for (const ev of events || []) {
    if (!ev.author_id) continue;
    const id = String(ev.author_id);
    postsPerAuthor.set(id, (postsPerAuthor.get(id) || 0) + 1);
  }

  const nowMs = Date.now();
  const YOUNG_ACCOUNT_MS = 90 * 24 * 60 * 60 * 1000;

  let digitTailCount = 0;
  let handleCount = 0;
  let emptyBioCount = 0;
  let xOrProfileCount = 0;
  let lowFollowerCount = 0;
  let followerKnownCount = 0;
  let youngAccountCount = 0;
  let createdKnownCount = 0;
  let multiPostLowReachCount = 0;
  let suspiciousAuthors = 0;
  let evaluatedAuthors = 0;
  const authorEvaluations = [];

  for (const author of authors) {
    const id = String(author.id);
    const handle = String(author.handle || "").replace(/^@/, "").trim();
    if (isKnownSystemBot(handle)) continue;
    evaluatedAuthors += 1;
    const bio = author.bio ? String(author.bio).trim() : "";
    const followers = author.follower_count !== null && author.follower_count !== undefined
      ? Number(author.follower_count)
      : null;
    const verified = Boolean(author.verified);
    const postsInTrend = postsPerAuthor.get(id) || 1;

    const hasDigitTail = Boolean(handle) && DIGIT_TAIL_HANDLE_RE.test(handle);
    const hasEmptyBio = !verified && bio.length === 0 && author.platform === "x";
    const isLowFollower = !verified && followers !== null && followers < 50;
    const isMultiPostLowReach = !verified && postsInTrend >= 3 && (followers === null || followers < 250);

    let isYoungAccount = false;
    if (author.account_created_at) {
      const createdMs = new Date(author.account_created_at).getTime();
      if (Number.isFinite(createdMs)) {
        createdKnownCount += 1;
        if (nowMs - createdMs <= YOUNG_ACCOUNT_MS && !verified && (followers === null || followers < 500)) {
          isYoungAccount = true;
          youngAccountCount += 1;
        }
      }
    }

    if (handle) {
      handleCount += 1;
      if (hasDigitTail) digitTailCount += 1;
    }
    if (author.platform === "x") {
      xOrProfileCount += 1;
      if (hasEmptyBio) emptyBioCount += 1;
    }
    if (followers !== null) {
      followerKnownCount += 1;
      if (isLowFollower) lowFollowerCount += 1;
    }
    if (isMultiPostLowReach) {
      multiPostLowReachCount += 1;
    }

    // Individual author bot-likelihood heuristic (0-100)
    let botLikelihood = 0;
    if (hasDigitTail && !verified) botLikelihood += followers !== null && followers < 250 ? 28 : 16;
    if (hasEmptyBio && !verified) botLikelihood += 18;
    if (isLowFollower) botLikelihood += 22;
    if (isMultiPostLowReach) botLikelihood += 26;
    if (isYoungAccount) botLikelihood += 24;
    if (verified && (followers === null || followers >= 1000)) botLikelihood = Math.min(botLikelihood, 10);
    botLikelihood = clamp(Math.round(botLikelihood), 0, 100);

    if (botLikelihood >= 45 || isMultiPostLowReach) {
      suspiciousAuthors += 1;
    }

    authorEvaluations.push({
      id,
      botLikelihood,
      flags: {
        digitTail: hasDigitTail,
        emptyBio: hasEmptyBio,
        lowFollower: isLowFollower,
        multiPostLowReach: isMultiPostLowReach,
        youngAccount: isYoungAccount,
      },
    });
  }

  const digitTailRatePct = handleCount > 0 ? round1((digitTailCount / handleCount) * 100) : 0;
  const emptyBioRatePct = xOrProfileCount > 0 ? round1((emptyBioCount / xOrProfileCount) * 100) : 0;
  const lowFollowerRatePct = followerKnownCount >= 5 ? round1((lowFollowerCount / followerKnownCount) * 100) : 0;
  const youngAccountRatePct = createdKnownCount >= 5 ? round1((youngAccountCount / createdKnownCount) * 100) : null;
  const evaluatedDenominator = Math.max(evaluatedAuthors, 1);
  const multiPostSpamRatePct = round1((multiPostLowReachCount / evaluatedDenominator) * 100);
  const suspiciousAuthorPct = round1((suspiciousAuthors / evaluatedDenominator) * 100);

  // Subtract baseline 15% natural digit-tail handle floor in India before scoring
  const excessDigitTail = Math.max(0, digitTailRatePct - 15);
  const excessEmptyBio = Math.max(0, emptyBioRatePct - 35);

  const score = clamp(
    Math.round(
      Math.min(1, suspiciousAuthorPct / 45) * 45 +
        Math.min(1, excessDigitTail / 35) * 20 +
        Math.min(1, lowFollowerRatePct / 50) * 15 +
        Math.min(1, multiPostSpamRatePct / 20) * 15 +
        Math.min(1, excessEmptyBio / 45) * 5,
    ),
    0,
    100,
  );

  return {
    score,
    authorCount: authors.length,
    digitTailRatePct,
    emptyBioRatePct,
    lowFollowerRatePct,
    youngAccountRatePct,
    multiPostSpamRatePct,
    suspiciousAuthorPct,
    authorEvaluations,
  };
}

/**
 * Combine the 4 structural signals into a calibrated Coordination Index (0-100),
 * Authenticity Label ('Organic' | 'Mixed' | 'Coordinated Push'), and campaign type.
 */
function scoreTrendCoordination({
  scriptStats,
  burstStats,
  crossTrendStats,
  accountStats,
  totalEvents,
  totalAuthors,
}) {
  const weighted =
    scriptStats.score * 0.42 +
    crossTrendStats.score * 0.24 +
    burstStats.score * 0.18 +
    accountStats.score * 0.16;

  let coordinationScore = round1(clamp(weighted, 0, 100));

  // Unambiguous campaign script floor: >= 10 distinct accounts pushing same copy OR >= 28% script share
  if (scriptStats.maxClusterAuthors >= 10 || (scriptStats.scriptSharePct >= 28 && scriptStats.maxClusterAuthors >= 5)) {
    coordinationScore = Math.max(coordinationScore, 64);
  } else if (scriptStats.maxClusterAuthors >= 6 || scriptStats.scriptSharePct >= 18) {
    coordinationScore = Math.max(coordinationScore, 42);
  }

  // Tiny-sample safety cap so 2-3 tweets aren't falsely branded as a coordinated push
  if (totalEvents < 8 || totalAuthors < 5) {
    coordinationScore = Math.min(coordinationScore, 26);
  }

  let authenticityLabel = "Organic";
  if (coordinationScore >= 60) {
    authenticityLabel = "Coordinated Push";
  } else if (coordinationScore >= 28) {
    authenticityLabel = "Mixed";
  }

  let campaignType = "organic";
  if (authenticityLabel !== "Organic") {
    if (scriptStats.dominantType === "giveaway_contest" && scriptStats.score >= 30) {
      campaignType = "giveaway_contest";
    } else if (scriptStats.score >= 35) {
      campaignType = "script_amplification";
    } else if (crossTrendStats.score >= 45 && crossTrendStats.score >= burstStats.score) {
      campaignType = "cross_trend_ring";
    } else if (burstStats.score >= 55) {
      campaignType = "burst_push";
    } else {
      campaignType = "mixed_campaign";
    }
  }

  const coverageSample = clamp(totalEvents / 45, 0.15, 0.7);
  const authorSample = clamp(totalAuthors / 30, 0.1, 0.3);
  const confidence = round2(clamp(coverageSample + authorSample, 0.15, 0.99));

  return {
    coordinationScore,
    authenticityLabel,
    campaignType,
    confidence,
  };
}

/**
 * Query co-appearance of unverified (<25k followers) authors across >= 3 trends,
 * prioritizing accounts that share multiple trends with peers from this trend.
 */
async function computeCrossTrendRings(pgPool, trendId, authorIds) {
  if (!pgPool || !trendId || !Array.isArray(authorIds) || authorIds.length === 0) {
    return {
      score: 0,
      crossTrendActorPct: 0,
      ringCount: 0,
      amplifierRings: [],
    };
  }

  const { rows } = await pgPool.query(
    `
    WITH target_authors AS (
      SELECT UNNEST($2::uuid[]) AS author_id
    ),
    candidate_cooccurrence AS (
      SELECT
        e.author_id,
        a.handle,
        a.platform,
        a.follower_count,
        COALESCE(a.verified, false) AS verified,
        a.bio,
        COUNT(DISTINCT te.trend_id)::int AS trend_count,
        ARRAY_AGG(DISTINCT t.canonical_label) FILTER (WHERE t.id <> $1::uuid) AS other_trends
      FROM target_authors ta
      JOIN authors a ON a.id = ta.author_id
      JOIN events e ON e.author_id = a.id
      JOIN trend_events te ON te.event_id = e.id
      JOIN trends t ON t.id = te.trend_id
      WHERE COALESCE(a.verified, false) = false
        AND COALESCE(a.follower_count, 0) < 25000
        AND LOWER(REGEXP_REPLACE(COALESCE(a.handle, ''), '^@+', '')) NOT IN (
          'automoderator', 'auto_mod', 'auto-mod', 'welcome-bot-neo', 'welcomebot',
          'remindmebot', 'tweetposter', 'savevideo', 'savevideobot', 'videodownloadbot'
        )
      GROUP BY e.author_id, a.handle, a.platform, a.follower_count, a.verified, a.bio
      HAVING COUNT(DISTINCT te.trend_id) >= 3
    )
    SELECT
      author_id,
      handle,
      platform,
      follower_count,
      bio,
      trend_count,
      other_trends[1:5] AS sample_trends
    FROM candidate_cooccurrence
    ORDER BY trend_count DESC, COALESCE(follower_count, 0) ASC
    LIMIT 25
    `,
    [trendId, authorIds],
  );

  // Measure how many non-verified cross-trend repeaters belong to this trend
  const ringAccounts = rows.filter((r) => {
    const handle = String(r.handle || "");
    if (isKnownSystemBot(handle)) return false;
    const emptyBio = !r.bio || String(r.bio).trim().length === 0;
    const lowReach = r.follower_count === null || Number(r.follower_count) < 2500;
    const digitTail = DIGIT_TAIL_HANDLE_RE.test(handle);
    return Number(r.trend_count) >= 4 || lowReach || digitTail || emptyBio;
  });

  if (ringAccounts.length < 2) {
    return {
      score: 0,
      crossTrendActorPct: 0,
      ringCount: 0,
      amplifierRings: [],
    };
  }

  const crossTrendActorPct = round1((ringAccounts.length / Math.max(1, authorIds.length)) * 100);
  const score = clamp(
    Math.round(
      Math.min(1, crossTrendActorPct / 20) * 65 + Math.min(1, ringAccounts.length / 8) * 35,
    ),
    0,
    100,
  );

  return {
    score,
    crossTrendActorPct,
    ringCount: ringAccounts.length,
    amplifierRings: ringAccounts.slice(0, 10).map((r) => ({
      authorId: String(r.author_id),
      handle: r.handle || "unknown",
      platform: r.platform || "x",
      coTrendCount: Number(r.trend_count),
      followers: r.follower_count === null ? null : Number(r.follower_count),
      digitTail: DIGIT_TAIL_HANDLE_RE.test(String(r.handle || "")),
      emptyBio: !r.bio || String(r.bio).trim().length === 0,
      sampleTrends: Array.isArray(r.sample_trends) ? r.sample_trends : [],
    })),
  };
}

/**
 * Full per-trend analysis & atomic DB persistence (events.script_fingerprint,
 * authors.bot_likelihood, and trend_coordination_snapshots).
 */
async function analyzeAndStoreTrendCoordination(pgPool, trendId) {
  const { rows: eventRows } = await pgPool.query(
    `
    SELECT DISTINCT ON (e.id)
      e.id,
      e.platform,
      e.author_id,
      e.published_at,
      e.content_text,
      e.script_fingerprint,
      a.handle
    FROM trend_events te
    JOIN events e ON e.id = te.event_id
    LEFT JOIN authors a ON a.id = e.author_id
    WHERE te.trend_id = $1::uuid
    ORDER BY e.id, e.published_at DESC NULLS LAST
    `,
    [trendId],
  );

  if (eventRows.length === 0) {
    return null;
  }

  // Fill missing script_fingerprint values deterministically in bulk
  const toFingerprint = [];
  for (const ev of eventRows) {
    if (!ev.script_fingerprint && ev.content_text) {
      const fp = normalizeScriptFingerprint(ev.content_text);
      if (fp) {
        ev.script_fingerprint = fp;
        toFingerprint.push({ id: ev.id, fp });
      }
    }
  }

  if (toFingerprint.length > 0) {
    await pgPool.query(
      `
      UPDATE events AS e
      SET script_fingerprint = u.fp
      FROM UNNEST($1::uuid[], $2::text[]) AS u(id, fp)
      WHERE e.id = u.id
        AND e.script_fingerprint IS DISTINCT FROM u.fp
      `,
      [toFingerprint.map((x) => x.id), toFingerprint.map((x) => x.fp)],
    );
  }

  const authorIds = Array.from(
    new Set(eventRows.map((ev) => ev.author_id).filter(Boolean).map(String)),
  );

  let authorRows = [];
  if (authorIds.length > 0) {
    const res = await pgPool.query(
      `
      SELECT id, platform, handle, bio, follower_count, verified, account_created_at
      FROM authors
      WHERE id = ANY($1::uuid[])
      `,
      [authorIds],
    );
    authorRows = res.rows;
  }

  const [scriptStats, burstStats, accountStats, crossTrendStats] = await Promise.all([
    Promise.resolve(computeScriptClusters(eventRows)),
    Promise.resolve(computeBurstScore(eventRows)),
    Promise.resolve(computeAccountAnomalies(authorRows, eventRows)),
    computeCrossTrendRings(pgPool, trendId, authorIds),
  ]);

  // Update per-author bot_likelihood only when meaningfully evaluated (>= 20 or flags updated)
  if (accountStats.authorEvaluations.length > 0) {
    const evals = accountStats.authorEvaluations;
    await pgPool.query(
      `
      UPDATE authors AS a
      SET
        bot_likelihood = GREATEST(COALESCE(a.bot_likelihood, 0), u.score),
        coordination_flags = u.flags::jsonb
      FROM UNNEST($1::uuid[], $2::numeric[], $3::text[]) AS u(id, score, flags)
      WHERE a.id = u.id
        AND (
          a.bot_likelihood IS NULL
          OR u.score > a.bot_likelihood
          OR a.coordination_flags IS NULL
        )
      `,
      [
        evals.map((e) => e.id),
        evals.map((e) => e.botLikelihood),
        evals.map((e) => JSON.stringify(e.flags)),
      ],
    );
  }

  const composite = scoreTrendCoordination({
    scriptStats,
    burstStats,
    crossTrendStats,
    accountStats,
    totalEvents: eventRows.length,
    totalAuthors: authorIds.length,
  });

  const signals = {
    scriptClusterScore: scriptStats.score,
    burstScore: burstStats.score,
    crossTrendRingScore: crossTrendStats.score,
    accountAnomalyScore: accountStats.score,
    scriptSharePct: scriptStats.scriptSharePct,
    scriptClusterCount: scriptStats.clusterCount,
    maxClusterAuthors: scriptStats.maxClusterAuthors,
    peakBurstSharePct: burstStats.peak15MinSharePct,
    peak5MinUniqueAuthors: burstStats.peak5MinUniqueAuthors,
    spanMinutes: burstStats.spanMinutes,
    crossTrendActorPct: crossTrendStats.crossTrendActorPct,
    ringCount: crossTrendStats.ringCount,
    digitTailRatePct: accountStats.digitTailRatePct,
    emptyBioRatePct: accountStats.emptyBioRatePct,
    lowFollowerRatePct: accountStats.lowFollowerRatePct,
    youngAccountRatePct: accountStats.youngAccountRatePct,
    multiPostSpamRatePct: accountStats.multiPostSpamRatePct,
    suspiciousAuthorPct: accountStats.suspiciousAuthorPct,
  };

  const evidence = {
    topScripts: scriptStats.topScripts,
    amplifierRings: crossTrendStats.amplifierRings,
    peakBurstWindow: burstStats.peakBurstWindow,
  };

  await pgPool.query(
    `
    INSERT INTO trend_coordination_snapshots (
      trend_id,
      coordination_score,
      authenticity_label,
      campaign_type,
      confidence,
      signals,
      evidence,
      analyzed_event_count,
      analyzed_author_count,
      analyzed_at,
      updated_at
    )
    VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, NOW(), NOW())
    ON CONFLICT (trend_id) DO UPDATE SET
      coordination_score = EXCLUDED.coordination_score,
      authenticity_label = EXCLUDED.authenticity_label,
      campaign_type = EXCLUDED.campaign_type,
      confidence = EXCLUDED.confidence,
      signals = EXCLUDED.signals,
      evidence = EXCLUDED.evidence,
      analyzed_event_count = EXCLUDED.analyzed_event_count,
      analyzed_author_count = EXCLUDED.analyzed_author_count,
      analyzed_at = NOW(),
      updated_at = NOW()
    `,
    [
      trendId,
      composite.coordinationScore,
      composite.authenticityLabel,
      composite.campaignType,
      composite.confidence,
      JSON.stringify(signals),
      JSON.stringify(evidence),
      eventRows.length,
      authorIds.length,
    ],
  );

  return {
    trendId,
    ...composite,
    analyzedEventCount: eventRows.length,
    analyzedAuthorCount: authorIds.length,
    signals,
    evidence,
  };
}

/**
 * Aggregate member trends' coordination metrics up into narrative_pool_coordination.
 */
async function refreshNarrativePoolCoordination(pgPool, poolId) {
  const { rows } = await pgPool.query(
    `
    SELECT DISTINCT
      t.id AS trend_id,
      t.canonical_label AS trend_label,
      COALESCE(tcs.coordination_score, 0) AS coordination_score,
      COALESCE(tcs.authenticity_label, 'Organic') AS authenticity_label,
      COALESCE(tcs.campaign_type, 'organic') AS campaign_type,
      COALESCE(tcs.confidence, 0) AS confidence,
      COALESCE(tcs.analyzed_event_count, 0) AS analyzed_event_count,
      tcs.signals,
      tcs.evidence
    FROM narrative_pool_memberships npm
    JOIN narrative_trend_links ntl ON ntl.narrative_id = npm.narrative_id
    JOIN trends t ON t.id = ntl.trend_id
    LEFT JOIN trend_coordination_snapshots tcs ON tcs.trend_id = t.id
    WHERE npm.pool_id = $1::uuid
      AND npm.is_active = TRUE
    `,
    [poolId],
  );

  if (rows.length === 0) {
    return null;
  }

  let weightedSum = 0;
  let totalWeight = 0;
  let maxScore = 0;
  let flaggedTrendCount = 0;
  let topType = "organic";
  let topTypeScore = 0;
  const mergedScripts = [];
  const seenScriptFp = new Set();
  const mergedRings = new Map();
  const flaggedTrends = [];

  for (const row of rows) {
    const score = Number(row.coordination_score || 0);
    const weight = Math.max(10, Number(row.analyzed_event_count || 10));
    weightedSum += score * weight;
    totalWeight += weight;
    if (score > maxScore) maxScore = score;
    if (score >= 28) {
      flaggedTrendCount += 1;
      flaggedTrends.push({
        trendId: String(row.trend_id),
        trendLabel: row.trend_label,
        coordinationScore: round1(score),
        authenticityLabel: row.authenticity_label,
        campaignType: row.campaign_type,
      });
    }
    if (score > topTypeScore && row.campaign_type && row.campaign_type !== "organic") {
      topTypeScore = score;
      topType = row.campaign_type;
    }

    const scripts = row.evidence?.topScripts || [];
    for (const s of scripts) {
      if (!s?.fingerprint || seenScriptFp.has(s.fingerprint)) continue;
      seenScriptFp.add(s.fingerprint);
      mergedScripts.push({ ...s, trendLabel: row.trend_label });
    }

    const rings = row.evidence?.amplifierRings || [];
    for (const ring of rings) {
      if (!ring?.handle) continue;
      const existing = mergedRings.get(ring.handle);
      if (!existing || Number(ring.coTrendCount) > existing.coTrendCount) {
        mergedRings.set(ring.handle, ring);
      }
    }
  }

  const meanScore = totalWeight > 0 ? weightedSum / totalWeight : 0;
  // Blend weighted average with peak trend signal so multi-trend packs aren't hidden by one quiet trend
  const poolScore = round1(clamp(meanScore * 0.65 + maxScore * 0.35, 0, 100));
  let authenticityLabel = "Organic";
  if (poolScore >= 60) authenticityLabel = "Coordinated Push";
  else if (poolScore >= 28) authenticityLabel = "Mixed";

  mergedScripts.sort((a, b) => (b.uniqueAuthors || 0) - (a.uniqueAuthors || 0));
  flaggedTrends.sort((a, b) => b.coordinationScore - a.coordinationScore);

  const signals = {
    weightedMeanScore: round1(meanScore),
    peakTrendScore: round1(maxScore),
    flaggedTrendCount,
    totalTrendCount: rows.length,
    scriptClusterCount: mergedScripts.length,
    ringAccountCount: mergedRings.size,
  };

  const evidence = {
    topScripts: mergedScripts.slice(0, 6),
    amplifierRings: Array.from(mergedRings.values())
      .sort((a, b) => (b.coTrendCount || 0) - (a.coTrendCount || 0))
      .slice(0, 10),
    flaggedTrends: flaggedTrends.slice(0, 8),
  };

  const confidence = round2(
    rows.reduce((acc, r) => acc + Number(r.confidence || 0), 0) / rows.length,
  );

  await pgPool.query(
    `
    INSERT INTO narrative_pool_coordination (
      pool_id,
      coordination_score,
      authenticity_label,
      campaign_type,
      confidence,
      signals,
      evidence,
      trend_count,
      flagged_trend_count,
      analyzed_at,
      updated_at
    )
    VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, NOW(), NOW())
    ON CONFLICT (pool_id) DO UPDATE SET
      coordination_score = EXCLUDED.coordination_score,
      authenticity_label = EXCLUDED.authenticity_label,
      campaign_type = EXCLUDED.campaign_type,
      confidence = EXCLUDED.confidence,
      signals = EXCLUDED.signals,
      evidence = EXCLUDED.evidence,
      trend_count = EXCLUDED.trend_count,
      flagged_trend_count = EXCLUDED.flagged_trend_count,
      analyzed_at = NOW(),
      updated_at = NOW()
    `,
    [
      poolId,
      poolScore,
      authenticityLabel,
      authenticityLabel === "Organic" ? "organic" : topType,
      confidence,
      JSON.stringify(signals),
      JSON.stringify(evidence),
      rows.length,
      flaggedTrendCount,
    ],
  );

  return {
    poolId,
    coordinationScore: poolScore,
    authenticityLabel,
    campaignType: authenticityLabel === "Organic" ? "organic" : topType,
    trendCount: rows.length,
    flaggedTrendCount,
    signals,
    evidence,
  };
}

module.exports = {
  normalizeScriptCopy,
  normalizeScriptFingerprint,
  classifyScriptCluster,
  computeScriptClusters,
  computeBurstScore,
  computeAccountAnomalies,
  computeCrossTrendRings,
  scoreTrendCoordination,
  analyzeAndStoreTrendCoordination,
  refreshNarrativePoolCoordination,
};

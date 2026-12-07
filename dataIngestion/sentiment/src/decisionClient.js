/**
 * ============================================================================
 * HYBRID DECISION CLIENT (Gemini Decision 1 + TypeSafe AI JEV SystemOne)
 * ============================================================================
 *
 * Unifies Google's calibrated Decisions API (`gemini-decision-1`, v1beta)
 * and TypeSafe AI JEV (`jev-1.13.0`) under one interface:
 *   - Supports noul (binary) and choice (categorical) calibrated decisions.
 *   - Rotates Gemini API keys across `GEMINI_DECISION_API_KEYS` / `LLM_API_KEYS`
 *     with Redis cooldown tracking on HTTP 429 rate limits.
 *   - In `'hybrid'` mode (default), routes routine batch scoring to free-tier
 *     `gemini-decision-1` first and automatically fails over to JEV when
 *     keys are exhausted, cooling, or errored.
 */

import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { TypeSafeClient, choice as jevChoice, noul as jevNoul } from '@typesafe-ai/sdk';

const DECISION_MODE = String(process.env.DECISION_MODE || 'hybrid').toLowerCase();
const GEMINI_DECISION_MODEL = process.env.GEMINI_DECISION_MODEL || 'gemini-decision-1';
const DECISION_TIMEOUT_MS = parseInt(process.env.DECISION_TIMEOUT_MS || process.env.JEV_TIMEOUT_MS || '25000', 10);
const DECISION_COOLING_S = parseInt(process.env.DECISION_COOLING_S || process.env.LLM_DEFAULT_COOLING_S || '60', 10);
const DECISION_TRANSIENT_COOLING_S = parseInt(process.env.DECISION_TRANSIENT_COOLING_S || '20', 10);
const POST_DECISION_CACHE_TTL_S = Math.max(300, parseInt(process.env.POST_DECISION_CACHE_TTL_S || '21600', 10));

const clientCache = new Map();
let decisionRrCursor = 0;

export function getGeminiDecisionKeys() {
  const raw =
    process.env.GEMINI_DECISION_API_KEYS ||
    process.env.GEMINI_API_KEYS ||
    process.env.LLM_API_KEYS ||
    process.env.GEMINI_API_KEY ||
    '';
  const seen = new Set();
  const keys = [];
  for (const part of raw.split(',')) {
    const k = part.trim().replace(/^["']|["']$/g, '');
    if (!k || /^YOUR_|^REPLACE_/i.test(k) || seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  return keys;
}

function getGenAIClient(apiKey) {
  if (!clientCache.has(apiKey)) {
    clientCache.set(apiKey, new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }));
  }
  return clientCache.get(apiKey);
}

/**
 * Normalizes criteria options so Gemini option IDs contain only safe keys
 * and never collide with positional/whitespace restrictions.
 */
function sanitizeChoiceCriteria(criteriaMap = {}) {
  const cleaned = {};
  const idLookup = {};
  for (const [rawKey, desc] of Object.entries(criteriaMap)) {
    const safeKey = String(rawKey).trim();
    if (!safeKey) continue;
    cleaned[safeKey] = String(desc || '');
    idLookup[safeKey] = safeKey;
  }
  return { cleaned, idLookup };
}

const TELEMETRY_DECISION_KEY = 'aperture:telemetry:decision';
const TELEMETRY_ALERTS_KEY = 'aperture:telemetry:alerts';

async function recordDecisionTelemetry(cacheRedis, { provider, ok = true, is429 = false, inTokens = 0, outTokens = 0, keyCount = 0, errorMsg = '' }) {
  if (!cacheRedis || typeof cacheRedis.pipeline !== 'function') return;
  try {
    const nowIso = new Date().toISOString();
    const pipe = cacheRedis.pipeline();
    const prefix = provider === 'jev-1.13.0' ? 'jev' : 'gemini';
    pipe.hincrby(TELEMETRY_DECISION_KEY, `${prefix}Calls`, 1);
    if (!ok) {
      pipe.hincrby(TELEMETRY_DECISION_KEY, is429 ? `${prefix}429s` : `${prefix}Errors`, 1);
    }
    if (inTokens > 0) pipe.hincrby(TELEMETRY_DECISION_KEY, `${prefix}TokensIn`, Math.round(inTokens));
    if (outTokens > 0) pipe.hincrby(TELEMETRY_DECISION_KEY, `${prefix}TokensOut`, Math.round(outTokens));
    const fields = {
      model: GEMINI_DECISION_MODEL,
      configuredKeys: String(keyCount),
      lastProvider: provider,
      updatedAt: nowIso,
    };
    if (!ok && errorMsg) fields.lastError = String(errorMsg).slice(0, 260);
    pipe.hset(TELEMETRY_DECISION_KEY, fields);
    pipe.expire(TELEMETRY_DECISION_KEY, 48 * 3600);

    if (!ok) {
      pipe.lpush(
        TELEMETRY_ALERTS_KEY,
        JSON.stringify({
          ts: nowIso,
          level: is429 ? 'warning' : 'error',
          source: provider,
          code: is429 ? 'DECISION_429_COOLDOWN' : 'DECISION_CALL_ERROR',
          message: String(errorMsg || 'Decision call failed').slice(0, 220),
        })
      );
      pipe.ltrim(TELEMETRY_ALERTS_KEY, 0, 79);
      pipe.expire(TELEMETRY_ALERTS_KEY, 48 * 3600);
    }
    await pipe.exec();
  } catch {
    // Non-fatal telemetry
  }
}

function parseRetryDelaySeconds(err, fallbackSeconds) {
  const msg = String(err?.message || '');
  const match = msg.match(/retry(?:\s+in|Delay)?["':\s]+(\d+(?:\.\d+)?)s/i);
  if (match) {
    return Math.min(300, Math.max(15, Math.ceil(Number(match[1])) + 2));
  }
  return fallbackSeconds;
}

/**
 * Executes a calibrated decision call against `gemini-decision-1` using round-robin
 * multi-key rotation, Redis cooldowns on 429/timeout/5xx, and fast JEV failover.
 */
export async function callGeminiDecision({ input, questions, cacheRedis, timeoutMs = DECISION_TIMEOUT_MS }) {
  const keys = getGeminiDecisionKeys();
  if (keys.length === 0) {
    throw new Error('no_gemini_decision_keys');
  }

  const startOffset = decisionRrCursor++ % keys.length;
  let lastError = null;
  let transientFailures = 0;
  const maxTransientAttempts = Math.min(2, keys.length);

  for (let step = 0; step < keys.length; step++) {
    const idx = (startOffset + step) % keys.length;
    const coolingKey = `cooling:decision:${idx}`;
    try {
      if (cacheRedis && typeof cacheRedis.get === 'function') {
        const isCooling = await cacheRedis.get(coolingKey);
        if (isCooling) continue;
      }
    } catch {
      // Ignore Redis read glitches and attempt request anyway
    }

    const ai = getGenAIClient(keys[idx]);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('gemini_decision_timeout')), timeoutMs);
      try {
        const res = await ai.decisions.create(
          {
            model: GEMINI_DECISION_MODEL,
            input,
            questions,
          },
          { signal: controller.signal }
        );
        const inTok = res.usage?.total_input_tokens ?? 0;
        const outTok = res.usage?.total_output_tokens ?? 0;
        void recordDecisionTelemetry(cacheRedis, {
          provider: 'gemini-decision-1',
          ok: true,
          inTokens: inTok,
          outTokens: outTok,
          keyCount: keys.length,
        });
        return {
          provider: 'gemini-decision-1',
          answers: res.answers || {},
          usage: {
            input_tokens: inTok,
            output_tokens: outTok,
          },
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      lastError = err;
      const status = err?.status || err?.code;
      const msg = String(err?.message || '').toLowerCase();
      const is429 = status === 429 || status === 'RESOURCE_EXHAUSTED' || msg.includes('429') || msg.includes('quota');
      if (is429) {
        const cooldownS = parseRetryDelaySeconds(err, DECISION_COOLING_S);
        void recordDecisionTelemetry(cacheRedis, {
          provider: 'gemini-decision-1',
          ok: false,
          is429: true,
          keyCount: keys.length,
          errorMsg: err?.message || 'HTTP 429 quota exceeded',
        });
        try {
          if (cacheRedis && typeof cacheRedis.set === 'function') {
            await cacheRedis.set(coolingKey, '1', 'EX', cooldownS);
          }
        } catch {
          // non-fatal
        }
        continue;
      }

      const isTimeout = err?.name === 'AbortError' || msg.includes('gemini_decision_timeout') || msg.includes('timeout') || msg.includes('aborted');
      const isServerErr = Number(status) >= 500 || isTimeout;
      if (isServerErr) {
        transientFailures += 1;
        void recordDecisionTelemetry(cacheRedis, {
          provider: 'gemini-decision-1',
          ok: false,
          keyCount: keys.length,
          errorMsg: err?.message || `HTTP ${status || 'timeout'}`,
        });
        try {
          if (cacheRedis && typeof cacheRedis.set === 'function') {
            await cacheRedis.set(coolingKey, '1', 'EX', DECISION_TRANSIENT_COOLING_S);
          }
        } catch {
          // non-fatal
        }
        if (transientFailures >= maxTransientAttempts) {
          break;
        }
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('all_gemini_decision_keys_cooling');
}

/**
 * Maps neutral Aperture batch decision specs onto Gemini Decision API `questions`.
 */
export function buildGeminiBatchQuestions(candidatePool, taxonomy, stanceTopK = 12) {
  const narrativeCriteria = {
    z_none_of_these: 'None of the provided narratives fit this discussion.',
  };
  const narTextById = new Map();
  for (const p of candidatePool) {
    if (p?.id && p?.narrative_text) {
      const pid = String(p.id).trim();
      narrativeCriteria[pid] = p.narrative_text;
      narTextById.set(pid, p.narrative_text);
    }
  }

  const cleanedNarrativeCriteria = sanitizeChoiceCriteria(narrativeCriteria).cleaned;
  const hasNarrativeChoice = Object.keys(cleanedNarrativeCriteria).length >= 2;

  const questions = {
    ...(hasNarrativeChoice
      ? {
          narrative: {
            type: 'choice',
            instructions: 'Which narrative statement or topic is the dominant discussion focusing on or reacting to?',
            criteria: cleanedNarrativeCriteria,
          },
          narrative_relevance: {
            type: 'noul',
            instructions: 'Does the discussion meaningfully participate in the selected narrative rather than incidental mentions?',
            criteria: {
              true_description: 'The batch posts materially engage with the selected narrative theme.',
              false_description: 'Only passing keyword overlap, spam, or unrelated chatter.',
            },
          },
        }
      : {}),
    sentiment: {
      type: 'choice',
      instructions: 'Overall emotional tone of the social discussion:',
      criteria: taxonomy.sentiment,
    },
  };

  const stanceTargets = candidatePool.slice(0, stanceTopK);
  for (const p of stanceTargets) {
    const pid = String(p.id).trim();
    questions[`stance_${pid}`] = {
      type: 'choice',
      instructions: `Collective public stance toward the underlying subject, policy, or outcome in: "${p.narrative_text}" (choose "oppose" when posts criticize/complain/reject the subject, "support" when praising/endorsing, "neutral" for straight news reporting, "discussing" only for open debate/questions — do NOT mark criticism as "support"):`,
      criteria: taxonomy.stance,
    };
  }
  if (candidatePool.length > stanceTargets.length || stanceTargets.length === 0) {
    questions.stance = {
      type: 'choice',
      instructions: 'Dominant public stance toward the underlying subject, policy, or outcome (choose "oppose" for criticism/complaints, "support" for praise/endorsement, "neutral" for straight news, "discussing" only for open debate/questions):',
      criteria: taxonomy.stance,
    };
  }

  for (const a of taxonomy.affect) {
    questions[`affect_${a}`] = {
      type: 'noul',
      instructions: `Is there an audible emotional tone of ${a} in this batch?`,
    };
  }

  return { questions, narTextById };
}

/**
 * Normalizes Gemini `choice` (which returns narrative UUID or `z_none_of_these`)
 * into the same shape consumed by `sentimentWorker.js` downstream logic.
 */
function normalizeGeminiBatchResponse(rawRes, narTextById) {
  const answers = { ...(rawRes.answers || {}) };
  const narAns = answers.narrative;
  if (narAns?.type === 'choice' || narAns?.choice) {
    const chosenKey = narAns.choice;
    const mappedText =
      chosenKey === 'z_none_of_these'
        ? 'none_of_these'
        : narTextById.get(chosenKey) || chosenKey;
    answers.narrative = {
      ...narAns,
      choice: mappedText,
      choiceId: chosenKey === 'z_none_of_these' ? 'none_of_these' : chosenKey,
    };
  } else {
    answers.narrative = {
      type: 'choice',
      choice: 'none_of_these',
      choiceId: 'none_of_these',
      confidence: 0,
      probabilities: { none_of_these: 1 },
    };
    answers.narrative_relevance = answers.narrative_relevance || {
      type: 'noul',
      noul: 0.01,
      confidence: 0.99,
    };
  }
  return {
    provider: 'gemini-decision-1',
    answers,
    usage: rawRes.usage,
  };
}

/**
 * Evaluates one 25-post batch with hybrid routing:
 *  - If caller injected a custom `jevClient` (e.g. unit/benchmark mock), uses it directly
 *    unless `forceGeminiDecision: true` is passed.
 *  - In `'hybrid'` (default) or `'gemini_decision'` mode, tries `gemini-decision-1`
 *    across rotated free-tier keys first, failing over to JEV `systemOne()` cleanly.
 *  - In `'jev'` mode, calls JEV `systemOne()` directly.
 */
export async function evaluateBatchWithHybridRouter({
  batchState,
  candidatePool,
  taxonomy,
  stanceTopK = 4,
  buildJevQuestions,
  jevClient,
  withRetry,
  cacheRedis,
  hasInjectedJevClient = false,
  forceGeminiDecision = false,
}) {
  const mode = forceGeminiDecision ? 'gemini_decision' : hasInjectedJevClient ? 'jev' : DECISION_MODE;
  const geminiKeys = getGeminiDecisionKeys();
  const canTryGemini = (mode === 'hybrid' || mode === 'gemini_decision') && geminiKeys.length > 0;

  if (canTryGemini) {
    try {
      const geminiStanceTopK = Math.min(12, Math.max(stanceTopK, candidatePool.length));
      const { questions, narTextById } = buildGeminiBatchQuestions(candidatePool, taxonomy, geminiStanceTopK);
      const raw = await callGeminiDecision({
        input: batchState,
        questions,
        cacheRedis,
      });
      return {
        ...normalizeGeminiBatchResponse(raw, narTextById),
        usedProvider: 'gemini-decision-1',
      };
    } catch (geminiErr) {
      if (mode === 'gemini_decision') throw geminiErr;
      console.warn(`[DecisionRouter] Gemini Decision unavailable (${geminiErr.message}); failing over to JEV.`);
    }
  }

  const jevQuestions = buildJevQuestions(candidatePool);
  const client = jevClient || new TypeSafeClient({ timeout: DECISION_TIMEOUT_MS, maxRetries: 0 });
  const runJev = () => client.systemOne({ state: batchState, questions: jevQuestions });
  const jevRes = withRetry ? await withRetry(runJev) : await runJev();
  const jevIn = jevRes.usage?.input_tokens ?? 0;
  const jevOut = jevRes.usage?.output_tokens ?? 0;
  void recordDecisionTelemetry(cacheRedis, {
    provider: 'jev-1.13.0',
    ok: true,
    inTokens: jevIn,
    outTokens: jevOut,
    keyCount: geminiKeys.length,
  });
  return {
    provider: 'jev-1.13.0',
    usedProvider: 'jev-1.13.0',
    answers: jevRes.answers || {},
    usage: {
      input_tokens: jevIn,
      output_tokens: jevOut,
    },
  };
}

/**
 * Computes a compact, stable hash of the candidate narrative pool IDs so per-post
 * classification caches automatically invalidate when a trend's pool changes.
 */
function buildPoolHash(candidatePool) {
  const sig = candidatePool
    .map((n) => String(n?.id || ''))
    .filter(Boolean)
    .sort()
    .join(',');
  return createHash('sha1').update(sig).digest('hex').slice(0, 12);
}

/**
 * Multi-Call Chunked Per-Post Reasoning Pass via `gemini-decision-1`:
 *   - Uses Redis per-post memoization so repeat scraper ticks only classify unseen posts.
 *   - Evaluates uncached posts in `chunkSize`-sized batches (default 25 => <=100 questions/call)
 *     to avoid 15s-25s timeouts while capturing:
 *       1) `rel_<i>`: Is the post genuinely on-topic for `trendLabel` (not spam/unrelated)?
 *       2) `nar_<i>`: Which sub-narrative UUID (`candidatePool`) does post `i` express?
 *       3) `stance_<i>`: Subject-anchored stance (`support|oppose|neutral|discussing`)?
 *       4) `sent_<i>`: Individual post sentiment (`positive|negative|neutral|mixed`)?
 */
export async function refinePostsWithGeminiDecisions({
  trendLabel,
  posts,
  candidatePool,
  taxonomy,
  cacheRedis,
  maxPosts = 150,
  chunkSize = 25,
  bypassCache = false,
}) {
  const keys = getGeminiDecisionKeys();
  if (keys.length === 0 || !Array.isArray(posts) || posts.length === 0 || !Array.isArray(candidatePool) || candidatePool.length === 0) {
    return null;
  }

  const targetPosts = posts.filter((p) => p?.postId && p?.text).slice(0, maxPosts);
  if (targetPosts.length === 0) return null;

  const poolHash = buildPoolHash(candidatePool);
  const normTrend = String(trendLabel || 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 48);
  const cacheKeys = targetPosts.map((p) => `post_decision:v1:${normTrend}:${poolHash}:${String(p.postId)}`);

  const byPostId = new Map();
  let spamFilteredCount = 0;
  let cacheHits = 0;
  const uncachedPosts = [];

  if (!bypassCache && cacheRedis && typeof cacheRedis.get === 'function') {
    try {
      const cachedRawList =
        typeof cacheRedis.mget === 'function'
          ? await cacheRedis.mget(...cacheKeys)
          : await Promise.all(cacheKeys.map((k) => cacheRedis.get(k)));
      for (let idx = 0; idx < targetPosts.length; idx++) {
        const raw = cachedRawList?.[idx];
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.isOnTopic === 'boolean') {
              const pid = String(targetPosts[idx].postId);
              if (!parsed.isOnTopic) spamFilteredCount++;
              byPostId.set(pid, { ...parsed, fromCache: true });
              cacheHits++;
              continue;
            }
          } catch {
            // ignore malformed cache entry and re-evaluate
          }
        }
        uncachedPosts.push(targetPosts[idx]);
      }
    } catch {
      uncachedPosts.push(...targetPosts);
    }
  } else {
    uncachedPosts.push(...targetPosts);
  }

  if (uncachedPosts.length === 0) {
    return {
      provider: 'gemini-decision-1',
      usage: { input_tokens: 0, output_tokens: 0 },
      spamFilteredCount,
      apiCallsMade: 0,
      cacheHits,
      byPostId,
    };
  }

  const narrativeCriteria = {
    z_incidental: 'Passing mention, promotional noise, or does not match any sub-narrative above.',
  };
  for (const nar of candidatePool) {
    if (nar?.id && nar?.narrative_text) {
      narrativeCriteria[String(nar.id)] = nar.narrative_text;
    }
  }

  const safeChunkSize = Math.max(5, Math.min(35, Number(chunkSize) || 25));
  const newCacheWrites = [];
  let totalInTok = 0;
  let totalOutTok = 0;
  let apiCallsMade = 0;
  let lastError = null;

  for (let start = 0; start < uncachedPosts.length; start += safeChunkSize) {
    const chunk = uncachedPosts.slice(start, start + safeChunkSize);
    const compactInput = JSON.stringify({
      trend: trendLabel,
      narratives: candidatePool.map((n) => ({ id: n.id, text: n.narrative_text })),
      posts: chunk.map((p, idx) => ({
        i: idx,
        postId: String(p.postId),
        platform: p.platform || 'unknown',
        text: String(p.text || '').slice(0, 320),
      })),
    });

    const questions = {};
    for (let i = 0; i < chunk.length; i++) {
      const pid = String(chunk[i].postId);
      questions[`rel_${i}`] = {
        type: 'noul',
        instructions: `Is post i=${i} (postId="${pid}") genuinely discussing "${trendLabel}" rather than unrelated spam or hijack noise?`,
        criteria: {
          true_description: 'On-topic social post genuinely reacting to or discussing the trend.',
          false_description: 'Spam, promo, unrelated politics/links, or off-topic hashtag hijacking.',
        },
      };
      questions[`nar_${i}`] = {
        type: 'choice',
        instructions: `Which narrative ID best fits post i=${i} (postId="${pid}")?`,
        criteria: narrativeCriteria,
      };
      questions[`stance_${i}`] = {
        type: 'choice',
        instructions: `Post i=${i}'s stance toward the underlying subject, policy, or outcome in its matched narrative (choose "oppose" for criticism/complaints/mockery, "support" for praise/endorsement, "neutral" for straight news/headlines, "discussing" only for balanced debate or open questions — do NOT label criticism as "support"):`,
        criteria: taxonomy.stance,
      };
      questions[`sent_${i}`] = {
        type: 'choice',
        instructions: `Individual emotional sentiment of post i=${i} (postId="${pid}"):`,
        criteria: taxonomy.sentiment,
      };
    }

    try {
      const res = await callGeminiDecision({
        input: compactInput,
        questions,
        cacheRedis,
      });
      apiCallsMade++;
      totalInTok += Number(res.usage?.input_tokens || 0);
      totalOutTok += Number(res.usage?.output_tokens || 0);

      for (let i = 0; i < chunk.length; i++) {
        const pid = String(chunk[i].postId);
        const relAns = res.answers[`rel_${i}`];
        const narAns = res.answers[`nar_${i}`];
        const stanceAns = res.answers[`stance_${i}`];
        const sentAns = res.answers[`sent_${i}`];

        const onTopicProb = relAns?.noul ?? 0.85;
        const isOnTopic = onTopicProb >= 0.35;
        if (!isOnTopic) spamFilteredCount++;

        const entry = {
          onTopicProb: Number(onTopicProb.toFixed(3)),
          isOnTopic,
          narrativeId: narAns?.choice && narAns.choice !== 'z_incidental' ? narAns.choice : null,
          narrativeConfidence: Number((narAns?.confidence ?? 0).toFixed(3)),
          stance: stanceAns?.choice || 'neutral',
          sentimentLabel: sentAns?.choice || null,
        };
        byPostId.set(pid, entry);
        newCacheWrites.push([`post_decision:v1:${normTrend}:${poolHash}:${pid}`, JSON.stringify(entry)]);
      }
    } catch (chunkErr) {
      lastError = chunkErr;
      // If later chunk hits quota/timeout, keep results already scored from earlier chunks
      if (apiCallsMade === 0 && cacheHits === 0) {
        throw chunkErr;
      }
      break;
    }
  }

  if (newCacheWrites.length > 0 && cacheRedis) {
    try {
      if (typeof cacheRedis.pipeline === 'function') {
        const pipe = cacheRedis.pipeline();
        for (const [k, v] of newCacheWrites) {
          pipe.set(k, v, 'EX', POST_DECISION_CACHE_TTL_S);
        }
        await pipe.exec();
      } else if (typeof cacheRedis.set === 'function') {
        await Promise.all(newCacheWrites.map(([k, v]) => cacheRedis.set(k, v, 'EX', POST_DECISION_CACHE_TTL_S)));
      }
    } catch {
      // non-fatal cache write failure
    }
  }

  if (byPostId.size === 0 && lastError) {
    throw lastError;
  }

  return {
    provider: 'gemini-decision-1',
    usage: { input_tokens: totalInTok, output_tokens: totalOutTok },
    spamFilteredCount,
    apiCallsMade,
    cacheHits,
    byPostId,
  };
}

export { jevChoice, jevNoul };

/**
 * ============================================================================
 * JEV SENTIMENT & NARRATIVE WORKER (Aperture Analytics Pipeline)
 * ============================================================================
 *
 * Purpose:
 * --------
 * This module is the core sentiment analysis engine for the Aperture ingestion
 * pipeline. It receives social media discussion batches from BullMQ (`SentimentQueue`),
 * extracts dominant sentiment and multidimensional affect intensities, and aligns
 * the discussion with an evolving pool of narratives using TypeSafe AI's JEV SystemOne.
 *
 * Architectural Flow:
 * -------------------
 *   1. Canonical job.data arrives from BullMQ (`SentimentQueue`).
 *   2. The worker normalizes events into a concise, interaction-weighted batch state.
 *   3. The narrative pool for the trend is fetched from Redis (with fallback to PostgreSQL).
 *   4. Phase 1: JEV SystemOne evaluates the batch against typed questions:
 *        - Overall Sentiment (positive, negative, neutral, mixed)
 *        - 8 Affect Dimensions (anger, fear, joy, sadness, anxiety, excitement, outrage, hope)
 *        - Dominant Narrative Selection (from active pool + "none_of_these")
 *        - Per-narrative Relevance (continuous 0.0 - 1.0) and Stance (support, oppose, neutral, discussing)
 *   5. Phase 2: Confidence Threshold Check (default: 0.70):
 *        - If confidence >= 0.70 and != "none_of_these": High-confidence match accepted directly.
 *   6. Phase 3: Fallback Escalation to Gemini LLM (Multi-Key Rotation):
 *        - Triggered on low confidence or when discussion doesn't match known narratives.
 *        - Gemini evaluates whether the discussion matches an existing narrative or proposes a new one.
 *   7. Phase 4: Decision Handling & Dual-Write Persistence:
 *        - Condition A: LLM recognizes an existing narrative -> Links it directly.
 *        - Condition B: LLM proposes a new narrative:
 *            a. Atomically appends the new narrative to PostgreSQL table `trend_narratives` (JSONB array).
 *            b. Updates Redis cache `narrative_pool:${trend_label}` with a 7-day TTL (604,800s).
 *            c. Performs a follow-up JEV evaluation to score relevance & stance for the new narrative.
 *            d. Sets the narrative ID to the real PostgreSQL-generated UUID.
 *   8. Emits a clean sentiment analytics object stored directly in PostgreSQL JSONB by `DatabaseQueue`.
 *
 * ============================================================================
 */

import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
import { randomUUID } from 'node:crypto';
import { Worker, Queue } from 'bullmq';
import { GoogleGenAI, ThinkingLevel, HarmCategory, HarmBlockThreshold } from '@google/genai';
import { TypeSafeClient, choice, noul } from '@typesafe-ai/sdk';
import { z } from 'zod';
import Redis from 'ioredis';
import pg from 'pg';
import { TAXONOMY } from './taxonomy.js';
import {
  evaluateBatchWithHybridRouter,
  refinePostsWithGeminiDecisions,
} from './decisionClient.js';

const { Pool } = pg;

// ============================================================================
// CONFIGURATION & ENVIRONMENT VARIABLES
// ============================================================================

/** Redis connection URL for BullMQ queues, narrative caching, and LLM cooldown keys */
const LOCAL_REDIS_URL = process.env.LOCAL_REDIS_URL || 'redis://127.0.0.1:6379';

/** PostgreSQL connection string for narrative storage and snapshot persistence */
const DATABASE_URL = process.env.DATABASE_URL;

/** Maximum execution timeout for JEV API calls in milliseconds (default: 30s) */
const JEV_TIMEOUT_MS = parseInt(process.env.JEV_TIMEOUT_MS || '30000', 10);

/** Maximum retry attempts for transient API and network failures */
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || '3', 10);

/** Exponential backoff retry delays in milliseconds for network requests */
const RETRY_DELAYS_MS = (process.env.RETRY_DELAYS_MS || '1000,2000,4000').split(',').map(Number);

/** Maximum random jitter applied to retry backoff to avoid thundering herds */
const MAX_JITTER_MS = parseInt(process.env.MAX_JITTER_MS || '500', 10);

/** Milliseconds to wait before re-checking for an available Gemini API key */
const LLM_KEY_WAIT_MS = parseInt(process.env.LLM_KEY_WAIT_MS || '5000', 10);

/** Default cooldown duration in seconds when a Gemini key hits an HTTP 429 rate limit */
const LLM_DEFAULT_COOLING_S = parseInt(process.env.LLM_DEFAULT_COOLING_S || '60', 10);

/** Confidence threshold above which JEV's narrative choice is accepted without fallback */
const NARRATIVE_MATCH_THRESHOLD = parseFloat(
  process.env.NARRATIVE_MATCH_THRESHOLD || process.env.NARRATIVE_ACCEPTANCE_THRESHOLD || '0.72'
);

/** Minimum relevance threshold for a batch match to be considered meaningful */
const NARRATIVE_RELEVANCE_THRESHOLD = parseFloat(process.env.NARRATIVE_RELEVANCE_THRESHOLD || '0.40');

/** Configurable internal classification batch size (25 splits 50 posts cleanly into 2 balanced calls) */
const NARRATIVE_BATCH_SIZE = Math.max(5, parseInt(process.env.NARRATIVE_BATCH_SIZE || '25', 10));

/** Max highest-relevance candidate narratives passed per JEV call */
const NARRATIVE_MAX_CANDIDATES = Math.max(6, parseInt(process.env.NARRATIVE_MAX_CANDIDATES || '12', 10));

/** Top candidates per batch that receive narrative-conditioned stance questions */
const STANCE_TOP_K = Math.max(1, parseInt(process.env.STANCE_TOP_K || '4', 10));

/** TTL and post-overlap ratio for skipping unchanged collections on scraper ticks */
const SENTIMENT_CACHE_TTL_S = Math.max(60, parseInt(process.env.SENTIMENT_CACHE_TTL_S || '1200', 10));
const SENTIMENT_OVERLAP_THRESHOLD = parseFloat(process.env.SENTIMENT_OVERLAP_THRESHOLD || '0.90');

/** Minimum distinct sub-narratives to discover before skipping proactive multi-angle decomposition */
const MIN_TREND_NARRATIVES = Math.max(2, parseInt(process.env.MIN_TREND_NARRATIVES || '3', 10));

/** Enable LLM fallback narrative formation */
const NARRATIVE_FALLBACK_ENABLED = String(process.env.NARRATIVE_FALLBACK_ENABLED || 'true').toLowerCase() !== 'false';

/** Maximum number of active narratives maintained in one trend's narrative pool */
const NARRATIVE_CAP = parseInt(process.env.NARRATIVE_CAP || '50', 10);

/** Time-to-live for cached narrative pools in Redis (604,800 seconds = 7 days) */
const REDIS_NARRATIVE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** BullMQ worker job concurrency (number of parallel jobs processed per worker instance) */
const WORKER_CONCURRENCY = parseInt(process.env.WORKER_CONCURRENCY || '2', 10);

/** Gemini model endpoint utilized for fallback narrative classification */
const GEMINI_MODEL = process.env.GEMINI_TEXT_MODEL || process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_TEXT_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
const sentinelClientPool = new Map();
function getSentimentGenAIClient(apiKey) {
  if (!sentinelClientPool.has(apiKey)) {
    sentinelClientPool.set(apiKey, new GoogleGenAI({ vertexai: false, apiKey }));
  }
  return sentinelClientPool.get(apiKey);
}
function getSentimentGeminiKeys() {
  const raw =
    process.env.GEMINI_TEXT_API_KEYS ||
    process.env.GEMINI_API_KEYS ||
    process.env.LLM_API_KEYS ||
    process.env.GEMINI_API_KEY ||
    '';
  const seen = new Set();
  const keys = [];
  for (const part of String(raw).split(',')) {
    const k = part.trim().replace(/^["']|["']$/g, '');
    if (!k || /^YOUR_|^REPLACE_/i.test(k) || seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  return keys;
}

/** Maximum number of posts included per batch evaluation context */
const BATCH_POST_LIMIT = parseInt(process.env.BATCH_POST_LIMIT || '50', 10);

/** Maximum number of posts evaluated by chunked per-post Gemini Decisions */
const POST_REFINEMENT_LIMIT = Math.max(BATCH_POST_LIMIT, parseInt(process.env.POST_REFINEMENT_LIMIT || '150', 10));

/** Posts per Gemini Decision chunk during per-post refinement (25 * 4 = 100 questions/call) */
const POST_REFINEMENT_CHUNK_SIZE = Math.max(10, Math.min(35, parseInt(process.env.POST_REFINEMENT_CHUNK_SIZE || '25', 10)));

/** Enable 1-call per-post Gemini Decisions spam filtering & semantic narrative linking */
const DECISION_POST_LINKING = String(process.env.DECISION_POST_LINKING || 'true').toLowerCase() !== 'false';

/** Maximum character length permitted for the stringified batch state payload */
const BATCH_CHAR_LIMIT = parseInt(process.env.BATCH_CHAR_LIMIT || '112000', 10);

// ============================================================================
// INFRASTRUCTURE CONNECTIONS (Lazy Singletons)
// ============================================================================

/**
 * Lazy singleton for Redis connection.
 * Initialized only when accessed, preventing connection leaks during unit tests or imports.
 * @returns {Redis} Active ioredis client
 */
let defaultRedis = null;
function getDefaultRedis() {
  if (!defaultRedis) {
    defaultRedis = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: null });
  }
  return defaultRedis;
}

/**
 * Lazy singleton for PostgreSQL connection pool.
 * Limits idle client allocations and manages standalone worker persistence.
 * @returns {pg.Pool} Active PostgreSQL client pool
 */
let defaultPool = null;
function getDefaultPool() {
  if (!defaultPool) {
    defaultPool = new Pool({
      connectionString: DATABASE_URL,
      max: 10,
      connectionTimeoutMillis: 25_000,
      query_timeout: 45_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
  }
  return defaultPool;
}

/**
 * Lazy singleton for TypeSafe AI JEV client.
 * Configured with strict timeouts and zero internal retries (retries handled by withRetry).
 * @returns {TypeSafeClient} Initialized TypeSafeClient SDK instance
 */
let defaultJevClient = null;
function getJevClient() {
  if (!defaultJevClient) {
    defaultJevClient = new TypeSafeClient({ 
      timeout: JEV_TIMEOUT_MS, 
      maxRetries: 0 
    });
  }
  return defaultJevClient;
}

// ============================================================================
// SCHEMAS & VALIDATION
// ============================================================================

const NarrativeClusterSchema = z.object({
  narrativeId: z.string().nullable().optional(),
  title: z.string().min(3).max(140).nullable().optional(),
  newNarrative: z.string().min(10).nullable().optional(),
  narrative: z.string().min(10).nullable().optional(),
  keywords: z.array(z.string()).nullable().optional(),
  sentiment: z.enum(['positive', 'negative', 'neutral', 'mixed']).nullable().optional(),
  stance: z.enum(['support', 'oppose', 'neutral', 'discussing']).nullable().optional(),
  eventIds: z.array(z.string()).nullable().optional(),
});

/**
 * Zod schema enforcing strict output structure from LLM Fallback.
 * Supports single existing match, single new proposal, or multi-narrative decomposition.
 */
const LLMFallbackSchema = z.object({
  decision: z.enum(['existing', 'new', 'multi', 'mixed']),
  narrativeId: z.string().nullable().optional(),
  newNarrative: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  keywords: z.array(z.string()).nullable().optional(),
  sentiment: z.enum(['positive', 'negative', 'neutral', 'mixed']).nullable().optional(),
  stance: z.enum(['support', 'oppose', 'neutral', 'discussing']).nullable().optional(),
  clusters: z.array(NarrativeClusterSchema).nullable().optional(),
}).refine(
  data =>
    (data.decision === 'existing' && !!data.narrativeId) ||
    (data.decision === 'new' &&
      typeof data.newNarrative === 'string' &&
      data.newNarrative.trim().length >= 12) ||
    (data.decision === 'multi' && Array.isArray(data.clusters) && data.clusters.length > 0) ||
    data.decision === 'mixed',
  { message: "Invalid or incomplete fallback decision payload" }
);

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

export function normalizeNarrativeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function narrativeTokens(text) {
  const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'over', 'into', 'about', 'users', 'social', 'media', 'posts', 'discussing', 'react', 'reactions']);
  return new Set(
    normalizeNarrativeKey(text)
      .split(' ')
      .filter((t) => t.length >= 3 && !STOP.has(t))
  );
}

function isNearDuplicateNarrative(candidateText, existingPool) {
  const norm = normalizeNarrativeKey(candidateText);
  const candToks = narrativeTokens(candidateText);
  for (const existing of existingPool) {
    const existingText = existing.narrative_text || existing.description || '';
    if (normalizeNarrativeKey(existingText) === norm) return existing;
    const exToks = narrativeTokens(existingText);
    if (candToks.size >= 3 && exToks.size >= 3) {
      let overlap = 0;
      for (const tok of candToks) if (exToks.has(tok)) overlap++;
      const jaccard = overlap / Math.max(1, candToks.size + exToks.size - overlap);
      if (jaccard >= 0.68) return existing;
    }
  }
  return null;
}

function deriveNarrativeTitle(text, explicitTitle) {
  if (explicitTitle && explicitTitle.trim().length >= 4) {
    return explicitTitle.trim().slice(0, 96);
  }
  const clean = String(text || '').trim();
  const clause = clean.split(/[:.—-]/)[0]?.trim() || clean;
  return clause.slice(0, 88) || 'Emerging Narrative';
}

function orderPostsBalanced(posts) {
  const byPlatform = new Map();
  for (const post of posts) {
    const plat = String(post.platform || 'unknown').toLowerCase();
    if (!byPlatform.has(plat)) byPlatform.set(plat, []);
    byPlatform.get(plat).push(post);
  }
  for (const list of byPlatform.values()) {
    list.sort((a, b) => (b.interactions || 0) - (a.interactions || 0));
  }

  const ordered = [];
  const buckets = [...byPlatform.values()];
  while (buckets.some((b) => b.length > 0)) {
    for (const bucket of buckets) {
      if (bucket.length > 0) ordered.push(bucket.shift());
    }
  }
  return ordered;
}

export function splitPostsIntoBatches(posts, batchSize = NARRATIVE_BATCH_SIZE) {
  const balanced = orderPostsBalanced(posts).slice(0, Math.max(batchSize, BATCH_POST_LIMIT));
  const batches = [];
  for (let i = 0; i < balanced.length; i += batchSize) {
    batches.push(balanced.slice(i, i + batchSize));
  }
  return batches.length > 0 ? batches : [balanced];
}

/**
 * Constructs a bounded, platform-balanced & interaction-weighted batch state JSON string.
 */
export function buildBatchState(trendLabel, posts) {
  const selected = orderPostsBalanced(posts).slice(0, BATCH_POST_LIMIT).map((p, idx) => ({
    postId: p.postId || `p-${idx}`,
    platform: p.platform || 'unknown',
    text: String(p.text || '').slice(0, 420),
    interactions: p.interactions || 0,
  }));
  const stateObj = { trend: trendLabel, posts: selected };
  return JSON.stringify(stateObj).slice(0, BATCH_CHAR_LIMIT);
}

/**
 * Executes an asynchronous function with exponential backoff and random jitter.
 *
 * Error Handling:
 *  - Immediately re-throws HTTP 429 errors (so caller can trigger key rotation).
 *  - Retries transient errors (HTTP >= 500, ECONNRESET, network aborts).
 *  - Throws "retries_exhausted" after reaching MAX_RETRIES.
 *
 * @param {Function} fn - Async operation to execute
 * @returns {Promise<any>} Result of the resolved function
 */
async function withRetry(fn) {
  let attempt = 0;
  while (attempt < MAX_RETRIES) {
    try {
      return await fn();
    } catch (error) {
      // Allow HTTP 429 to bubble up immediately to key rotation handler
      if (error.status === 429) throw error; 
      
      const isTransient = (error.status >= 500) || error.code === 'ECONNRESET';
      if (!isTransient || attempt === MAX_RETRIES - 1) throw error; 
      
      const jitter = Math.random() * MAX_JITTER_MS;
      const delay = RETRY_DELAYS_MS[attempt] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
      
      await new Promise(res => setTimeout(res, delay + jitter));
      attempt++;
    }
  }
  throw new Error("retries_exhausted");
}

/**
 * Calls the Google Gemini API to analyze the batch against existing narratives.
 *
 * Execution Details:
 *  - Injects existing narrative list as ground-truth context.
 *  - Configures temperature: 0.1 for high determinism.
 *  - Disables safety filters (`BLOCK_NONE`) to allow raw, uncensored social media analysis.
 *  - Forces strict JSON response MIME type (`application/json`).
 *
 * @param {string} activeKey - Active Google AI Studio API key
 * @param {Array<{ id: string, narrative_text: string }>} pool - Active narrative pool
 * @param {string} state - Bounded batch state JSON string
 * @returns {Promise<string>} Raw JSON response string from Gemini
 */
function buildLLMFallbackPrompts(pool, state, { forceMultiAngle = false } = {}) {
  const poolContext = pool.length > 0
    ? pool.map(p => `ID: ${p.id} | Narrative: ${p.narrative_text}`).join('\n')
    : "No existing narratives available.";

  const systemPrompt = forceMultiAngle
    ? `You are a narrative intelligence engine decomposing social media discussions under a broader trend into 2 to 4 DISTINCT, single-angle sub-narratives.
A trend is an overarching umbrella topic; underneath it, audiences hold separate focused conversations (for example: one celebrating excellence/legacy, one expressing grief/remorse, one criticizing corruption/politics/controversy).
NEVER merge distinct angles into one broad umbrella narrative, and NEVER refuse with a single match.
Do NOT invent vague filler or near-duplicate spam categories (such as "Bot spam", "Concentrated bot spam", "Hashtag spam", or "General chatter")—focus on concrete claims or, if a genuine scam/promo template dominates, group all such off-topic promos strictly under one title: "Automated Promotional & Tag Spam".
Write titles and narrative sentences neutrally around the subject, policy, or event (e.g., "RBI Repo Rate Hike & EMI Impact", "Odegaard Big-Match Performance Debate", "Government Policy & Governance Debate") rather than baking "Criticism of..." or "Support for..." into the title.
For stance: evaluate posture toward the underlying subject/policy/outcome — use "oppose" when posts criticize/complain/reject it, "support" when praising/endorsing it, "neutral" for straight news headlines, and "discussing" only for undecided two-sided debate or open questions.
Even if EXISTING NARRATIVES has an umbrella summary, propose 2 to 4 focused, single-angle narratives capturing each genuine line of discussion in the batch (max 22 words each, ending with a period), along with a concise 3-6 word title and matching postIds.
Plain prose only: NEVER use Markdown formatting (*, **, _, #) or AI filler ("highlighting...", "underscoring...", "Discussions center on").

Respond ONLY in strict JSON:
{"decision": "multi", "clusters": [{"title": "<3-6 word title>", "newNarrative": "<focused 1-sentence single-angle narrative ending with period>", "keywords": ["kw1", "kw2"], "sentiment": "positive|negative|neutral|mixed", "stance": "support|oppose|neutral|discussing", "eventIds": ["postId1", "postId2"]}]}`
    : `You are a narrative intelligence engine classifying a batch of social media posts against existing sub-narratives.
- If existing narratives already cover the dominant line of discussion clearly, match the existing narrativeId and include the batch's sentiment and stance.
- Otherwise propose 1 to 3 distinct, single-angle sub-narratives (max 25 words each, ending with a period), each with a concise 3-6 word subject-neutral title and the postIds that belong to it.
- Reuse exact canonical themes rather than spawning near-duplicate spam/noise titles (group unrelated promotional/bot spam under "Automated Promotional & Tag Spam").
- Plain prose only: NEVER use Markdown formatting (*, **, _, #) or AI filler ("highlighting...", "underscoring...", "Discussions center on").
- For stance: evaluate posture toward the underlying subject/policy/outcome ("oppose" for criticism/complaints/rejection, "support" for praise/endorsement, "neutral" for straight news relays, "discussing" only for undecided debate or open questions — never mark criticism as "support").

Respond in strict JSON format using ONE of:
1) {"decision": "multi", "clusters": [{"narrativeId": "<optional existing id if matched>", "title": "<3-6 word title>", "newNarrative": "<complete 1-sentence angle ending with period>", "keywords": ["kw1", "kw2"], "sentiment": "positive|negative|neutral|mixed", "stance": "support|oppose|neutral|discussing", "eventIds": ["postId1", "postId2"]}]}
2) {"decision": "existing", "narrativeId": "<existing_id>", "sentiment": "positive|negative|neutral|mixed", "stance": "support|oppose|neutral|discussing"}
3) {"decision": "new", "title": "<3-6 word title>", "newNarrative": "<complete 1-sentence angle ending with period>", "keywords": ["kw1", "kw2"], "sentiment": "positive|negative|neutral|mixed", "stance": "support|oppose|neutral|discussing"}`;

  const userPrompt = `EXISTING NARRATIVES:\n${poolContext}\n\nPOSTS BATCH:\n${state}`;
  return { systemPrompt, userPrompt };
}

async function groqLLMFallback(pool, state, options = {}) {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) {
    throw new Error("no_groq_key");
  }
  const groqUrl = process.env.GROQ_URL || "https://api.groq.com/openai/v1/chat/completions";
  const groqModel = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
  const { systemPrompt, userPrompt } = buildLLMFallbackPrompts(pool, state, options);

  const response = await fetch(groqUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${groqKey}`,
    },
    body: JSON.stringify({
      model: groqModel,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.15,
      max_tokens: 2048,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const errorData = await response.text();
    const error = new Error(`Groq Fallback Error: ${response.status} - ${errorData}`);
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  const raw = data?.choices?.[0]?.message?.content?.trim() || "";
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

async function mockLLMCall(activeKey, pool, state, options = {}, model = GEMINI_MODEL) {
  const { systemPrompt, userPrompt } = buildLLMFallbackPrompts(pool, state, options);

  const ai = getSentimentGenAIClient(activeKey);
  const config = {
    systemInstruction: systemPrompt,
    responseMimeType: 'application/json',
    safetySettings: [
      { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
      { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
      { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
      { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
    ],
  };
  if (/^gemini-(3\.[5678]|4)/i.test(String(model))) {
    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  } else {
    config.temperature = 0.1;
  }

  try {
    const response = await ai.models.generateContent({
      model,
      contents: userPrompt,
      config,
    });
    const text = String(response?.text || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
    if (!text) {
      throw new Error('Empty response text from Gemini');
    }
    return text;
  } catch (err) {
    const status = Number(err?.status || err?.code || 0) ||
      (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(String(err?.message || '')) ? 429 : 500);
    const wrapped = new Error(`Gemini Error (${model}): ${status} - ${err?.message || err}`);
    wrapped.status = status;
    wrapped.headers = err?.headers || {};
    console.error(`🚨 GEMINI API HTTP ${status} ERROR:`, err?.message || err);
    throw wrapped;
  }
}

let sentimentRrCursor = 0;

/**
 * Manages Gemini API calls across round-robin rotated API keys & model fallback
 * (`gemini-4-hydrogen` -> `gemini-3.5-flash-lite`), rotating immediately on 429/503
 * without sleeping inside per-key retries, using Groq only as last resort.
 */
export async function executeLLMWithRotation(pool, state, cacheRedis, options = {}) {
  const keys = getSentimentGeminiKeys();

  if (keys.length === 0) {
    if (process.env.GROQ_API_KEY) {
      return await withRetry(() => groqLLMFallback(pool, state, options));
    }
    throw new Error("no_llm_keys_configured");
  }

  const modelsToTry =
    GEMINI_FALLBACK_MODEL && GEMINI_FALLBACK_MODEL !== GEMINI_MODEL
      ? [GEMINI_MODEL, GEMINI_FALLBACK_MODEL]
      : [GEMINI_MODEL];
  const startOffset = sentimentRrCursor++ % keys.length;

  for (const model of modelsToTry) {
    const safeModel = String(model).replace(/[^a-z0-9._-]/gi, '_');
    for (let step = 0; step < keys.length; step++) {
      const idx = (startOffset + step) % keys.length;
      const activeKey = keys[idx];
      const coolKey = `cooling:gemini:${safeModel}:${idx}`;
      try {
        const isCooling = await cacheRedis.get(coolKey);
        if (isCooling) continue;
      } catch {
        // ignore Redis check glitches
      }

      try {
        return await mockLLMCall(activeKey, pool, state, options, model);
      } catch (error) {
        if (error.status === 429 || error.status === 503 || error.status === 401 || error.status === 403) {
          const ttl =
            error.status === 503
              ? 20
              : error.headers?.['retry-after']
                ? Math.max(15, Math.min(300, parseInt(error.headers['retry-after'], 10) || LLM_DEFAULT_COOLING_S))
                : LLM_DEFAULT_COOLING_S;
          await cacheRedis.set(coolKey, '1', 'EX', ttl).catch(() => {});
        }
      }
    }
  }

  if (process.env.GROQ_API_KEY) {
    return await withRetry(() => groqLLMFallback(pool, state, options));
  }
  throw new Error("llm_failed");
}

/**
 * Retrieves the narrative pool for a given trend from Redis (7-day TTL),
 * falling back to PostgreSQL single-row JSONB table `trend_narratives` on a cache miss.
 *
 * Storage Architecture:
 *  - Stored as exactly 1 row per trend_label in PostgreSQL.
 *  - Column `narratives` contains a JSONB array: `[{ id, narrative_text, created_at, updated_at }]`.
 *
 * @param {string} trend_label - Human-readable trend query or hashtag
 * @param {Redis} cacheRedis - Redis client for local caching
 * @param {pg.Pool|pg.Client} db - PostgreSQL client or pool
 * @returns {Promise<{ pool: Array<{ id: string, narrative_text: string }>, pool_is_full: boolean }>}
 */
export async function getNarrativePool(trend_label, cacheRedis, db) {
  const cacheKey = `narrative_pool:${trend_label}`;
  let pool = null;

  // 1. Attempt reading from Redis cache
  try {
    const cachedPool = await cacheRedis.get(cacheKey);
    if (cachedPool) {
      pool = JSON.parse(cachedPool);
    }
  } catch (err) {
    console.warn(`[SentimentWorker] Redis read failed for ${cacheKey}:`, err.message);
  }

  // 2. Fallback to PostgreSQL on cache miss
  if (!pool || !Array.isArray(pool)) {
    const query = `
      SELECT narratives 
      FROM trend_narratives 
      WHERE trend_label = $1
    `;
    const { rows } = await db.query(query, [trend_label]);
    pool = rows[0]?.narratives || [];

    // Cache pool in Redis with 7-day TTL
    try {
      await cacheRedis.set(cacheKey, JSON.stringify(pool), 'EX', REDIS_NARRATIVE_TTL_SECONDS);
    } catch (err) {
      console.warn(`[SentimentWorker] Redis cache set failed for ${cacheKey}:`, err.message);
    }
  }

  const pool_is_full = pool.length >= NARRATIVE_CAP;
  return { pool, pool_is_full };
}

/**
 * Persists a newly proposed narrative into PostgreSQL `trend_narratives`
 * (appending to the narratives JSONB array) and updates Redis with a 7-day TTL.
 *
 * Atomic JSONB Append:
 *  Uses PostgreSQL's native `||` JSONB concatenation operator so concurrent
 *  workers can safely append new narratives without race conditions.
 *
 * @param {string} trend_label - Human-readable trend query or hashtag
 * @param {string} narrativeText - The new narrative text proposed by Gemini
 * @param {Redis} cacheRedis - Redis client
 * @param {pg.Pool|pg.Client} db - PostgreSQL client or pool
 * @returns {Promise<{ id: string, narrative_text: string, created_at: string, updated_at: string }>}
 */
export async function persistNewNarrative(trend_label, narrativeText, cacheRedis, db, meta = {}) {
  const cleanText = String(narrativeText || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const rawTitle = typeof meta.title === 'string'
    ? meta.title.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2').trim()
    : meta.title;
  const title = deriveNarrativeTitle(cleanText, rawTitle);
  const normKey = normalizeNarrativeKey(cleanText);
  const keywords = Array.isArray(meta.keywords) ? meta.keywords.slice(0, 8) : [];

  // Check Postgres trend_narratives pool first to avoid duplicate near-identical narratives
  let existingRow = null;
  try {
    const { rows } = await db.query(
      `SELECT narratives FROM trend_narratives WHERE trend_label = $1`,
      [trend_label]
    );
    const currentPool = Array.isArray(rows[0]?.narratives) ? rows[0].narratives : [];
    existingRow = isNearDuplicateNarrative(cleanText, currentPool);
  } catch (err) {
    console.warn(`[SentimentWorker] Pool duplicate check failed for ${trend_label}:`, err.message);
  }

  if (existingRow) {
    return existingRow;
  }

  let narrativeId = randomUUID();
  const nowIso = new Date().toISOString();

  // Upsert into global `narratives` table if migration 005 is present
  try {
    const up = await db.query(
      `
        INSERT INTO narratives (id, title, description, normalized_key, keywords, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW())
        ON CONFLICT (normalized_key)
        DO UPDATE SET
          title = COALESCE(EXCLUDED.title, narratives.title),
          updated_at = NOW()
        RETURNING id
      `,
      [narrativeId, title, cleanText, normKey, JSON.stringify(keywords)]
    );
    if (up.rows[0]?.id) narrativeId = up.rows[0].id;
  } catch (err) {
    // Non-fatal if table does not exist in isolated unit tests
    if (err.code !== '42P01') {
      console.warn(`[SentimentWorker] Global narratives upsert warning:`, err.message);
    }
  }

  const newNarrative = {
    id: narrativeId,
    title,
    narrative_text: cleanText,
    keywords,
    created_at: nowIso,
    updated_at: nowIso,
  };

  // Atomic insert or append into trend_narratives JSONB array (preserved contract)
  const insertQuery = `
    INSERT INTO trend_narratives (trend_label, narratives, updated_at)
    VALUES ($1, jsonb_build_array($2::jsonb), NOW())
    ON CONFLICT (trend_label)
    DO UPDATE SET
      narratives = trend_narratives.narratives || jsonb_build_array($2::jsonb),
      updated_at = NOW()
  `;
  await db.query(insertQuery, [trend_label, JSON.stringify(newNarrative)]);

  // Synchronize the updated pool into Redis with a fresh 7-day TTL
  const cacheKey = `narrative_pool:${trend_label}`;
  try {
    const cached = await cacheRedis.get(cacheKey);
    let pool = cached ? JSON.parse(cached) : [];
    if (!pool.some(p => p.id === newNarrative.id || normalizeNarrativeKey(p.narrative_text) === normKey)) {
      pool.push(newNarrative);
    }
    await cacheRedis.set(cacheKey, JSON.stringify(pool), 'EX', REDIS_NARRATIVE_TTL_SECONDS);
  } catch (err) {
    console.warn(`[SentimentWorker] Redis update failed for ${cacheKey}:`, err.message);
  }

  return newNarrative;
}

export function selectCandidatePoolForBatch(pool, batchPosts, limit = NARRATIVE_MAX_CANDIDATES) {
  if (!Array.isArray(pool) || pool.length <= limit) return pool || [];
  return [...pool]
    .map((nar, idx) => {
      let score = 0;
      for (const post of batchPosts) {
        score += scoreEventToNarrative(post, nar, null);
      }
      return { nar, score, idx };
    })
    .sort((a, b) => b.score - a.score || b.idx - a.idx)
    .slice(0, limit)
    .map((entry) => entry.nar);
}

export function buildJevQuestions(candidatePool) {
  const narrativeOptions = { none_of_these: 'None of the provided narratives fit' };
  for (const p of candidatePool) {
    if (p?.narrative_text) {
      narrativeOptions[p.narrative_text] = p.narrative_text;
    }
  }
  const stanceTargets = candidatePool.slice(0, STANCE_TOP_K);
  const questions = {
    narrative: choice(
      'Which narrative statement or topic is the dominant discussion focusing on or reacting to?',
      narrativeOptions
    ),
    narrative_relevance: noul(
      'Does the discussion meaningfully participate in the selected narrative rather than incidental mentions?'
    ),
    sentiment: choice('Overall tone:', TAXONOMY.sentiment),
  };
  for (const p of stanceTargets) {
    questions[`stance_${p.id}`] = choice(
      `Public stance toward the underlying subject, policy, or outcome in "${p.narrative_text}" (use "oppose" for criticism/complaints, "support" for praise/backing, "neutral" for straight news, "discussing" for balanced debate):`,
      TAXONOMY.stance
    );
  }
  if (candidatePool.length > stanceTargets.length || stanceTargets.length === 0) {
    questions.stance = choice(
      'Dominant public stance toward the underlying subject, policy, or outcome (use "oppose" for criticism/complaints, "support" for praise/backing, "neutral" for straight news, "discussing" for balanced debate):',
      TAXONOMY.stance
    );
  }
  for (const a of TAXONOMY.affect) {
    questions[`affect_${a}`] = noul(`Is there a tone of ${a}?`);
  }
  return questions;
}

function buildCollectionSignature(posts, pool) {
  const selectedIds = orderPostsBalanced(posts)
    .slice(0, BATCH_POST_LIMIT)
    .map((p) => String(p.postId || normalizeNarrativeKey(p.text).slice(0, 48)))
    .filter(Boolean);
  const poolSig = (pool || [])
    .map((p) => String(p.id || ''))
    .filter(Boolean)
    .sort()
    .join(',');
  return { selectedIds, poolSig };
}

function computeIdOverlapRatio(idsA, idsB) {
  if (!Array.isArray(idsA) || !Array.isArray(idsB) || idsA.length === 0 || idsB.length === 0) {
    return 0;
  }
  const setA = new Set(idsA);
  let hits = 0;
  for (const id of idsB) {
    if (setA.has(id)) hits++;
  }
  return hits / Math.max(setA.size, new Set(idsB).size);
}

function parseLLMFallbackDecision(rawOutput) {
  const cleaned = String(rawOutput || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned);
  return LLMFallbackSchema.parse(parsed);
}

function scoreEventToNarrative(post, narrativeObj, hintedIdsSet) {
  const postId = String(post.postId || '');
  if (hintedIdsSet && hintedIdsSet.has(postId)) {
    return 0.92;
  }
  const textLower = String(post.text || '').toLowerCase();
  const textToks = narrativeTokens(textLower);
  const narToks = narrativeTokens(`${narrativeObj.title || ''} ${narrativeObj.narrative_text || ''}`);
  const kwList = Array.isArray(narrativeObj.keywords) ? narrativeObj.keywords : [];

  let kwHits = 0;
  for (const kw of kwList) {
    const cleanKw = String(kw || '').trim().toLowerCase();
    if (cleanKw.length >= 3 && textLower.includes(cleanKw)) kwHits++;
  }

  let tokOverlap = 0;
  for (const tok of narToks) {
    if (textToks.has(tok)) tokOverlap++;
  }

  const tokenScore = narToks.size > 0 ? tokOverlap / Math.max(2, Math.min(6, narToks.size)) : 0;
  const kwScore = kwList.length > 0 ? Math.min(1, kwHits / 2) : 0;
  return Math.min(0.95, Number((tokenScore * 0.65 + kwScore * 0.45).toFixed(3)));
}

function averageObjects(items, keys) {
  if (!items || items.length === 0) return null;
  const out = {};
  for (const k of keys) {
    const vals = items.map((it) => Number(it?.[k] || 0));
    out[k] = Number((vals.reduce((a, b) => a + b, 0) / items.length).toFixed(3));
  }
  return out;
}

function dominantSentimentFromDist(dist, fallbackResult) {
  if (!dist || typeof dist !== 'object') return fallbackResult || 'neutral';
  const sorted = Object.entries(dist).sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
  return sorted[0]?.[0] || fallbackResult || 'neutral';
}

function dominantFromPostAssociations(linkedEvents, field, fallback) {
  if (!Array.isArray(linkedEvents) || linkedEvents.length === 0) return fallback;
  const exactOnly = linkedEvents.filter((le) => !le.isEstimate && le[field]);
  const source = exactOnly.length >= 2 ? exactOnly : linkedEvents.filter((le) => Boolean(le[field]));
  if (source.length === 0) return fallback;

  const counts = new Map();
  for (const item of source) {
    const val = String(item[field]).toLowerCase().trim();
    if (!val) continue;
    counts.set(val, (counts.get(val) || 0) + 1);
  }
  if (counts.size === 0) return fallback;

  // On an exact count tie, prefer decisive labels (support/oppose/positive/negative) over hedging labels
  const priority = new Map([
    ['oppose', 4],
    ['support', 4],
    ['negative', 4],
    ['positive', 4],
    ['neutral', 2],
    ['discussing', 1],
    ['mixed', 1],
  ]);
  const sorted = Array.from(counts.entries()).sort(
    (a, b) => b[1] - a[1] || (priority.get(b[0]) || 0) - (priority.get(a[0]) || 0)
  );
  return sorted[0][0];
}

// ============================================================================
// CORE SENTIMENT PROCESSING LOGIC
// ============================================================================

export async function processSentimentJob(job, options = {}) {
  const startedAtMs = Date.now();
  const cacheRedis = options.cacheRedis || getDefaultRedis();
  const db = options.db || getDefaultPool();
  const jevClient = options.jevClient || getJevClient();

  const jobData = job?.data || {};
  let trend_label = 'unknown';
  let collectionId = jobData.collection?.collectionId || jobData.canonical?.collection?.collectionId || null;
  let posts = [];
  let pool = null;
  let pool_is_full = false;

  const mapCanonicalEvents = (eventsArr) =>
    eventsArr
      .filter((event) => typeof event.content?.text === 'string' && event.content.text.trim().length > 0)
      .map((event) => {
        const eng = event.engagement || event.metrics || {};
        const interactions =
          Number(eng.likes || 0) +
          Number(eng.reposts || 0) +
          Number(eng.replies || 0) +
          Number(eng.quotes || 0);
        return {
          postId: event.eventId,
          platform: event.platform || 'unknown',
          text: event.content.text.trim(),
          interactions,
        };
      });

  if (jobData.schemaVersion && Array.isArray(jobData.events)) {
    trend_label = jobData.trend?.label ?? jobData.trend?.query ?? 'unknown';
    posts = mapCanonicalEvents(jobData.events);
  } else if (jobData.canonical && Array.isArray(jobData.canonical.events)) {
    const c = jobData.canonical;
    trend_label = c.trend?.label ?? c.trend?.query ?? 'unknown';
    posts = mapCanonicalEvents(c.events);
  } else if (jobData.posts && Array.isArray(jobData.posts)) {
    trend_label = jobData.trend_label || 'unknown';
    posts = jobData.posts;
    if (Array.isArray(jobData.pool)) {
      pool = jobData.pool;
      pool_is_full = Boolean(jobData.pool_is_full);
    }
  } else {
    throw new Error(`[SentimentWorker] Unrecognized job data payload in job ${job?.id}`);
  }

  if (!pool) {
    const fetched = await getNarrativePool(trend_label, cacheRedis, db);
    pool = fetched.pool;
    pool_is_full = fetched.pool_is_full;
  }

  if (posts.length === 0) {
    return {
      category: 'sentiment',
      trend_label,
      result: 'neutral',
      score: 0,
      distribution: null,
      affect: null,
      narrative: null,
      proposedNarrative: null,
      batches: [],
      narratives: [],
      eventAssociations: [],
      meta: {
        status: 'empty_batch',
        model: 'jev-1.13.0',
        relevanceIsEstimate: true,
        reprocessed: false,
        batchCount: 0,
        batchSize: NARRATIVE_BATCH_SIZE,
      },
    };
  }

  const normTrendKey = normalizeNarrativeKey(trend_label);
  const sentimentCacheKey = normTrendKey ? `sentiment_cache:${normTrendKey}` : null;
  const { selectedIds, poolSig } = buildCollectionSignature(posts, pool);

  // Short-circuit identical/near-identical repeat collections within TTL to avoid redundant JEV calls
  if (!options.bypassCache && sentimentCacheKey && posts.length >= 6 && typeof cacheRedis?.get === 'function') {
    try {
      const rawCached = await cacheRedis.get(sentimentCacheKey);
      if (rawCached) {
        const cached = JSON.parse(rawCached);
        const ageMs = Date.now() - Number(cached?.savedAt || 0);
        const overlap = computeIdOverlapRatio(selectedIds, cached?.postIds);
        const cachedNarratives = cached?.resultPayload?.narratives || [];
        if (
          cached?.resultPayload &&
          ageMs <= SENTIMENT_CACHE_TTL_S * 1000 &&
          cached.poolSig === poolSig &&
          pool.length >= MIN_TREND_NARRATIVES &&
          cachedNarratives.length >= 1 &&
          overlap >= SENTIMENT_OVERLAP_THRESHOLD
        ) {
          const validPostIds = new Set(posts.map((p) => String(p.postId || '')).filter(Boolean));
          const payloadCopy = JSON.parse(JSON.stringify(cached.resultPayload));
          const existingAssoc = Array.isArray(payloadCopy.eventAssociations)
            ? payloadCopy.eventAssociations.filter((a) => validPostIds.has(String(a.postId)))
            : [];
          const coveredIds = new Set(existingAssoc.map((a) => String(a.postId)));
          const narCandidates = pool.slice(0, NARRATIVE_MAX_CANDIDATES);
          const summaryByNarId = new Map(
            cachedNarratives.map((n) => [String(n.id), n])
          );
          const missingPosts = posts.filter((p) => {
            const pid = String(p.postId || '');
            return pid && !coveredIds.has(pid);
          });

          let deltaDecisions = null;
          let deltaGeminiCalls = 0;
          if (
            missingPosts.length > 0 &&
            DECISION_POST_LINKING &&
            (!options.jevClient || options.useGeminiDecision) &&
            narCandidates.length >= 1
          ) {
            try {
              const deltaRes = await refinePostsWithGeminiDecisions({
                trendLabel: trend_label,
                posts: missingPosts,
                candidatePool: narCandidates,
                taxonomy: TAXONOMY,
                cacheRedis,
                maxPosts: POST_REFINEMENT_LIMIT,
                chunkSize: POST_REFINEMENT_CHUNK_SIZE,
              });
              if (deltaRes?.byPostId) {
                deltaDecisions = deltaRes.byPostId;
                deltaGeminiCalls = Number(deltaRes.apiCallsMade || 0);
              }
            } catch {
              // Non-fatal: fall back to matched narrative summary metrics
            }
          }

          for (const post of missingPosts) {
            const pid = String(post.postId || '');
            const deep = deltaDecisions?.get(pid);
            if (deep && !deep.isOnTopic) continue;

            let bestNar = deep?.narrativeId
              ? narCandidates.find((n) => String(n.id) === String(deep.narrativeId)) || null
              : null;
            let bestScore = bestNar ? Math.max(deep.onTopicProb || 0.5, deep.narrativeConfidence || 0.5) : 0;

            if (!bestNar) {
              for (const nar of narCandidates) {
                const s = scoreEventToNarrative(post, nar, null);
                if (s > bestScore) {
                  bestScore = s;
                  bestNar = nar;
                }
              }
            }
            if (bestNar && bestScore >= 0.35) {
              const narSummary = summaryByNarId.get(String(bestNar.id));
              existingAssoc.push({
                postId: pid,
                narrativeId: bestNar.id,
                relevance: Number(bestScore.toFixed(3)),
                sentimentLabel: deep?.sentimentLabel || narSummary?.sentimentResult || payloadCopy.result || 'mixed',
                stance: deep?.stance || narSummary?.stance || payloadCopy.narrative?.stance?.label || 'neutral',
                isEstimate: !deep,
              });
            }
          }
          payloadCopy.eventAssociations = existingAssoc;
          payloadCopy.meta = {
            ...(payloadCopy.meta || {}),
            collectionId,
            jevCalls: 0,
            geminiDecisionCalls: deltaGeminiCalls,
            llmCalls: 0,
            cacheHit: true,
            cacheOverlap: Number(overlap.toFixed(3)),
            latencyMs: Date.now() - startedAtMs,
          };
          return payloadCopy;
        }
      }
    } catch (cacheErr) {
      console.warn(`[SentimentWorker] Sentiment cache read warning:`, cacheErr.message);
    }
  }

  let jevCalls = 0;
  let geminiDecisionCalls = 0;
  let llmCalls = 0;
  let proposedCount = 0;
  let spamFilteredCount = 0;
  let postRefined = false;
  const clusterHintMap = new Map(); // narrativeId -> Set<postId>
  let firstProposedText = null;

  try {
    // ----------------------------------------------------------------------
    // PROACTIVE MULTI-ANGLE DISCOVERY (avoids freezing at 1 umbrella narrative)
    // ----------------------------------------------------------------------
    if (
      NARRATIVE_FALLBACK_ENABLED &&
      !pool_is_full &&
      pool.length < MIN_TREND_NARRATIVES &&
      posts.length >= 6
    ) {
      try {
        const balancedAll = orderPostsBalanced(posts);
        const diverseSample =
          balancedAll.length <= 28
            ? balancedAll
            : [
                ...balancedAll.slice(0, 14),
                ...balancedAll.slice(Math.floor(balancedAll.length / 2) - 5, Math.floor(balancedAll.length / 2) + 2),
                ...balancedAll.slice(-7),
              ];
        const discoveryState = buildBatchState(trend_label, diverseSample);
        llmCalls++;
        const rawDiscovery = await executeLLMWithRotation(pool, discoveryState, cacheRedis, {
          forceMultiAngle: true,
        });
        const decision = parseLLMFallbackDecision(rawDiscovery);
        const rawClusters =
          decision.decision === 'multi' && Array.isArray(decision.clusters)
            ? decision.clusters
            : decision.decision === 'new' && decision.newNarrative
              ? [{ title: decision.title, newNarrative: decision.newNarrative, keywords: decision.keywords }]
              : [];

        for (const cluster of rawClusters.slice(0, 4)) {
          const candText = (cluster.newNarrative || cluster.narrative || '').trim();
          if (candText.length < 12) continue;
          let targetNar = cluster.narrativeId
            ? pool.find((p) => String(p.id) === String(cluster.narrativeId))
            : null;
          if (!targetNar && !pool_is_full) {
            targetNar = await persistNewNarrative(trend_label, candText, cacheRedis, db, {
              title: cluster.title,
              keywords: cluster.keywords,
            });
            if (!pool.some((p) => p.id === targetNar.id)) {
              pool.push(targetNar);
              proposedCount++;
              if (!firstProposedText) firstProposedText = targetNar.narrative_text;
            }
          }
          if (targetNar && Array.isArray(cluster.eventIds)) {
            if (!clusterHintMap.has(targetNar.id)) clusterHintMap.set(targetNar.id, new Set());
            const set = clusterHintMap.get(targetNar.id);
            for (const eid of cluster.eventIds) set.add(String(eid));
          }
        }
        pool_is_full = pool.length >= NARRATIVE_CAP;
      } catch (discErr) {
        console.warn(`[SentimentWorker] Multi-angle discovery fallback warning:`, discErr.message);
      }
    }

    // ----------------------------------------------------------------------
    // CONFIGURABLE BATCH SPLITTING & PER-BATCH JEV CLASSIFICATION
    // ----------------------------------------------------------------------
    const batches = splitPostsIntoBatches(posts, NARRATIVE_BATCH_SIZE);
    const batchResults = [];
    const hasInjectedJevClient = Boolean(options.jevClient);

    for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
      const batchPosts = batches[batchIdx];
      const batchState = buildBatchState(trend_label, batchPosts);
      const activePool = selectCandidatePoolForBatch(pool, batchPosts, NARRATIVE_MAX_CANDIDATES);

      const jevResponse = await evaluateBatchWithHybridRouter({
        batchState,
        candidatePool: activePool,
        taxonomy: TAXONOMY,
        stanceTopK: STANCE_TOP_K,
        buildJevQuestions,
        jevClient,
        withRetry,
        cacheRedis,
        hasInjectedJevClient,
        forceGeminiDecision: Boolean(options.useGeminiDecision),
      });

      if (jevResponse.usedProvider === 'gemini-decision-1') {
        geminiDecisionCalls++;
      } else {
        jevCalls++;
      }

      const sentimentResult = jevResponse.answers.sentiment?.choice || null;
      const sentimentScore = jevResponse.answers.sentiment?.confidence ?? null;
      const distribution = jevResponse.answers.sentiment?.probabilities || null;
      const affect = TAXONOMY.affect.reduce(
        (acc, a) => ({ ...acc, [a]: jevResponse.answers[`affect_${a}`]?.noul || 0 }),
        {}
      );

      const topText = jevResponse.answers.narrative?.choice;
      const topProb = jevResponse.answers.narrative?.confidence ?? 0;
      const batchStanceChoice = jevResponse.answers.stance?.choice ?? null;
      const batchStanceProb = jevResponse.answers.stance?.confidence ?? null;
      const batchNarrativeRel = jevResponse.answers.narrative_relevance?.noul;

      let chosenNarrative = null;
      let chosenRelevance = null;
      let chosenStance = { label: null, probability: null };
      let batchStatus = 'mixed';
      let matchSource = jevResponse.usedProvider === 'gemini-decision-1' ? 'gemini_decision' : 'jev';

      const candidate =
        topText && topText !== 'none_of_these'
          ? activePool.find((p) => p.narrative_text === topText)
          : null;
      const candidateRel = candidate
        ? (batchNarrativeRel ?? jevResponse.answers[`relevance_${candidate.id}`]?.noul ?? 0.65)
        : 0;

      if (candidate && topProb >= NARRATIVE_MATCH_THRESHOLD && candidateRel >= NARRATIVE_RELEVANCE_THRESHOLD) {
        chosenNarrative = candidate;
        chosenRelevance = candidateRel;
        chosenStance = {
          label: jevResponse.answers[`stance_${candidate.id}`]?.choice ?? batchStanceChoice,
          probability: jevResponse.answers[`stance_${candidate.id}`]?.confidence ?? batchStanceProb,
        };
        batchStatus = 'matched';
      } else if (NARRATIVE_FALLBACK_ENABLED && !pool_is_full) {
        // Unmatched or ambiguous batch: consult LLM fallback (handles existing, single new, or multi clusters)
        let llmDecision = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            llmCalls++;
            const rawLlm = await executeLLMWithRotation(pool, batchState, cacheRedis);
            llmDecision = parseLLMFallbackDecision(rawLlm);
            break;
          } catch {
            // retry once
          }
        }

        if (llmDecision?.decision === 'existing') {
          const existing = pool.find((p) => String(p.id) === String(llmDecision.narrativeId));
          if (existing) {
            chosenNarrative = existing;
            chosenRelevance = jevResponse.answers[`relevance_${existing.id}`]?.noul ?? batchNarrativeRel ?? 0.72;
            chosenStance = {
              label: jevResponse.answers[`stance_${existing.id}`]?.choice ?? llmDecision.stance ?? batchStanceChoice,
              probability: jevResponse.answers[`stance_${existing.id}`]?.confidence ?? batchStanceProb,
            };
            batchStatus = 'matched';
            matchSource = 'llm';
          }
        } else if (llmDecision?.decision === 'new' && llmDecision.newNarrative) {
          const newNar = await persistNewNarrative(trend_label, llmDecision.newNarrative, cacheRedis, db, {
            title: llmDecision.title,
            keywords: llmDecision.keywords,
          });
          if (!pool.some((p) => p.id === newNar.id)) {
            pool.push(newNar);
            proposedCount++;
          }
          if (!firstProposedText) firstProposedText = newNar.narrative_text;
          chosenNarrative = newNar;
          chosenRelevance = 0.78;
          chosenStance = {
            label: llmDecision.stance || batchStanceChoice || 'neutral',
            probability: batchStanceProb ?? 0.78,
          };
          batchStatus = 'proposed';
          matchSource = 'llm';
        } else if (llmDecision?.decision === 'multi' && Array.isArray(llmDecision.clusters)) {
          for (const cluster of llmDecision.clusters.slice(0, 3)) {
            const cText = (cluster.newNarrative || cluster.narrative || '').trim();
            if (cText.length < 12) continue;
            let targetNar = cluster.narrativeId
              ? pool.find((p) => String(p.id) === String(cluster.narrativeId))
              : null;
            if (!targetNar && !pool_is_full) {
              targetNar = await persistNewNarrative(trend_label, cText, cacheRedis, db, {
                title: cluster.title,
                keywords: cluster.keywords,
              });
              if (!pool.some((p) => p.id === targetNar.id)) {
                pool.push(targetNar);
                proposedCount++;
              }
              if (!firstProposedText) firstProposedText = targetNar.narrative_text;
            }
            if (targetNar) {
              if (!chosenNarrative) chosenNarrative = targetNar;
              if (Array.isArray(cluster.eventIds)) {
                if (!clusterHintMap.has(targetNar.id)) clusterHintMap.set(targetNar.id, new Set());
                const set = clusterHintMap.get(targetNar.id);
                for (const eid of cluster.eventIds) set.add(String(eid));
              }
            }
          }
          if (chosenNarrative) {
            chosenRelevance = 0.7;
            chosenStance = { label: llmDecision.clusters[0]?.stance || 'neutral', probability: 0.75 };
            batchStatus = 'proposed';
            matchSource = 'llm';
          }
        } else if (candidate) {
          // Low-confidence top candidate preserved as mixed fallback reference without forcing matched status
          batchStatus = topText === 'none_of_these' ? 'unmatched' : 'mixed';
        }
      }

      batchResults.push({
        batchIndex: batchIdx,
        status: batchStatus,
        source: matchSource,
        primaryNarrativeId: chosenNarrative?.id || null,
        primaryNarrativeText: chosenNarrative?.narrative_text || null,
        confidence: chosenNarrative ? (matchSource === 'llm' ? 0.95 : topProb) : topProb,
        relevance: chosenRelevance,
        stance: chosenStance,
        result: sentimentResult,
        score: sentimentScore,
        distribution,
        affect,
        eventIds: batchPosts.map((p) => p.postId).filter(Boolean),
      });
    }

    // ----------------------------------------------------------------------
    // EVIDENCE-AWARE EVENT-TO-NARRATIVE ASSOCIATIONS & PER-NARRATIVE METRICS
    // ----------------------------------------------------------------------
    const batchForEvent = new Map();
    for (const br of batchResults) {
      for (const eid of br.eventIds) batchForEvent.set(String(eid), br);
    }

    const eventAssociations = [];
    const activeNarratives = pool.slice(0, NARRATIVE_MAX_CANDIDATES);

    let deepPostDecisions = null;
    if (
      DECISION_POST_LINKING &&
      (!hasInjectedJevClient || options.useGeminiDecision) &&
      activeNarratives.length >= 1 &&
      posts.length >= 4
    ) {
      try {
        const deepRes = await refinePostsWithGeminiDecisions({
          trendLabel: trend_label,
          posts: orderPostsBalanced(posts).slice(0, POST_REFINEMENT_LIMIT),
          candidatePool: activeNarratives,
          taxonomy: TAXONOMY,
          cacheRedis,
          maxPosts: POST_REFINEMENT_LIMIT,
          chunkSize: POST_REFINEMENT_CHUNK_SIZE,
          bypassCache: Boolean(options.bypassCache),
        });
        if (deepRes?.byPostId) {
          deepPostDecisions = deepRes.byPostId;
          spamFilteredCount = deepRes.spamFilteredCount || 0;
          postRefined = true;
          geminiDecisionCalls += Number(deepRes.apiCallsMade ?? (deepRes.cacheHits > 0 ? 0 : 1));
        }
      } catch (deepErr) {
        console.warn(`[SentimentWorker] Deep per-post Gemini Decision skipped (${deepErr.message}); using heuristic linker.`);
      }
    }

    for (const post of posts) {
      if (!post.postId) continue;
      const pid = String(post.postId);
      const batchInfo = batchForEvent.get(pid);
      const deep = deepPostDecisions?.get(pid);

      // Filter off-topic / spam / hashtag-hijacked posts when deep decision verified they don't belong
      if (deep && !deep.isOnTopic) {
        continue;
      }

      let bestNar = null;
      let bestScore = 0;
      let usedDeepNar = false;

      if (deep?.narrativeId) {
        const deepMatchedNar = activeNarratives.find((n) => String(n.id) === String(deep.narrativeId));
        if (deepMatchedNar && deep.narrativeConfidence >= 0.35) {
          bestNar = deepMatchedNar;
          bestScore = Math.max(deep.onTopicProb || 0.5, deep.narrativeConfidence);
          usedDeepNar = true;
        }
      }

      if (!bestNar) {
        for (const nar of activeNarratives) {
          const hintSet = clusterHintMap.get(nar.id);
          let relScore = scoreEventToNarrative(post, nar, hintSet);
          if (batchInfo?.primaryNarrativeId === nar.id) {
            relScore = Math.max(relScore, 0.56);
          }
          if (relScore > bestScore) {
            bestScore = relScore;
            bestNar = nar;
          }
        }
      }

      // Preserve incidental/noisy events at trend level only; associate when meaningfully linked
      if (bestNar && bestScore >= 0.35) {
        const matchedNarBatch = batchResults.find((b) => b.primaryNarrativeId === bestNar.id);
        eventAssociations.push({
          postId: pid,
          narrativeId: bestNar.id,
          relevance: Number(bestScore.toFixed(3)),
          sentimentLabel: deep?.sentimentLabel || matchedNarBatch?.result || batchInfo?.result || 'mixed',
          stance: deep?.stance || matchedNarBatch?.stance?.label || batchInfo?.stance?.label || 'neutral',
          isEstimate: !deep,
        });
      }
    }

    // Build per-narrative sentiment & affect rollups from classified posts + batch baselines
    const narrativeSummaries = [];
    for (const nar of activeNarratives) {
      const assignedBatches = batchResults.filter((b) => b.primaryNarrativeId === nar.id);
      const linkedEvents = eventAssociations.filter((a) => a.narrativeId === nar.id);
      if (assignedBatches.length === 0 && linkedEvents.length === 0 && activeNarratives.length > 1) {
        continue;
      }

      const relevantBatches =
        assignedBatches.length > 0
          ? assignedBatches
          : batchResults.filter((b) =>
              b.eventIds.some((eid) => linkedEvents.some((le) => le.postId === eid))
            );
      const sourceBatches = relevantBatches.length > 0 ? relevantBatches : batchResults;

      const narAffect = averageObjects(
        sourceBatches.map((b) => b.affect).filter(Boolean),
        TAXONOMY.affect
      );
      const narDist = averageObjects(
        sourceBatches.map((b) => b.distribution).filter(Boolean),
        Object.keys(TAXONOMY.sentiment)
      );
      const leadBatch = assignedBatches[0] || sourceBatches[0];
      const narResult = dominantFromPostAssociations(
        linkedEvents,
        'sentimentLabel',
        dominantSentimentFromDist(narDist, leadBatch?.result)
      );
      const narStance = dominantFromPostAssociations(
        linkedEvents,
        'stance',
        leadBatch?.stance?.label || 'neutral'
      );

      narrativeSummaries.push({
        id: nar.id,
        title: deriveNarrativeTitle(nar.narrative_text, nar.title),
        description: nar.narrative_text,
        keywords: Array.isArray(nar.keywords) ? nar.keywords : [],
        batchVolume: assignedBatches.reduce((s, b) => s + b.eventIds.length, 0),
        relevantEventCount: linkedEvents.length,
        eventIds: linkedEvents.map((le) => le.postId),
        sentimentResult: narResult,
        stance: narStance,
        affect: narAffect,
        distribution: narDist,
      });
    }

    // Aggregate collection-level affect, distribution, and primary narrative
    const aggAffect = averageObjects(batchResults.map((b) => b.affect).filter(Boolean), TAXONOMY.affect);
    const aggDist = averageObjects(batchResults.map((b) => b.distribution).filter(Boolean), Object.keys(TAXONOMY.sentiment));
    const scoreVals = batchResults.map((b) => b.score).filter((s) => typeof s === 'number');
    const avgScore =
      scoreVals.length > 0
        ? Number((scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length).toFixed(3))
        : null;
    const primaryBatch =
      batchResults.find((b) => b.primaryNarrativeId) || batchResults[0] || null;
    const primarySummary =
      narrativeSummaries.sort((a, b) => b.relevantEventCount - a.relevantEventCount)[0] || null;

    const leadNarrative = primaryBatch?.primaryNarrativeId
      ? {
          id: primaryBatch.primaryNarrativeId,
          text: primaryBatch.primaryNarrativeText,
          confidence: primaryBatch.confidence,
          source: primaryBatch.source,
          relevance: primaryBatch.relevance,
          stance: primaryBatch.stance,
        }
      : primarySummary
        ? {
            id: primarySummary.id,
            text: primarySummary.description,
            confidence: avgScore ?? 0.75,
            source: 'jev',
            relevance: 0.7,
            stance: { label: primarySummary.stance, probability: avgScore ?? 0.75 },
          }
        : null;

    const resultPayload = {
      category: 'sentiment',
      trend_label,
      result: dominantSentimentFromDist(aggDist, primaryBatch?.result),
      score: avgScore,
      distribution: aggDist,
      affect: aggAffect,
      narrative: leadNarrative,
      proposedNarrative: firstProposedText,
      batches: batchResults,
      narratives: narrativeSummaries,
      eventAssociations,
      meta: {
        status: 'ok',
        model:
          geminiDecisionCalls > 0 && jevCalls === 0
            ? 'gemini-decision-1'
            : geminiDecisionCalls > 0 && jevCalls > 0
              ? 'hybrid(gemini-decision-1+jev-1.13.0)'
              : 'jev-1.13.0',
        relevanceIsEstimate: !postRefined,
        postRefined,
        spamFiltered: spamFilteredCount,
        reprocessed: false,
        cacheHit: false,
        collectionId,
        batchCount: batchResults.length,
        batchSize: NARRATIVE_BATCH_SIZE,
        jevCalls,
        geminiDecisionCalls,
        llmCalls,
        matchedBatches: batchResults.filter((b) => b.status === 'matched').length,
        mixedBatches: batchResults.filter((b) => b.status === 'mixed' || b.status === 'unmatched').length,
        proposedNarratives: proposedCount,
        latencyMs: Date.now() - startedAtMs,
      },
    };

    if (sentimentCacheKey && posts.length >= 6 && narrativeSummaries.length > 0 && typeof cacheRedis?.set === 'function') {
      try {
        const finalPoolSig = (pool || [])
          .map((p) => String(p.id || ''))
          .filter(Boolean)
          .sort()
          .join(',');
        await cacheRedis.set(
          sentimentCacheKey,
          JSON.stringify({
            savedAt: Date.now(),
            poolSig: finalPoolSig,
            postIds: selectedIds,
            resultPayload,
          }),
          'EX',
          SENTIMENT_CACHE_TTL_S
        );
      } catch (cacheWriteErr) {
        console.warn(`[SentimentWorker] Sentiment cache write warning:`, cacheWriteErr.message);
      }
    }

    return resultPayload;
  } catch (error) {
    console.error('🚨 JEV API ERROR:', error.response?.data || error.message || error);
    return {
      category: 'sentiment',
      trend_label,
      result: null,
      score: null,
      distribution: null,
      affect: null,
      narrative: null,
      proposedNarrative: null,
      batches: [],
      narratives: [],
      eventAssociations: [],
      meta: {
        status: 'jev_failed',
        model: 'jev-1.13.0',
        relevanceIsEstimate: true,
        reprocessed: false,
        collectionId,
        jevCalls,
        geminiDecisionCalls,
        llmCalls,
        latencyMs: Date.now() - startedAtMs,
      },
    };
  }
}

// ============================================================================
// WORKER FACTORY & LAZY EXPORT
// ============================================================================

/**
 * Creates and returns an active BullMQ Worker listening on `SentimentQueue`.
 * Used for standalone execution or integration into external runners.
 *
 * @param {object} options - Worker options ({ connection, concurrency, cacheRedis, db, jevClient })
 * @returns {Worker} Initialized BullMQ Worker instance
 */
export function createSentimentWorker(options = {}) {
  const connection = options.connection || new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: null });
  const concurrency = options.concurrency || WORKER_CONCURRENCY;

  return new Worker('SentimentQueue', async (job) => {
    return await processSentimentJob(job, options);
  }, { 
    connection, 
    concurrency 
  });
}

/**
 * Lazy proxy export for `sentimentWorker`.
 * Allows direct imports like `import { sentimentWorker } from './sentimentWorker.js'`
 * without prematurely creating background connections or hanging test runners.
 */
let standaloneWorker = null;
export const sentimentWorker = new Proxy({}, {
  get(target, prop) {
    if (!standaloneWorker) {
      standaloneWorker = createSentimentWorker();
    }
    return standaloneWorker[prop];
  }
});

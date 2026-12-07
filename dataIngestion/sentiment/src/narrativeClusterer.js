/**
 * ============================================================================
 * NARRATIVE CLUSTERING ENGINE (pgvector DP-Means + Selective JEV Tie-Breaker)
 * ============================================================================
 *
 * Groups narratives across trends into canonical `narrative_pools` using:
 *   1. L2-normalized 768-dim `gemini-embedding-001` vectors stored in Postgres (`pgvector`).
 *   2. Unbounded online DP-Means clustering with incremental centroids (`sum_embedding`).
 *   3. Selective hybrid decision (`gemini-decision-1` -> `jev-1.13.0` failover) ONLY for
 *      ambiguous boundary matches or close top-2 pool ties.
 *   4. Periodic LLM theme labeling (`gemini-3.5-flash-lite`) & near-duplicate pool merges.
 */

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { TypeSafeClient } from '@typesafe-ai/sdk';
import { callGeminiDecision } from './decisionClient.js';

const require = createRequire(import.meta.url);
const {
  EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
  l2Normalize,
  callGeminiText,
  embedTextsWithGemini,
} = require('../../geminiClient.js');

export const DEFAULT_EMBEDDING_VERSION = process.env.NARRATIVE_EMBEDDING_VERSION || 'v1';
export const DEFAULT_HIGH_THRESHOLD = parseFloat(process.env.NARRATIVE_CLUSTER_HIGH_THRESHOLD || '0.905');
export const DEFAULT_LOW_THRESHOLD = parseFloat(process.env.NARRATIVE_CLUSTER_LOW_THRESHOLD || '0.845');
export const DEFAULT_AMBIGUOUS_MARGIN = parseFloat(process.env.NARRATIVE_CLUSTER_MARGIN || '0.025');
export const DEFAULT_MERGE_THRESHOLD = parseFloat(process.env.NARRATIVE_POOL_MERGE_THRESHOLD || '0.905');
export const REDIS_ASSIGN_PREFIX = 'aperture:nar_cluster:';
export const REDIS_ASSIGN_TTL_S = 7 * 24 * 3600;

export function buildNarrativeEmbeddingText(narrative) {
  const title = String(narrative?.title || '').trim();
  const description = String(narrative?.description || '').trim();
  const keywords = Array.isArray(narrative?.keywords)
    ? narrative.keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 10)
    : [];
  const parts = [];
  if (title) parts.push(`Title: ${title}`);
  if (description) parts.push(`Narrative: ${description}`);
  if (keywords.length > 0) parts.push(`Keywords: ${keywords.join(', ')}`);
  return parts.join('\n').trim();
}

export function computeContentHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 32);
}

export function toPgVectorLiteral(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return '[]';
  return `[${vec.map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(7) : '0')).join(',')}]`;
}

export function parsePgVectorLiteral(str) {
  if (Array.isArray(str)) return str.map(Number);
  const cleaned = String(str || '').trim().replace(/^\[|\]$/g, '');
  if (!cleaned) return [];
  return cleaned.split(',').map((v) => Number(v) || 0);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function computeCentroidFromSum(sumVec, fallbackVec = []) {
  const src = Array.isArray(sumVec) && sumVec.length > 0 ? sumVec : fallbackVec;
  return l2Normalize(src);
}

export function mergeKeywordLists(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const k = String(raw || '').trim();
      const lower = k.toLowerCase();
      if (!k || seen.has(lower)) continue;
      seen.add(lower);
      out.push(k);
      if (out.length >= 12) return out;
    }
  }
  return out;
}

export function computeKeywordOverlap(kwA, kwB) {
  const setA = new Set((Array.isArray(kwA) ? kwA : []).map((k) => String(k || '').toLowerCase().trim()).filter(Boolean));
  const setB = new Set((Array.isArray(kwB) ? kwB : []).map((k) => String(k || '').toLowerCase().trim()).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let hits = 0;
  for (const item of setA) {
    if (setB.has(item)) hits++;
  }
  return hits / Math.min(setA.size, setB.size);
}

const STEM_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'of', 'in', 'on', 'to', 'over', 'with',
  'by', 'from', 'around', 'about', 'amid', 'across', 'after', 'during',
  'concentrated', 'coordinated', 'widespread', 'massive', 'intense', 'heated',
  'ongoing', 'online', 'viral', 'automated', 'general', 'miscellaneous',
  'discussions', 'discussion', 'debates', 'debate', 'chatter', 'updates', 'update',
  'posts', 'post', 'trends', 'trend', 'miscellaneous', 'unrelated', 'spamming',
]);

export function normalizeNarrativeStemTokens(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length >= 2 && !STEM_STOPWORDS.has(tok))
    .map((tok) => (tok.length > 4 && tok.endsWith('s') && !tok.endsWith('ss') ? tok.slice(0, -1) : tok));
}

export function computeStemSimilarity(labelA, labelB) {
  const toksA = new Set(normalizeNarrativeStemTokens(labelA));
  const toksB = new Set(normalizeNarrativeStemTokens(labelB));
  if (toksA.size === 0 || toksB.size === 0) return 0;
  let shared = 0;
  for (const t of toksA) {
    if (toksB.has(t)) shared++;
  }
  const minLen = Math.min(toksA.size, toksB.size);
  const unionLen = new Set([...toksA, ...toksB]).size;
  const overlapCoeff = minLen > 0 ? shared / minLen : 0;
  const jaccard = unionLen > 0 ? shared / unionLen : 0;
  return Number(((overlapCoeff * 0.65) + (jaccard * 0.35)).toFixed(4));
}

function clampNumeric(val, min = 0, max = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/**
 * Ensures embeddings exist in `narrative_embeddings` for a batch of narratives.
 * Skips any rows whose `content_hash` + `embedding_model` + `embedding_version` match.
 */
export async function ensureNarrativeEmbeddingsBatch({
  narratives,
  pool,
  embeddingModel = EMBEDDING_MODEL,
  embeddingVersion = DEFAULT_EMBEDDING_VERSION,
  dimensions = EMBEDDING_DIMENSIONS,
}) {
  if (!Array.isArray(narratives) || narratives.length === 0) {
    return { embeddedMap: new Map(), generated: 0, skipped: 0, failed: 0 };
  }

  const ids = narratives.map((n) => n.id);
  const existingRes = await pool.query(
    `
      SELECT narrative_id, embedding::text AS embedding_text, embedding_model, embedding_version, content_hash
      FROM narrative_embeddings
      WHERE narrative_id = ANY($1::uuid[])
    `,
    [ids]
  );

  const existingById = new Map();
  for (const row of existingRes.rows) {
    existingById.set(row.narrative_id, row);
  }

  const embeddedMap = new Map();
  const toEmbed = [];

  for (const nar of narratives) {
    const text = buildNarrativeEmbeddingText(nar);
    if (!text) continue;
    const hash = computeContentHash(text);
    const prev = existingById.get(nar.id);
    if (
      prev &&
      prev.content_hash === hash &&
      prev.embedding_model === embeddingModel &&
      prev.embedding_version === embeddingVersion
    ) {
      const vec = l2Normalize(parsePgVectorLiteral(prev.embedding_text));
      if (vec.length === dimensions) {
        embeddedMap.set(nar.id, { embedding: vec, contentHash: hash, cached: true });
        continue;
      }
    }
    toEmbed.push({ nar, text, hash });
  }

  let generated = 0;
  let failed = 0;

  if (toEmbed.length > 0) {
    const embedRes = await embedTextsWithGemini({
      texts: toEmbed.map((x) => x.text),
      taskType: 'CLUSTERING',
      dimensions,
      opLabel: 'embed_narratives',
    });

    if (!embedRes.ok || embedRes.embeddings.length !== toEmbed.length) {
      failed = toEmbed.length;
      return {
        embeddedMap,
        generated,
        skipped: embeddedMap.size,
        failed,
        error: embedRes.reason || 'embedding_unavailable',
      };
    }

    for (let i = 0; i < toEmbed.length; i++) {
      const { nar, hash } = toEmbed[i];
      const vec = embedRes.embeddings[i];
      const vecLiteral = toPgVectorLiteral(vec);
      await pool.query(
        `
          INSERT INTO narrative_embeddings (
            narrative_id, embedding, embedding_model, embedding_version,
            dimensions, is_normalized, content_hash, created_at, updated_at
          )
          VALUES ($1, $2::vector, $3, $4, $5, TRUE, $6, NOW(), NOW())
          ON CONFLICT (narrative_id)
          DO UPDATE SET
            embedding = EXCLUDED.embedding,
            embedding_model = EXCLUDED.embedding_model,
            embedding_version = EXCLUDED.embedding_version,
            dimensions = EXCLUDED.dimensions,
            is_normalized = TRUE,
            content_hash = EXCLUDED.content_hash,
            updated_at = NOW()
        `,
        [nar.id, vecLiteral, embeddingModel, embeddingVersion, dimensions, hash]
      );
      embeddedMap.set(nar.id, { embedding: vec, contentHash: hash, cached: false });
      generated++;
    }
  }

  return { embeddedMap, generated, skipped: embeddedMap.size - generated, failed };
}

/**
 * Selective tie-breaker using `gemini-decision-1` (fast multi-key hybrid router)
 * with clean JEV (`jev-1.13.0`) failover when borderline similarity sits in [low, high).
 */
export async function runBoundaryTieBreaker({
  narrative,
  candidates,
  cacheRedis = null,
  preferProvider = 'hybrid',
  timeoutMs = 12000,
}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: true, matchedPoolId: null, confidence: 1, provider: 'none' };
  }

  const criteria = {
    z_none_of_these: 'None of the candidate cross-trend themes match the same underlying story, claim, or issue.',
  };
  const validIds = new Set();
  for (const c of candidates.slice(0, 5)) {
    const id = String(c.id).trim();
    validIds.add(id);
    const label = String(c.label || '').trim();
    const desc = String(c.description || '').trim();
    criteria[id] = `${label}: ${desc}`.slice(0, 260);
  }

  const narKeywords = Array.isArray(narrative.keywords) ? narrative.keywords.join(', ') : '';
  const input = {
    candidate_narrative: {
      title: narrative.title,
      description: narrative.description,
      keywords: narKeywords,
      trend: narrative.trendLabel || undefined,
    },
    candidate_clusters: candidates.slice(0, 5).map((c) => ({
      id: c.id,
      label: c.label,
      description: c.description,
      cosine_similarity: Number(c.similarity || 0).toFixed(3),
      member_count: Number(c.narrative_count || 1),
    })),
  };

  const questions = {
    cluster_match: {
      type: 'choice',
      instructions:
        'Does the candidate narrative belong to the SAME underlying real-world topic, entity-story, policy, or claim as one of the candidate clusters (even if discussed under a different hashtag/trend)? Do NOT group unrelated people or separate news events simply because both share a generic pattern (e.g., two different leaders receiving birthday tributes, or unrelated regional crimes). Pick a cluster ID only when an intelligence analyst would genuinely track them as the same narrative; otherwise pick z_none_of_these.',
      criteria,
    },
  };

  if (preferProvider !== 'jev') {
    try {
      const res = await callGeminiDecision({ input, questions, cacheRedis, timeoutMs });
      const ans = res?.answers?.cluster_match;
      const chosen = String(ans?.choice || '').trim();
      const conf = clampNumeric(ans?.confidence ?? 0.5, 0, 1);
      const matchedPoolId = chosen !== 'z_none_of_these' && validIds.has(chosen) ? chosen : null;
      return { ok: true, matchedPoolId, confidence: conf, provider: 'gemini-decision-1' };
    } catch {
      if (preferProvider === 'gemini_only') {
        return { ok: false, matchedPoolId: null, confidence: 0, provider: 'gemini-decision-1' };
      }
    }
  }

  // JEV fallback
  if (!process.env.TYPESAFE_API_KEY) {
    return { ok: false, matchedPoolId: null, confidence: 0, provider: 'unavailable' };
  }
  try {
    const client = new TypeSafeClient({ timeout: timeoutMs, maxRetries: 0 });
    const jevRes = await client.systemOne({ state: input, questions });
    const ans = jevRes?.answers?.cluster_match;
    const chosen = String(ans?.choice || '').trim();
    const conf = clampNumeric(ans?.confidence ?? 0.5, 0, 1);
    const matchedPoolId = chosen !== 'z_none_of_these' && validIds.has(chosen) ? chosen : null;
    return { ok: true, matchedPoolId, confidence: conf, provider: 'jev-1.13.0' };
  } catch (err) {
    return {
      ok: false,
      matchedPoolId: null,
      confidence: 0,
      provider: 'jev-1.13.0',
      error: err?.message || 'jev_failed',
    };
  }
}

async function recordPoolingFailure(pool, narrativeId, stage, errorText) {
  try {
    await pool.query(
      `
        INSERT INTO narrative_pooling_failures (narrative_id, stage, attempts, last_error, dead_lettered, next_retry_at, created_at, updated_at)
        VALUES ($1, $2, 1, $3, FALSE, NOW() + INTERVAL '15 minutes', NOW(), NOW())
        ON CONFLICT (narrative_id)
        DO UPDATE SET
          stage = EXCLUDED.stage,
          attempts = narrative_pooling_failures.attempts + 1,
          last_error = EXCLUDED.last_error,
          dead_lettered = (narrative_pooling_failures.attempts + 1 >= 5),
          next_retry_at = NOW() + INTERVAL '30 minutes',
          updated_at = NOW()
      `,
      [narrativeId, stage, String(errorText || 'unknown_error').slice(0, 400)]
    );
  } catch {
    // Non-fatal failure log
  }
}

/**
 * Assigns a single narrative to the closest existing pool (DP-Means + selective tie-breaker)
 * or spawns a new `provisional` pool if no existing cluster fits.
 */
export async function assignNarrativeToCluster({
  narrative,
  embedding = null,
  pool,
  cacheRedis = null,
  embeddingModel = EMBEDDING_MODEL,
  embeddingVersion = DEFAULT_EMBEDDING_VERSION,
  dimensions = EMBEDDING_DIMENSIONS,
  highThreshold = DEFAULT_HIGH_THRESHOLD,
  lowThreshold = DEFAULT_LOW_THRESHOLD,
  ambiguousMargin = DEFAULT_AMBIGUOUS_MARGIN,
  skipTiebreaker = false,
  forceReassign = false,
  topK = 6,
}) {
  if (!narrative?.id) {
    return { ok: false, skipped: true, reason: 'invalid_narrative' };
  }

  // Fast Redis short-circuit in streaming mode
  if (cacheRedis && !forceReassign) {
    try {
      const cached = await cacheRedis.get(`${REDIS_ASSIGN_PREFIX}${narrative.id}`);
      if (cached) {
        return { ok: true, cached: true, poolId: cached, action: 'cached_skip' };
      }
    } catch {
      // Ignore Redis hiccups
    }
  }

  if (!forceReassign) {
    const existingMember = await pool.query(
      `SELECT pool_id FROM narrative_pool_memberships WHERE narrative_id = $1 AND is_active = TRUE LIMIT 1`,
      [narrative.id]
    );
    if (existingMember.rows.length > 0) {
      const existingPoolId = existingMember.rows[0].pool_id;
      if (cacheRedis) {
        cacheRedis.set(`${REDIS_ASSIGN_PREFIX}${narrative.id}`, existingPoolId, 'EX', REDIS_ASSIGN_TTL_S).catch(() => {});
      }
      return { ok: true, cached: false, poolId: existingPoolId, action: 'already_assigned' };
    }
  }

  // Obtain embedding if not supplied
  let vec = Array.isArray(embedding) && embedding.length === dimensions ? l2Normalize(embedding) : null;
  if (!vec) {
    const embBatch = await ensureNarrativeEmbeddingsBatch({
      narratives: [narrative],
      pool,
      embeddingModel,
      embeddingVersion,
      dimensions,
    });
    vec = embBatch.embeddedMap.get(narrative.id)?.embedding || null;
    if (!vec) {
      await recordPoolingFailure(pool, narrative.id, 'embedding', embBatch.error || 'embedding_unavailable');
      return { ok: false, skipped: true, reason: embBatch.error || 'embedding_unavailable' };
    }
  }

  const vecLiteral = toPgVectorLiteral(vec);

  // Query top-K active pools via HNSW cosine distance
  const candRes = await pool.query(
    `
      SELECT
        id,
        status,
        label,
        description,
        keywords,
        centroid_embedding::text AS centroid_text,
        sum_embedding,
        representative_narrative_ids,
        narrative_count,
        mean_cohesion,
        last_labeled_count,
        1 - (centroid_embedding <=> $1::vector) AS similarity
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND embedding_model = $2
        AND embedding_version = $3
      ORDER BY centroid_embedding <=> $1::vector ASC
      LIMIT $4
    `,
    [vecLiteral, embeddingModel, embeddingVersion, topK]
  );

  const candidates = candRes.rows.map((r) => ({
    ...r,
    similarity: Number(r.similarity || 0),
    narrative_count: Number(r.narrative_count || 0),
    mean_cohesion: r.mean_cohesion !== null ? Number(r.mean_cohesion) : 1,
  }));

  const top1 = candidates[0] || null;
  const top2 = candidates[1] || null;
  const sim1 = top1 ? top1.similarity : 0;
  const margin = top1 && top2 ? sim1 - top2.similarity : 1;

  let chosenPool = null;
  let chosenSim = 0;
  let assignmentMethod = 'new_provisional';
  let tiebreakMeta = { mode: 'dp_means', top1Sim: Number(sim1.toFixed(5)) };

  const top1StemMatch = candidates.find(
    (c) => c.similarity >= Math.max(0.82, lowThreshold - 0.025) && computeStemSimilarity(narrative.title, c.label) >= 0.78
  );

  if (top1 && sim1 >= highThreshold && margin >= ambiguousMargin) {
    // Clear, unambiguous cosine match
    chosenPool = top1;
    chosenSim = sim1;
    assignmentMethod = top1.status === 'established' ? 'established_match' : 'provisional_match';
    tiebreakMeta.decision = 'direct_high_threshold';
  } else if (top1StemMatch) {
    // Near-identical normalized stem (e.g. "Bot spam" vs "Concentrated bot spam")
    chosenPool = top1StemMatch;
    chosenSim = top1StemMatch.similarity;
    assignmentMethod = top1StemMatch.status === 'established' ? 'established_match' : 'provisional_match';
    tiebreakMeta.decision = 'canonical_stem_match';
  } else if (top1 && sim1 >= lowThreshold) {
    // Borderline gray zone OR close top-2 race -> optional JEV / Decision tie-breaker
    const eligible = candidates.filter((c) => c.similarity >= lowThreshold - 0.04);
    if (!skipTiebreaker && eligible.length > 0) {
      const tb = await runBoundaryTieBreaker({ narrative, candidates: eligible, cacheRedis });
      tiebreakMeta = {
        mode: 'tiebreaker',
        provider: tb.provider,
        confidence: Number((tb.confidence || 0).toFixed(4)),
        top1Sim: Number(sim1.toFixed(5)),
        margin: Number(margin.toFixed(5)),
      };
      if (tb.ok && tb.matchedPoolId && tb.confidence >= 0.55) {
        chosenPool = eligible.find((c) => c.id === tb.matchedPoolId) || null;
        if (chosenPool) {
          chosenSim = chosenPool.similarity;
          assignmentMethod = chosenPool.status === 'established' ? 'established_match' : 'provisional_match';
        }
      } else if (!tb.ok && sim1 >= highThreshold) {
        // Decision service unavailable, fall back gracefully to top1 if it cleared highThreshold
        chosenPool = top1;
        chosenSim = sim1;
        assignmentMethod = top1.status === 'established' ? 'established_match' : 'provisional_match';
        tiebreakMeta.fallback = 'high_threshold_on_tiebreak_error';
      }
    } else if (sim1 >= highThreshold) {
      chosenPool = top1;
      chosenSim = sim1;
      assignmentMethod = top1.status === 'established' ? 'established_match' : 'provisional_match';
    }
  }

  // Persist inside transaction so centroid + membership stay strictly atomic
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (forceReassign) {
      await client.query(
        `UPDATE narrative_pool_memberships SET is_active = FALSE, updated_at = NOW() WHERE narrative_id = $1 AND is_active = TRUE`,
        [narrative.id]
      );
    }

    let resultPoolId;
    let action;

    if (chosenPool) {
      // Lock target pool row to prevent concurrent centroid drift
      const lockRes = await client.query(
        `
          SELECT id, status, keywords, sum_embedding, centroid_embedding::text AS centroid_text,
                 representative_narrative_ids, narrative_count, mean_cohesion, last_labeled_count
          FROM narrative_pools
          WHERE id = $1
          FOR UPDATE
        `,
        [chosenPool.id]
      );
      const poolRow = lockRes.rows[0];
      const oldCount = Number(poolRow.narrative_count || 0);
      const oldSum = Array.isArray(poolRow.sum_embedding) && poolRow.sum_embedding.length === dimensions
        ? poolRow.sum_embedding.map(Number)
        : parsePgVectorLiteral(poolRow.centroid_text);

      const newSum = oldSum.map((val, i) => (Number(val) || 0) + (vec[i] || 0));
      const newCentroid = computeCentroidFromSum(newSum, vec);
      const newCount = oldCount + 1;
      const prevCohesion = poolRow.mean_cohesion !== null ? Number(poolRow.mean_cohesion) : chosenSim;
      const newMeanCohesion = clampNumeric(((prevCohesion * oldCount) + chosenSim) / newCount, 0, 1);

      const existingReps = Array.isArray(poolRow.representative_narrative_ids)
        ? poolRow.representative_narrative_ids
        : [];
      const nextReps = existingReps.includes(narrative.id)
        ? existingReps
        : existingReps.length < 5
        ? [...existingReps, narrative.id]
        : existingReps;

      // Check distinct trend coverage for promotion threshold
      const trendCovRes = await client.query(
        `
          SELECT COUNT(DISTINCT ntl.trend_id)::int AS trend_cnt
          FROM (
            SELECT narrative_id FROM narrative_pool_memberships WHERE pool_id = $1 AND is_active = TRUE
            UNION
            SELECT $2::uuid AS narrative_id
          ) m
          JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
        `,
        [chosenPool.id, narrative.id]
      );
      const distinctTrends = Number(trendCovRes.rows[0]?.trend_cnt || 0);

      const shouldPromote =
        poolRow.status === 'provisional' && (newCount >= 3 || (newCount >= 2 && distinctTrends >= 2));
      const nextStatus = shouldPromote ? 'established' : poolRow.status;
      const shouldRelabel =
        newCount === 2 || shouldPromote || (newCount - Number(poolRow.last_labeled_count || 0) >= 3);
      const nextKeywords = mergeKeywordLists(poolRow.keywords, narrative.keywords);

      await client.query(
        `
          UPDATE narrative_pools
          SET
            status = $2,
            keywords = $3::jsonb,
            sum_embedding = $4::double precision[],
            centroid_embedding = $5::vector,
            representative_narrative_ids = $6::jsonb,
            narrative_count = $7,
            mean_cohesion = $8,
            needs_relabel = CASE WHEN $9 THEN TRUE ELSE needs_relabel END,
            promoted_at = CASE WHEN $10 AND promoted_at IS NULL THEN NOW() ELSE promoted_at END,
            updated_at = NOW()
          WHERE id = $1
        `,
        [
          chosenPool.id,
          nextStatus,
          JSON.stringify(nextKeywords),
          newSum,
          toPgVectorLiteral(newCentroid),
          JSON.stringify(nextReps),
          newCount,
          newMeanCohesion.toFixed(5),
          shouldRelabel,
          shouldPromote,
        ]
      );

      await client.query(
        `
          INSERT INTO narrative_pool_memberships (
            narrative_id, pool_id, is_active, assigned_similarity,
            assignment_method, embedding_model, embedding_version,
            assignment_metadata, assigned_at, updated_at
          )
          VALUES ($1, $2, TRUE, $3, $4, $5, $6, $7::jsonb, NOW(), NOW())
        `,
        [
          narrative.id,
          chosenPool.id,
          clampNumeric(chosenSim, 0, 1).toFixed(5),
          assignmentMethod,
          embeddingModel,
          embeddingVersion,
          JSON.stringify(tiebreakMeta),
        ]
      );

      resultPoolId = chosenPool.id;
      action = shouldPromote ? 'assigned_and_promoted' : 'assigned';
    } else {
      // Spawn new provisional pool
      const newPoolId = crypto.randomUUID();
      const label = String(narrative.title || narrative.description || 'Untitled Narrative').trim().slice(0, 110);
      const description = String(narrative.description || '').trim();
      const keywords = mergeKeywordLists(narrative.keywords);

      await client.query(
        `
          INSERT INTO narrative_pools (
            id, canonical_pool_id, status, label, description, keywords,
            centroid_embedding, sum_embedding, embedding_model, embedding_version, dimensions,
            representative_narrative_ids, narrative_count, mean_cohesion,
            label_version, needs_relabel, last_labeled_at, last_labeled_count,
            created_at, updated_at
          )
          VALUES (
            $1, $1, 'provisional', $2, $3, $4::jsonb,
            $5::vector, $6::double precision[], $7, $8, $9,
            $10::jsonb, 1, 1.00000,
            1, FALSE, NOW(), 1,
            NOW(), NOW()
          )
        `,
        [
          newPoolId,
          label,
          description,
          JSON.stringify(keywords),
          vecLiteral,
          vec,
          embeddingModel,
          embeddingVersion,
          dimensions,
          JSON.stringify([narrative.id]),
        ]
      );

      await client.query(
        `
          INSERT INTO narrative_pool_memberships (
            narrative_id, pool_id, is_active, assigned_similarity,
            assignment_method, embedding_model, embedding_version,
            assignment_metadata, assigned_at, updated_at
          )
          VALUES ($1, $2, TRUE, 1.00000, 'new_provisional', $3, $4, $5::jsonb, NOW(), NOW())
        `,
        [
          narrative.id,
          newPoolId,
          embeddingModel,
          embeddingVersion,
          JSON.stringify(tiebreakMeta),
        ]
      );

      resultPoolId = newPoolId;
      chosenSim = 1;
      action = 'created_provisional';
    }

    // Clear any prior pooling failure row
    await client.query(`DELETE FROM narrative_pooling_failures WHERE narrative_id = $1`, [narrative.id]);
    await client.query('COMMIT');

    if (cacheRedis) {
      cacheRedis.set(`${REDIS_ASSIGN_PREFIX}${narrative.id}`, resultPoolId, 'EX', REDIS_ASSIGN_TTL_S).catch(() => {});
    }

    return {
      ok: true,
      poolId: resultPoolId,
      similarity: chosenSim,
      assignmentMethod,
      action,
      tiebreakMeta,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    await recordPoolingFailure(pool, narrative.id, 'assign', err?.message || 'assign_failed');
    return { ok: false, skipped: true, reason: err?.message || 'assign_failed' };
  } finally {
    client.release();
  }
}

/**
 * Synthesizes clean cross-trend titles & descriptions for multi-member pools
 * marked `needs_relabel = TRUE`.
 */
export async function relabelPendingPools({ pool, limit = 50, dryRun = false }) {
  const pendingRes = await pool.query(
    `
      SELECT id, label, description, keywords, narrative_count
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND needs_relabel = TRUE
        AND narrative_count >= 2
      ORDER BY narrative_count DESC, updated_at DESC
      LIMIT $1
    `,
    [limit]
  );

  let updated = 0;
  let failed = 0;

  for (const row of pendingRes.rows) {
    const membersRes = await pool.query(
      `
        SELECT
          n.id, n.title, n.description, n.keywords,
          m.assigned_similarity,
          COALESCE(array_agg(DISTINCT t.canonical_label) FILTER (WHERE t.canonical_label IS NOT NULL), '{}') AS trend_labels
        FROM narrative_pool_memberships m
        JOIN narratives n ON n.id = m.narrative_id
        LEFT JOIN narrative_trend_links ntl ON ntl.narrative_id = n.id
        LEFT JOIN trends t ON t.id = ntl.trend_id
        WHERE m.pool_id = $1 AND m.is_active = TRUE
        GROUP BY n.id, n.title, n.description, n.keywords, m.assigned_similarity
        ORDER BY m.assigned_similarity DESC
        LIMIT 8
      `,
      [row.id]
    );

    if (membersRes.rows.length < 2) {
      if (!dryRun) {
        await pool.query(`UPDATE narrative_pools SET needs_relabel = FALSE WHERE id = $1`, [row.id]);
      }
      continue;
    }

    const memberText = membersRes.rows
      .map(
        (m, i) =>
          `${i + 1}. "${m.title}" (trends: ${(m.trend_labels || []).slice(0, 4).join(', ') || 'general'}) — ${m.description}`
      )
      .join('\n');

    const prompt = `Synthesize one canonical cross-trend narrative cluster title and summary from these grouped narratives:\n\n${memberText}\n\nRules:\n- Keep title specific, grammatically clean, and 3-7 words (no filler qualifiers like "Concentrated", no typos/repeated words).\n- Frame the title neutrally around the subject, policy, or event (e.g. "Government Policy & Governance Debate", "RBI Repo Rate & EMI Impact") rather than baking "Criticism of..." or "Support for..." into the title, so public stance indicators stay unambiguous.\n- Capture the distinct substantive claim or spam category across these members.\n\nRespond ONLY with strict JSON:\n{"label":"<concise 3-7 word theme title>","description":"<1-2 clear sentences summarizing the overarching narrative across these discussions>","keywords":["kw1","kw2","kw3","kw4","kw5"]}`;

    const res = await callGeminiText({
      prompt,
      systemInstruction: 'You are a concise editorial analyst naming cross-trend social media narrative clusters cleanly without redundancy or typos. Return valid JSON only.',
      responseMimeType: 'application/json',
      maxOutputTokens: 280,
      opLabel: 'relabel_narrative_cluster',
    });

    if (!res.ok || !res.text) {
      failed++;
      continue;
    }

    try {
      const cleaned = res.text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const nextLabel = String(parsed.label || row.label).trim().slice(0, 120);
      const nextDesc = String(parsed.description || row.description).trim().slice(0, 600);
      const nextKw = mergeKeywordLists(parsed.keywords, row.keywords);

      if (!dryRun) {
        await pool.query(
          `
            UPDATE narrative_pools
            SET
              label = $2,
              description = $3,
              keywords = $4::jsonb,
              label_version = label_version + 1,
              needs_relabel = FALSE,
              last_labeled_at = NOW(),
              last_labeled_count = narrative_count,
              updated_at = NOW()
            WHERE id = $1
          `,
          [row.id, nextLabel, nextDesc, JSON.stringify(nextKw)]
        );
      }
      updated++;
    } catch {
      failed++;
    }
  }

  return { scanned: pendingRes.rows.length, updated, failed };
}

/**
 * Merges near-duplicate active pools whose centroids sit above `mergeThreshold`.
 */
export async function consolidateSimilarPools({
  pool,
  mergeThreshold = DEFAULT_MERGE_THRESHOLD,
  maxMerges = 40,
  cacheRedis = null,
  dryRun = false,
  verifyWithTiebreaker = true,
}) {
  const candidateFloor = Math.min(mergeThreshold, 0.84);
  const pairsRes = await pool.query(
    `
      SELECT
        a.id AS target_id,
        b.id AS source_id,
        a.label AS target_label,
        a.description AS target_desc,
        a.keywords AS target_kw,
        a.narrative_count AS target_cnt,
        b.label AS source_label,
        b.description AS source_desc,
        b.keywords AS source_kw,
        b.narrative_count AS source_cnt,
        1 - (a.centroid_embedding <=> b.centroid_embedding) AS centroid_sim
      FROM narrative_pools a
      JOIN narrative_pools b
        ON a.id <> b.id
       AND a.embedding_model = b.embedding_model
       AND a.embedding_version = b.embedding_version
       AND (
         a.narrative_count > b.narrative_count
         OR (a.narrative_count = b.narrative_count AND a.id::text < b.id::text)
       )
      WHERE a.status IN ('provisional', 'established')
        AND b.status IN ('provisional', 'established')
        AND 1 - (a.centroid_embedding <=> b.centroid_embedding) >= $1
      ORDER BY centroid_sim DESC
      LIMIT $2
    `,
    [candidateFloor, maxMerges * 3]
  );

  const mergedSourceIds = new Set();
  const mergedTargetIds = new Set();
  const merges = [];

  for (const pair of pairsRes.rows) {
    if (merges.length >= maxMerges) break;
    if (mergedSourceIds.has(pair.source_id) || mergedSourceIds.has(pair.target_id)) continue;
    if (mergedTargetIds.has(pair.source_id)) continue; // Avoid cascading multi-hop chain in one pass

    const sim = Number(pair.centroid_sim || 0);
    const kwOverlap = computeKeywordOverlap(pair.target_kw, pair.source_kw);
    const stemSim = computeStemSimilarity(pair.target_label, pair.source_label);

    const eligibleByStem = sim >= 0.84 && (stemSim >= 0.72 || kwOverlap >= 0.7);
    if (sim < mergeThreshold && !eligibleByStem) {
      continue;
    }

    const strongAutoMerge = sim >= 0.945 || (stemSim >= 0.78 && sim >= 0.86);

    // For moderate merges below auto-merge floor, confirm with Decision/JEV tie-breaker unless skipped
    if (verifyWithTiebreaker && !strongAutoMerge) {
      const tb = await runBoundaryTieBreaker({
        narrative: {
          title: pair.source_label,
          description: pair.source_desc,
          keywords: pair.source_kw,
        },
        candidates: [
          {
            id: pair.target_id,
            label: pair.target_label,
            description: pair.target_desc,
            similarity: sim,
            narrative_count: pair.target_cnt,
          },
        ],
        cacheRedis,
      });
      if (!tb.ok || tb.matchedPoolId !== pair.target_id || tb.confidence < 0.55) {
        continue;
      }
    }

    if (dryRun) {
      mergedSourceIds.add(pair.source_id);
      mergedTargetIds.add(pair.target_id);
      merges.push({
        sourceId: pair.source_id,
        targetId: pair.target_id,
        sourceLabel: pair.source_label,
        targetLabel: pair.target_label,
        similarity: sim,
        moved: Number(pair.source_cnt || 0),
      });
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tRes = await client.query(`SELECT * FROM narrative_pools WHERE id = $1 FOR UPDATE`, [pair.target_id]);
      const sRes = await client.query(`SELECT * FROM narrative_pools WHERE id = $1 FOR UPDATE`, [pair.source_id]);
      const t = tRes.rows[0];
      const s = sRes.rows[0];
      if (!t || !s || !['provisional', 'established'].includes(t.status) || !['provisional', 'established'].includes(s.status)) {
        await client.query('ROLLBACK');
        continue;
      }

      const movedMembersRes = await client.query(
        `
          UPDATE narrative_pool_memberships
          SET
            pool_id = $2,
            assignment_method = 'merge_reassigned',
            assignment_metadata = assignment_metadata || $3::jsonb,
            updated_at = NOW()
          WHERE pool_id = $1 AND is_active = TRUE
          RETURNING narrative_id
        `,
        [
          s.id,
          t.id,
          JSON.stringify({ mergedFromPoolId: s.id, mergeCentroidSim: Number(sim.toFixed(5)) }),
        ]
      );
      const movedCount = movedMembersRes.rows.length;

      const dims = Number(t.dimensions || EMBEDDING_DIMENSIONS);
      const tSum = Array.isArray(t.sum_embedding) && t.sum_embedding.length === dims
        ? t.sum_embedding.map(Number)
        : parsePgVectorLiteral(t.centroid_embedding);
      const sSum = Array.isArray(s.sum_embedding) && s.sum_embedding.length === dims
        ? s.sum_embedding.map(Number)
        : parsePgVectorLiteral(s.centroid_embedding);
      const combinedSum = tSum.map((v, i) => (Number(v) || 0) + (Number(sSum[i]) || 0));
      const nextCentroid = computeCentroidFromSum(combinedSum, tSum);

      const newCount = Number(t.narrative_count || 0) + Number(s.narrative_count || 0);
      const nextKeywords = mergeKeywordLists(t.keywords, s.keywords);
      const nextReps = mergeKeywordLists(
        Array.isArray(t.representative_narrative_ids) ? t.representative_narrative_ids : [],
        Array.isArray(s.representative_narrative_ids) ? s.representative_narrative_ids : []
      ).slice(0, 5);

      const trendCntRes = await client.query(
        `
          SELECT COUNT(DISTINCT ntl.trend_id)::int AS c
          FROM narrative_pool_memberships m
          JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
          WHERE m.pool_id = $1 AND m.is_active = TRUE
        `,
        [t.id]
      );
      const distinctTrends = Number(trendCntRes.rows[0]?.c || 0);
      const shouldPromote = t.status === 'provisional' && (newCount >= 3 || (newCount >= 2 && distinctTrends >= 2));

      await client.query(
        `
          UPDATE narrative_pools
          SET
            status = $2,
            keywords = $3::jsonb,
            sum_embedding = $4::double precision[],
            centroid_embedding = $5::vector,
            representative_narrative_ids = $6::jsonb,
            narrative_count = $7,
            mean_cohesion = $8,
            needs_relabel = TRUE,
            promoted_at = CASE WHEN $9 AND promoted_at IS NULL THEN NOW() ELSE promoted_at END,
            updated_at = NOW()
          WHERE id = $1
        `,
        [
          t.id,
          shouldPromote ? 'established' : t.status,
          JSON.stringify(nextKeywords),
          combinedSum,
          toPgVectorLiteral(nextCentroid),
          JSON.stringify(nextReps),
          newCount,
          clampNumeric(((Number(t.mean_cohesion || 0.9) * t.narrative_count) + (Number(s.mean_cohesion || 0.9) * s.narrative_count)) / Math.max(1, newCount), 0, 1).toFixed(5),
          shouldPromote,
        ]
      );

      await client.query(
        `
          UPDATE narrative_pools
          SET
            status = 'merged',
            merged_into_pool_id = $2,
            canonical_pool_id = $2,
            needs_relabel = FALSE,
            updated_at = NOW()
          WHERE id = $1
        `,
        [s.id, t.id]
      );

      await client.query(
        `
          INSERT INTO narrative_pool_merge_history (
            source_pool_id, target_pool_id, centroid_similarity,
            keyword_overlap, moved_narratives, merge_reason, merge_metadata, merged_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
        `,
        [
          s.id,
          t.id,
          clampNumeric(sim, 0, 1).toFixed(5),
          clampNumeric(kwOverlap, 0, 1).toFixed(5),
          movedCount,
          sim >= 0.91 ? 'high_centroid_similarity' : 'centroid_plus_decision_verified',
          JSON.stringify({ sourceLabel: s.label, targetLabel: t.label }),
        ]
      );

      await client.query('COMMIT');
      mergedSourceIds.add(s.id);
      mergedTargetIds.add(t.id);
      if (cacheRedis) {
        for (const r of movedMembersRes.rows) {
          cacheRedis.set(`${REDIS_ASSIGN_PREFIX}${r.narrative_id}`, t.id, 'EX', REDIS_ASSIGN_TTL_S).catch(() => {});
        }
      }
      merges.push({
        sourceId: s.id,
        targetId: t.id,
        sourceLabel: s.label,
        targetLabel: t.label,
        similarity: sim,
        moved: movedCount,
      });
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }
  }

  return { candidatesScanned: pairsRes.rows.length, mergedCount: merges.length, merges };
}

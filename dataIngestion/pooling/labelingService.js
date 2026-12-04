"use strict";

const { z } = require("zod");
const { callLlmJsonWithFallback } = require("./llmHelper");
const { POOLING_CONFIG } = require("./config");
const {
  normalizeTextUnicode,
  tokenizeUnicode,
} = require("./vectorMath");

const PoolLabelSchema = z.object({
  label: z.string().min(3).max(90),
  description: z.string().min(40).max(600),
  keywords: z.array(z.string().min(2).max(40)).min(5).max(10),
});

function countWords(text) {
  const cleaned = normalizeTextUnicode(text);
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

/**
 * Computes corpus-wide c-TF-IDF keyword rankings per pool across all active pools.
 * Formula: c-TF-IDF(t, c) = (tf_{t,c} / total_terms_c) * log(1 + A / df_t)
 */
function computeCorpusCTfIdf(corpusRows, topK = 12) {
  const poolDocs = new Map();
  for (const row of corpusRows || []) {
    const pid = String(row.pool_id);
    if (!poolDocs.has(pid)) poolDocs.set(pid, []);
    const kwText = Array.isArray(row.keywords) ? row.keywords.join(" ") : "";
    poolDocs.get(pid).push(`${row.title || ""} ${row.description || ""} ${kwText}`);
  }

  const numPools = poolDocs.size;
  if (numPools === 0) return new Map();

  const termCountsPerPool = new Map();
  const totalTermsPerPool = new Map();
  const df = new Map();
  let totalCorpusTerms = 0;

  for (const [pid, texts] of poolDocs.entries()) {
    const counts = new Map();
    let total = 0;
    for (const txt of texts) {
      for (const tok of tokenizeUnicode(txt)) {
        counts.set(tok, (counts.get(tok) || 0) + 1);
        total++;
      }
    }
    termCountsPerPool.set(pid, counts);
    totalTermsPerPool.set(pid, total);
    totalCorpusTerms += total;

    for (const tok of counts.keys()) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }

  const avgDocLen = Math.max(1, totalCorpusTerms / numPools);
  const result = new Map();

  for (const [pid, counts] of termCountsPerPool.entries()) {
    const total = Math.max(1, totalTermsPerPool.get(pid));
    const scored = [];
    for (const [tok, tf] of counts.entries()) {
      const idf = Math.log(1 + avgDocLen / Math.max(1, df.get(tok)));
      scored.push({ term: tok, score: (tf / total) * idf });
    }
    scored.sort((a, b) => b.score - a.score);
    result.set(
      pid,
      scored.slice(0, topK).map((s) => s.term)
    );
  }

  return result;
}

function validateLabelGrounding(candidate, cTfIdfKeywords, memberNarratives) {
  const wordCount = countWords(candidate.description);
  if (wordCount < 25 || wordCount > 58) {
    return { valid: false, reason: `description_word_count_${wordCount}_out_of_range` };
  }

  const combinedMemberText = memberNarratives
    .map((m) => `${m.title || ""} ${m.description || ""} ${(m.keywords || []).join(" ")}`)
    .join(" ");
  const hasNonAsciiMembers = /[^\x00-\x7F]/.test(combinedMemberText);

  // Cross-lingual pools (e.g. Korean/Hindi members -> English label) cannot be grounded
  // strictly by Latin token intersection, so only enforce lexical grounding for ASCII pools.
  if (!hasNonAsciiMembers) {
    const genTokens = new Set(
      tokenizeUnicode(`${candidate.label} ${candidate.description} ${candidate.keywords.join(" ")}`)
    );
    const sourceTokens = new Set([
      ...cTfIdfKeywords.map((k) => k.toLowerCase()),
      ...tokenizeUnicode(combinedMemberText),
    ]);
    let hits = 0;
    for (const tok of genTokens) {
      if (sourceTokens.has(tok)) hits++;
    }
    const minHits = Math.min(2, sourceTokens.size);
    if (hits < minHits) {
      return { valid: false, reason: `insufficient_lexical_grounding_hits_${hits}` };
    }
  }

  return { valid: true, wordCount };
}

function buildDeterministicFallbackLabel(pool, cTfIdfKeywords, memberNarratives) {
  const lead = memberNarratives[0] || {};
  const rawLabel = normalizeTextUnicode(lead.title || pool.label || "Emerging Narrative Topic");
  const label = rawLabel.slice(0, 72) || "Emerging Narrative Topic";

  const snippets = memberNarratives
    .slice(0, 3)
    .map((m) => normalizeTextUnicode(m.description || m.title || ""))
    .filter(Boolean);
  const kwList = [];
  for (const k of [...cTfIdfKeywords, ...(lead.keywords || [])]) {
    const clean = normalizeTextUnicode(k);
    if (clean && !kwList.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      kwList.push(clean);
    }
    if (kwList.length >= 8) break;
  }
  while (kwList.length < 5) {
    kwList.push(`topic_${kwList.length + 1}`);
  }

  let description =
    `Topic pool covering ${label.toLowerCase()}, encompassing social media narratives around ` +
    `${kwList.slice(0, 4).join(", ")}. ${snippets[0] || ""}`.trim();
  const words = description.split(/\s+/);
  if (words.length < 30) {
    description = `${description} This collection groups related cross-platform viewpoints and developments on the underlying subject into one cohesive theme.`.trim();
  }
  const boundedWords = description.split(/\s+/).slice(0, 48).join(" ");

  return {
    label,
    description: boundedWords.endsWith(".") ? boundedWords : `${boundedWords}.`,
    keywords: kwList.slice(0, 8),
    source: "deterministic_ctfidf_fallback",
  };
}

async function defaultGeneratePoolLabelLlm({ pool, cTfIdfKeywords, representatives, redis = null }) {
  const systemInstruction =
    "You generate canonical English topic labels for semantic Narrative Pools grouping social media narratives.\n" +
    "Requirements:\n" +
    "1. `label`: concise 2-5 word overarching TOPIC title (e.g. 'Indian Electoral Politics', 'Space & Satellite Innovation'). Do NOT frame it as only one opinion or sentiment.\n" +
    "2. `description`: strictly 30-50 words in neutral, factual English summarizing the shared topic across the representative narratives (even if some inputs are non-English). Do NOT invent facts outside the provided narratives.\n" +
    "3. `keywords`: 5 to 10 concise representative topic keywords.\n" +
    'Return ONLY strict JSON: {"label": "...", "description": "...", "keywords": ["..."]}';

  const repLines = representatives
    .slice(0, 8)
    .map(
      (r, idx) =>
        `${idx + 1}. [sim=${Number(r.assigned_similarity || 1).toFixed(2)}] ${r.title || ""} — ${r.description || ""}`.trim()
    )
    .join("\n");

  const prompt =
    `Pool Status: ${pool.status} | Member Count: ${pool.narrative_count}\n` +
    `c-TF-IDF Keywords: ${cTfIdfKeywords.join(", ") || "(none)"}\n\n` +
    `Representative Narratives:\n${repLines}`;

  const llmRes = await callLlmJsonWithFallback({
    systemInstruction,
    prompt,
    maxOutputTokens: 320,
    temperature: 0.2,
    opLabel: "label_narrative_pool",
    redis,
  });
  if (!llmRes?.text) return null;

  const parsed = JSON.parse(llmRes.text);
  return PoolLabelSchema.parse(parsed);
}

class LabelingService {
  /**
   * @param {object} deps
   * @param {import("./poolRepository").PoolRepository} deps.repo
   * @param {function} [deps.generateLabelFn] - Optional override for deterministic unit tests
   * @param {object} [deps.config]
   */
  constructor({ repo, generateLabelFn = null, redis = null, config = POOLING_CONFIG }) {
    this.repo = repo;
    this.redis = redis;
    this.generateLabelFn = generateLabelFn || defaultGeneratePoolLabelLlm;
    this.config = config;
  }

  async labelPool(pool, cTfIdfMap = null) {
    const members = await this.repo.getPoolMemberNarratives(pool.id, 30);
    if (members.length === 0) {
      return { updated: false, poolId: pool.id, reason: "no_members" };
    }

    const repIds = Array.isArray(pool.representative_narrative_ids)
      ? new Set(pool.representative_narrative_ids.map(String))
      : new Set();
    const repRows = members.filter((m) => repIds.has(String(m.id)));
    const otherRows = members.filter((m) => !repIds.has(String(m.id)));
    const representatives = [...repRows, ...otherRows].slice(0, 8);

    let cTfIdfKeywords = cTfIdfMap?.get(String(pool.id)) || [];
    if (cTfIdfKeywords.length === 0) {
      const localMap = computeCorpusCTfIdf(
        members.map((m) => ({ pool_id: pool.id, ...m })),
        12
      );
      cTfIdfKeywords = localMap.get(String(pool.id)) || [];
    }

    let finalPayload = null;
    try {
      const llmCandidate = await this.generateLabelFn({
        pool,
        cTfIdfKeywords,
        representatives,
        redis: this.redis,
      });
      if (llmCandidate) {
        const grounding = validateLabelGrounding(llmCandidate, cTfIdfKeywords, representatives);
        if (grounding.valid) {
          finalPayload = {
            label: normalizeTextUnicode(llmCandidate.label).slice(0, 88),
            description: normalizeTextUnicode(llmCandidate.description),
            keywords: llmCandidate.keywords.map(normalizeTextUnicode).slice(0, 10),
            source: "hybrid_ctfidf_llm",
          };
        } else {
          console.warn(
            `[LabelingService] Grounding rejected LLM label for pool '${pool.id}': ${grounding.reason}`
          );
        }
      }
    } catch (err) {
      console.warn(`[LabelingService] LLM labeling failed for pool '${pool.id}':`, err.message);
    }

    if (!finalPayload) {
      finalPayload = buildDeterministicFallbackLabel(pool, cTfIdfKeywords, representatives);
    }

    const updated = await this.repo.updatePoolLabel(pool.id, {
      label: finalPayload.label,
      description: finalPayload.description,
      keywords: finalPayload.keywords,
      labeledCount: pool.narrative_count || members.length,
    });

    return {
      updated,
      poolId: pool.id,
      label: finalPayload.label,
      source: finalPayload.source,
    };
  }

  async labelPendingPools(limit = this.config.labelBatchLimit) {
    const pools = await this.repo.getPoolsNeedingLabel(limit, this.config.labelStaleHours);
    if (pools.length === 0) {
      return { processed: 0, updated: 0, results: [] };
    }

    const corpusRows = await this.repo.getPoolCorpusDocsForCTfIdf(this.config.maxActivePools);
    const cTfIdfMap = computeCorpusCTfIdf(corpusRows, 12);

    const results = [];
    let updatedCount = 0;
    for (const pool of pools) {
      const res = await this.labelPool(pool, cTfIdfMap);
      if (res.updated) updatedCount++;
      results.push(res);
    }

    return {
      processed: pools.length,
      updated: updatedCount,
      results,
    };
  }
}

module.exports = {
  LabelingService,
  computeCorpusCTfIdf,
  validateLabelGrounding,
  buildDeterministicFallbackLabel,
  countWords,
  defaultGeneratePoolLabelLlm,
};

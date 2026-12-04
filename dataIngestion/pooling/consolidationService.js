"use strict";

const { z } = require("zod");
const { callLlmJsonWithFallback } = require("./llmHelper");
const { POOLING_CONFIG } = require("./config");
const {
  computeTokenJaccard,
  cosineSimilarity,
  tokenizeUnicode,
} = require("./vectorMath");

const MergeDecisionSchema = z.object({
  sameTopic: z.boolean(),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(4).max(300),
  unifiedTopicLabel: z.string().min(2).max(80).optional(),
});

const HAS_NON_ASCII_RE = /[^\x00-\x7F]/;

function chooseCanonicalTarget(poolA, poolB) {
  if (poolA.status !== poolB.status) {
    return poolA.status === "established"
      ? { target: poolA, source: poolB }
      : { target: poolB, source: poolA };
  }
  const countA = Number(poolA.narrative_count || 0);
  const countB = Number(poolB.narrative_count || 0);
  if (countA !== countB) {
    return countA > countB
      ? { target: poolA, source: poolB }
      : { target: poolB, source: poolA };
  }
  const timeA = new Date(poolA.created_at || 0).getTime();
  const timeB = new Date(poolB.created_at || 0).getTime();
  if (timeA !== timeB) {
    return timeA <= timeB
      ? { target: poolA, source: poolB }
      : { target: poolB, source: poolA };
  }
  return String(poolA.id) <= String(poolB.id)
    ? { target: poolA, source: poolB }
    : { target: poolB, source: poolA };
}

async function defaultVerifyPoolMergeLlm(poolA, repsA, poolB, repsB, scores, { redis = null } = {}) {
  const systemInstruction =
    "You are an editorial topic-taxonomy adjudicator deciding whether two Narrative Pools represent the SAME overarching topic.\n" +
    "Rules:\n" +
    "1. Cluster by TOPIC, NOT viewpoint or sentiment. Opposing arguments about the same policy, event, or subject belong in the SAME pool.\n" +
    "2. Cross-lingual narratives (e.g., Hindi, Korean, and English) discussing the same subject belong in the SAME pool.\n" +
    "3. REJECT merges based only on homonyms or superficial words (e.g., 'Rapido Captain app' vs 'Cricket Captaincy' vs 'Captain Amarinder Singh').\n" +
    "4. Preserve genuinely distinct topics (e.g., 'Healthcare Accessibility' vs 'Economic Inflation').\n" +
    'Respond ONLY with strict JSON: {"sameTopic": boolean, "confidence": number, "rationale": string, "unifiedTopicLabel": string}';

  const formatPool = (name, pool, reps) => {
    const lines = reps
      .slice(0, 5)
      .map((r, i) => `  ${i + 1}. ${r.title || ""} — ${r.description || ""}`.trim())
      .join("\n");
    return (
      `${name}:\n` +
      `  Label: ${pool.label}\n` +
      `  Description: ${pool.description || "(none)"}\n` +
      `  Keywords: ${(pool.keywords || []).slice(0, 8).join(", ")}\n` +
      `  Representative narratives:\n${lines || "  (none)"}`
    );
  };

  const prompt =
    `Similarity signals: centroidCosine=${scores.centroidSimilarity.toFixed(3)}, ` +
    `repLinkage=${scores.repLinkageScore.toFixed(3)}, keywordOverlap=${scores.keywordOverlap.toFixed(3)}\n\n` +
    `${formatPool("POOL A", poolA, repsA)}\n\n${formatPool("POOL B", poolB, repsB)}`;

  const llmRes = await callLlmJsonWithFallback({
    systemInstruction,
    prompt,
    maxOutputTokens: 240,
    temperature: 0.1,
    opLabel: "verify_pool_merge",
    redis,
  });
  if (!llmRes?.text) {
    return null;
  }
  const parsed = JSON.parse(llmRes.text);
  return MergeDecisionSchema.parse(parsed);
}

class ConsolidationService {
  /**
   * @param {object} deps
   * @param {import("./poolRepository").PoolRepository} deps.repo
   * @param {import("./embeddingService").EmbeddingService} deps.embeddingService
   * @param {function} [deps.verifyMergeFn] - Optional override for tests
   * @param {object} [deps.config]
   */
  constructor({ repo, embeddingService, verifyMergeFn = null, redis = null, config = POOLING_CONFIG }) {
    this.repo = repo;
    this.embeddingService = embeddingService;
    this.redis = redis;
    this.verifyMergeFn = verifyMergeFn || defaultVerifyPoolMergeLlm;
    this.config = config;
  }

  _computePairSignals(poolA, repsA, poolB, repsB) {
    const centroidSimilarity = cosineSimilarity(poolA.centroid, poolB.centroid, true);

    const pairSims = [];
    for (const ra of repsA) {
      for (const rb of repsB) {
        if (Array.isArray(ra.embedding) && Array.isArray(rb.embedding)) {
          pairSims.push(cosineSimilarity(ra.embedding, rb.embedding, true));
        }
      }
    }
    pairSims.sort((a, b) => b - a);
    const topHalfCount = Math.max(1, Math.ceil(pairSims.length / 2));
    const repLinkageScore =
      pairSims.length > 0
        ? pairSims.slice(0, topHalfCount).reduce((s, x) => s + x, 0) / topHalfCount
        : centroidSimilarity;

    const textA = [
      poolA.label,
      ...(poolA.keywords || []),
      ...repsA.map((r) => `${r.title || ""} ${r.description || ""}`),
    ].join(" ");
    const textB = [
      poolB.label,
      ...(poolB.keywords || []),
      ...repsB.map((r) => `${r.title || ""} ${r.description || ""}`),
    ].join(" ");

    const tokensA = new Set(tokenizeUnicode(textA));
    const tokensB = new Set(tokenizeUnicode(textB));
    const keywordOverlap = computeTokenJaccard(tokensA, tokensB);
    const isCrossScript =
      HAS_NON_ASCII_RE.test(textA) !== HAS_NON_ASCII_RE.test(textB) ||
      (HAS_NON_ASCII_RE.test(textA) && HAS_NON_ASCII_RE.test(textB));

    const evidenceScore =
      0.50 * centroidSimilarity +
      0.35 * repLinkageScore +
      0.15 * Math.min(1, keywordOverlap * 2.5);

    return {
      centroidSimilarity: Number(centroidSimilarity.toFixed(5)),
      repLinkageScore: Number(repLinkageScore.toFixed(5)),
      keywordOverlap: Number(keywordOverlap.toFixed(5)),
      evidenceScore: Number(evidenceScore.toFixed(5)),
      isCrossScript,
    };
  }

  async _evaluateCandidatePair(poolA, poolB, repDetailsMap) {
    const repsA = (poolA.representativeNarrativeIds || [])
      .map((id) => repDetailsMap.get(String(id)))
      .filter(Boolean);
    const repsB = (poolB.representativeNarrativeIds || [])
      .map((id) => repDetailsMap.get(String(id)))
      .filter(Boolean);

    const scores = this._computePairSignals(poolA, repsA, poolB, repsB);

    const autoFastPath =
      scores.centroidSimilarity >= this.config.consolidateAutoCentroidSim &&
      scores.repLinkageScore >= this.config.consolidateAutoLinkageSim &&
      (scores.keywordOverlap >= this.config.consolidateAutoKeywordMin ||
        (scores.isCrossScript && scores.centroidSimilarity >= 0.93));

    if (autoFastPath) {
      return {
        shouldMerge: true,
        scores,
        reason: "high_confidence_multi_signal",
        metadata: { mode: "auto_multi_signal" },
      };
    }

    if (scores.centroidSimilarity < this.config.consolidateScanMinSim) {
      return {
        shouldMerge: false,
        scores,
        reason: "below_scan_threshold",
        metadata: {},
      };
    }

    try {
      const llmDecision = await this.verifyMergeFn(poolA, repsA, poolB, repsB, scores, {
        redis: this.redis,
      });
      if (
        llmDecision &&
        llmDecision.sameTopic === true &&
        llmDecision.confidence >= this.config.consolidateLlmMinConfidence
      ) {
        return {
          shouldMerge: true,
          scores,
          reason: `llm_verified: ${llmDecision.rationale}`,
          metadata: {
            mode: "llm_verified",
            confidence: llmDecision.confidence,
            unifiedTopicLabel: llmDecision.unifiedTopicLabel || null,
          },
        };
      }
      return {
        shouldMerge: false,
        scores,
        reason: llmDecision ? `rejected: ${llmDecision.rationale}` : "llm_unavailable",
        metadata: { llmConfidence: llmDecision?.confidence ?? null },
      };
    } catch (err) {
      console.warn(
        `[ConsolidationService] LLM merge check failed for (${poolA.id}, ${poolB.id}):`,
        err.message
      );
      return {
        shouldMerge: false,
        scores,
        reason: "llm_error_preserved_distinction",
        metadata: { error: err.message },
      };
    }
  }

  /**
   * Scans active pools for redundant/equivalent topics and executes automatic
   * multi-signal verified merges.
   */
  async consolidatePools({ triggerReason = "scheduled" } = {}) {
    const { embeddingModel, embeddingVersion } = this.embeddingService.getModelMetadata();
    const activePools = await this.repo.getActivePoolsWithDetails(embeddingModel, embeddingVersion);
    if (activePools.length < 2) {
      return { scannedPairs: 0, mergedCount: 0, merges: [], triggerReason };
    }

    const poolById = new Map(activePools.map((p) => [String(p.id), p]));
    const candidatePairs = [];
    const seenPairs = new Set();

    for (const pool of activePools) {
      const neighbors = await this.repo.findSimilarActivePools(
        pool.id,
        embeddingModel,
        embeddingVersion,
        this.config.consolidateScanMinSim,
        6
      );
      for (const nb of neighbors) {
        const pairKey = [String(pool.id), String(nb.id)].sort().join("::");
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        const nbFull = poolById.get(String(nb.id));
        if (!nbFull) continue;
        candidatePairs.push({
          poolA: pool,
          poolB: nbFull,
          centroidSimilarity: nb.centroidSimilarity,
          hasProvisional: pool.status === "provisional" || nbFull.status === "provisional",
        });
      }
    }

    candidatePairs.sort(
      (x, y) =>
        y.centroidSimilarity - x.centroidSimilarity ||
        Number(y.hasProvisional) - Number(x.hasProvisional)
    );
    const boundedPairs = candidatePairs.slice(0, this.config.consolidateMaxPairsPerRun);

    const allRepIds = [];
    for (const pair of boundedPairs) {
      allRepIds.push(...(pair.poolA.representativeNarrativeIds || []));
      allRepIds.push(...(pair.poolB.representativeNarrativeIds || []));
    }
    const repDetailsMap = await this.repo.getNarrativeDetailsForScoring(
      [...new Set(allRepIds.map(String))],
      embeddingModel,
      embeddingVersion
    );

    const retiredIds = new Set();
    const merges = [];

    for (const pair of boundedPairs) {
      if (retiredIds.has(String(pair.poolA.id)) || retiredIds.has(String(pair.poolB.id))) {
        continue;
      }

      const evaluation = await this._evaluateCandidatePair(pair.poolA, pair.poolB, repDetailsMap);
      if (!evaluation.shouldMerge) continue;

      const { target, source } = chooseCanonicalTarget(pair.poolA, pair.poolB);
      const mergeResult = await this.repo.mergePoolsAtomic({
        sourcePoolId: source.id,
        targetPoolId: target.id,
        scores: evaluation.scores,
        reason: evaluation.reason,
        metadata: { ...evaluation.metadata, triggerReason },
        maxRepresentatives: this.config.maxRepresentatives,
        promotionMinNarratives: this.config.promotionMinNarratives,
        promotionMinCohesion: this.config.promotionMinCohesion,
      });

      if (mergeResult.merged) {
        retiredIds.add(String(source.id));
        merges.push(mergeResult);
      }
    }

    return {
      scannedPairs: boundedPairs.length,
      mergedCount: merges.length,
      merges,
      triggerReason,
    };
  }
}

module.exports = {
  ConsolidationService,
  chooseCanonicalTarget,
  defaultVerifyPoolMergeLlm,
};

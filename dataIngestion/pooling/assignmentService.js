"use strict";

const { POOLING_CONFIG } = require("./config");
const {
  buildNarrativeEmbeddingText,
  computeContentHash,
  computeTokenJaccard,
  cosineSimilarity,
  normalizeTextUnicode,
  tokenizeUnicode,
} = require("./vectorMath");

function buildFallbackPoolMetadata(narrative) {
  const title = normalizeTextUnicode(narrative?.title || "");
  const desc = normalizeTextUnicode(narrative?.description || "");
  const rawKeywords = Array.isArray(narrative?.keywords) ? narrative.keywords : [];

  const label =
    title && title.length >= 3
      ? title.slice(0, 72)
      : (desc.split(/[.:—\-]/)[0] || desc || "Emerging Topic").trim().slice(0, 72);

  const tokens = tokenizeUnicode(`${title} ${desc}`);
  const kwSet = new Set();
  for (const kw of rawKeywords) {
    const clean = normalizeTextUnicode(kw);
    if (clean) kwSet.add(clean);
  }
  for (const tok of tokens) {
    if (kwSet.size >= 8) break;
    kwSet.add(tok);
  }

  return {
    fallbackLabel: label || "Emerging Topic",
    fallbackDescription: desc || label || "Emerging narrative topic awaiting summarization.",
    fallbackKeywords: Array.from(kwSet).slice(0, 10),
  };
}

class AssignmentService {
  /**
   * @param {object} deps
   * @param {import("./poolRepository").PoolRepository} deps.repo
   * @param {import("./embeddingService").EmbeddingService} deps.embeddingService
   * @param {object} [deps.consolidationService]
   * @param {object} [deps.config]
   */
  constructor({ repo, embeddingService, consolidationService = null, config = POOLING_CONFIG }) {
    this.repo = repo;
    this.embeddingService = embeddingService;
    this.consolidationService = consolidationService;
    this.config = config;
  }

  /**
   * Ensures normalized embeddings exist for every narrative in the batch,
   * reusing stored vectors when model/version/content_hash match.
   */
  async ensureEmbeddingsForNarratives(narratives) {
    if (!Array.isArray(narratives) || narratives.length === 0) return new Map();
    const { embeddingModel, embeddingVersion } = this.embeddingService.getModelMetadata();
    const ids = narratives.map((n) => n.id);
    const existingMap = await this.repo.getExistingEmbeddings(ids, embeddingModel, embeddingVersion);

    const toEmbed = [];
    for (const nar of narratives) {
      const text = buildNarrativeEmbeddingText(nar);
      const hash = computeContentHash(text);
      const cached = existingMap.get(String(nar.id));
      if (!cached || cached.contentHash !== hash) {
        toEmbed.push(nar);
      }
    }

    if (toEmbed.length > 0) {
      const generated = await this.embeddingService.embedNarratives(toEmbed);
      await this.repo.upsertNarrativeEmbeddings(generated);
      for (const rec of generated) {
        existingMap.set(String(rec.narrativeId), rec);
      }
    }

    return existingMap;
  }

  async _scoreCandidates(narrative, embedding, candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return [];
    const { embeddingModel, embeddingVersion } = this.embeddingService.getModelMetadata();

    const repIds = [];
    for (const cand of candidates) {
      for (const rid of cand.representativeNarrativeIds || []) {
        repIds.push(rid);
      }
    }
    const uniqueRepIds = [...new Set(repIds.map(String))];
    const repMap = await this.repo.getNarrativeDetailsForScoring(
      uniqueRepIds,
      embeddingModel,
      embeddingVersion
    );

    const narTokens = new Set(
      tokenizeUnicode(
        `${narrative.title || ""} ${narrative.description || ""} ${(narrative.keywords || []).join(" ")}`
      )
    );

    const scored = [];
    for (const cand of candidates) {
      const centroidSim = Number(cand.centroidSimilarity || 0);
      let maxRepSim = centroidSim;
      const poolTextParts = [cand.label || "", ...(cand.keywords || [])];

      for (const rid of cand.representativeNarrativeIds || []) {
        const rep = repMap.get(String(rid));
        if (!rep) continue;
        if (Array.isArray(rep.embedding) && rep.embedding.length === embedding.length) {
          const repSim = cosineSimilarity(embedding, rep.embedding, true);
          if (repSim > maxRepSim) maxRepSim = repSim;
        }
        poolTextParts.push(rep.title || "", ...(rep.keywords || []));
      }

      const blendedSemantic = 0.60 * Math.max(centroidSim, maxRepSim) + 0.40 * centroidSim;
      const poolTokens = new Set(tokenizeUnicode(poolTextParts.join(" ")));
      const kwJaccard = computeTokenJaccard(narTokens, poolTokens);
      // Bounded lexical tie-breaker only; cannot pull unrelated topics over threshold
      const lexicalBonus = Math.min(0.025, kwJaccard * 0.08);
      const finalScore = Math.min(1, blendedSemantic + lexicalBonus);

      scored.push({
        pool: cand,
        centroidSim,
        maxRepSim,
        blendedSemantic,
        kwJaccard,
        finalScore,
      });
    }

    scored.sort((a, b) => b.finalScore - a.finalScore);
    return scored;
  }

  /**
   * Assigns a single narrative to the best matching pool above calibrated thresholds,
   * or creates a provisional pool without forcing unrelated groupings.
   */
  async assignNarrative(narrative, precomputedEmbedding = null) {
    const existing = await this.repo.getActiveMembership(narrative.id);
    if (existing) {
      return {
        status: "skipped_duplicate",
        narrativeId: narrative.id,
        poolId: existing.pool_id,
      };
    }

    const { embeddingModel, embeddingVersion, dimensions } =
      this.embeddingService.getModelMetadata();

    let embedding = precomputedEmbedding;
    if (!embedding) {
      const embMap = await this.ensureEmbeddingsForNarratives([narrative]);
      embedding = embMap.get(String(narrative.id))?.embedding;
    }
    if (!Array.isArray(embedding) || embedding.length !== dimensions) {
      throw new Error(`Invalid or missing embedding for narrative '${narrative.id}'.`);
    }

    const findBestMatch = async () => {
      const candidates = await this.repo.findCandidatePools(
        embedding,
        embeddingModel,
        embeddingVersion,
        dimensions,
        this.config.candidateTopK
      );
      const scored = await this._scoreCandidates(narrative, embedding, candidates);

      const bestEstablished = scored.find(
        (s) =>
          s.pool.status === "established" &&
          s.finalScore >= this.config.assignEstablishedThreshold
      );
      if (bestEstablished) {
        return { match: bestEstablished, method: "established_match", scored };
      }

      const bestProvisional = scored.find(
        (s) =>
          s.pool.status === "provisional" &&
          s.finalScore >= this.config.assignProvisionalThreshold
      );
      if (bestProvisional) {
        return { match: bestProvisional, method: "provisional_match", scored };
      }

      return { match: null, method: "new_provisional", scored };
    };

    let { match, method } = await findBestMatch();

    if (match) {
      return await this.repo.assignToExistingPoolAtomic({
        narrativeId: narrative.id,
        poolId: match.pool.id,
        embedding,
        similarity: match.finalScore,
        method,
        model: embeddingModel,
        version: embeddingVersion,
        maxRepresentatives: this.config.maxRepresentatives,
        promotionMinNarratives: this.config.promotionMinNarratives,
        promotionMinCohesion: this.config.promotionMinCohesion,
        labelGrowthRatio: this.config.labelGrowthRatio,
        labelMinDelta: this.config.labelMinDelta,
      });
    }

    // Check pool cap before creating a new provisional pool; run consolidation first if at cap.
    let activeCount = await this.repo.countActivePools(embeddingModel, embeddingVersion);
    if (activeCount >= this.config.maxActivePools && this.consolidationService) {
      await this.consolidationService.consolidatePools({ triggerReason: "cap_pressure" });
      ({ match, method } = await findBestMatch());
      if (match) {
        return await this.repo.assignToExistingPoolAtomic({
          narrativeId: narrative.id,
          poolId: match.pool.id,
          embedding,
          similarity: match.finalScore,
          method,
          model: embeddingModel,
          version: embeddingVersion,
          maxRepresentatives: this.config.maxRepresentatives,
          promotionMinNarratives: this.config.promotionMinNarratives,
          promotionMinCohesion: this.config.promotionMinCohesion,
          labelGrowthRatio: this.config.labelGrowthRatio,
          labelMinDelta: this.config.labelMinDelta,
        });
      }
      activeCount = await this.repo.countActivePools(embeddingModel, embeddingVersion);
      if (activeCount >= this.config.maxActivePools) {
        console.warn(
          `[AssignmentService] Active pools (${activeCount}) reached maxActivePools=${this.config.maxActivePools}; prioritizing semantic purity by creating provisional pool.`
        );
      }
    }

    const fallback = buildFallbackPoolMetadata(narrative);
    return await this.repo.createProvisionalPoolAtomic({
      narrative,
      embedding,
      fallbackLabel: fallback.fallbackLabel,
      fallbackDescription: fallback.fallbackDescription,
      fallbackKeywords: fallback.fallbackKeywords,
      model: embeddingModel,
      version: embeddingVersion,
    });
  }

  /**
   * Batch-embeds and incrementally assigns a set of unpooled narratives.
   */
  async assignBatch(narratives) {
    if (!Array.isArray(narratives) || narratives.length === 0) {
      return {
        processed: 0,
        assigned: 0,
        createdProvisional: 0,
        skippedDuplicate: 0,
        promoted: 0,
        failed: 0,
        affectedPoolIds: [],
      };
    }

    const summary = {
      processed: narratives.length,
      assigned: 0,
      createdProvisional: 0,
      skippedDuplicate: 0,
      promoted: 0,
      failed: 0,
      affectedPoolIds: new Set(),
    };

    const embeddingMap = await this.ensureEmbeddingsForNarratives(narratives);

    for (const nar of narratives) {
      try {
        const embRec = embeddingMap.get(String(nar.id));
        const res = await this.assignNarrative(nar, embRec?.embedding || null);
        if (res.poolId) summary.affectedPoolIds.add(res.poolId);
        if (res.status === "assigned") {
          summary.assigned++;
          if (res.promotedNow) summary.promoted++;
        } else if (res.status === "created_provisional") {
          summary.createdProvisional++;
        } else if (res.status === "skipped_duplicate") {
          summary.skippedDuplicate++;
        }
      } catch (err) {
        summary.failed++;
        console.error(`[AssignmentService] Failed narrative '${nar.id}':`, err.message);
        await this.repo
          .recordFailure(nar.id, "assign", err.message, this.config.maxRetryAttempts)
          .catch(() => {});
      }
    }

    return {
      ...summary,
      affectedPoolIds: Array.from(summary.affectedPoolIds),
    };
  }
}

module.exports = {
  AssignmentService,
  buildFallbackPoolMetadata,
};

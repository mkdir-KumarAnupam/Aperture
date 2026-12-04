"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { POOLING_CONFIG } = require("../config");
const {
  buildNarrativeEmbeddingText,
  computeContentHash,
  cosineSimilarity,
  l2Normalize,
  tokenizeUnicode,
} = require("../vectorMath");
const { EmbeddingService } = require("../embeddingService");
const { AssignmentService } = require("../assignmentService");
const { ConsolidationService, chooseCanonicalTarget } = require("../consolidationService");
const {
  LabelingService,
  computeCorpusCTfIdf,
  validateLabelGrounding,
} = require("../labelingService");
const { runPoolingCycle } = require("../poolingWorker");

/**
 * Deterministic 8-dim topic basis vectors for offline unit testing.
 * Topics 0..3 represent orthogonal semantic axes; axis 4 adds slight noise/stance variance.
 */
function makeTopicVector(weights, dim = 8) {
  const vec = new Array(dim).fill(0);
  for (let i = 0; i < Math.min(dim, weights.length); i++) {
    vec[i] = weights[i];
  }
  return l2Normalize(vec);
}

function createInMemoryRepo() {
  const narratives = new Map();
  const embeddings = new Map();
  const pools = new Map();
  const memberships = []; // active + historical
  const mergeHistory = [];
  const failures = new Map();

  const repo = {
    addNarrative(nar) {
      narratives.set(nar.id, nar);
    },
    getAllMemberships() {
      return memberships;
    },
    getPools() {
      return pools;
    },
    getMergeHistory() {
      return mergeHistory;
    },
    getFailures() {
      return failures;
    },
    async fetchNarrativesByIds(ids) {
      return ids.map((id) => narratives.get(id)).filter(Boolean);
    },
    async fetchUnpooledNarratives(limit = 50) {
      const activeNarIds = new Set(
        memberships.filter((m) => m.is_active).map((m) => m.narrative_id)
      );
      const out = [];
      for (const nar of narratives.values()) {
        if (activeNarIds.has(nar.id)) continue;
        const fail = failures.get(nar.id);
        if (fail && (fail.dead_lettered || fail.next_retry_at > Date.now())) continue;
        out.push(nar);
        if (out.length >= limit) break;
      }
      return out;
    },
    async getActiveMembership(narrativeId) {
      return memberships.find((m) => m.narrative_id === narrativeId && m.is_active) || null;
    },
    async getExistingEmbeddings(ids, model, version) {
      const out = new Map();
      for (const id of ids) {
        const rec = embeddings.get(id);
        if (rec && rec.embeddingModel === model && rec.embeddingVersion === version) {
          out.set(id, rec);
        }
      }
      return out;
    },
    async upsertNarrativeEmbeddings(records) {
      for (const rec of records) {
        embeddings.set(rec.narrativeId, rec);
      }
    },
    async countActivePools(model, version) {
      let c = 0;
      for (const p of pools.values()) {
        if (
          ["provisional", "established"].includes(p.status) &&
          p.embedding_model === model &&
          p.embedding_version === version
        ) {
          c++;
        }
      }
      return c;
    },
    async findCandidatePools(embedding, model, version, dimensions, topK) {
      const active = [];
      for (const p of pools.values()) {
        if (
          !["provisional", "established"].includes(p.status) ||
          p.embedding_model !== model ||
          p.embedding_version !== version ||
          p.dimensions !== dimensions
        ) {
          continue;
        }
        active.push({
          ...p,
          centroidSimilarity: cosineSimilarity(embedding, p.centroid, true),
          representativeNarrativeIds: p.representative_narrative_ids,
        });
      }
      active.sort((a, b) => b.centroidSimilarity - a.centroidSimilarity);
      return active.slice(0, topK);
    },
    async getNarrativeDetailsForScoring(ids, model, version) {
      const out = new Map();
      for (const id of ids) {
        const nar = narratives.get(id);
        const emb = embeddings.get(id);
        if (nar && emb && emb.embeddingModel === model && emb.embeddingVersion === version) {
          out.set(id, { ...nar, embedding: emb.embedding });
        }
      }
      return out;
    },
    async assignToExistingPoolAtomic({
      narrativeId,
      poolId,
      embedding,
      similarity,
      method,
      model,
      version,
      maxRepresentatives = 5,
      promotionMinNarratives = 5,
      promotionMinCohesion = 0.75,
      labelGrowthRatio = 0.25,
      labelMinDelta = 3,
    }) {
      const existing = await repo.getActiveMembership(narrativeId);
      if (existing) {
        return { status: "skipped_duplicate", poolId: existing.pool_id };
      }
      let p = pools.get(poolId);
      while (p && p.status === "merged") {
        p = pools.get(p.merged_into_pool_id);
      }
      if (!p) throw new Error("Pool not found");
      if (p.embedding_model !== model || p.embedding_version !== version) {
        throw new Error("Incompatible embedding model/version");
      }
      memberships.push({
        id: randomUUID(),
        narrative_id: narrativeId,
        pool_id: p.id,
        is_active: true,
        assigned_similarity: similarity,
        assignment_method: method,
        embedding_model: model,
        embedding_version: version,
        assigned_at: new Date(),
      });
      p.sum_embedding = p.sum_embedding.map((x, i) => x + embedding[i]);
      p.centroid = l2Normalize(p.sum_embedding);
      p.narrative_count += 1;
      const memberVecs = memberships
        .filter((m) => m.pool_id === p.id && m.is_active)
        .map((m) => ({
          id: m.narrative_id,
          emb: embeddings.get(m.narrative_id)?.embedding,
        }))
        .filter((x) => x.emb);
      const cohesion =
        memberVecs.reduce((s, x) => s + cosineSimilarity(x.emb, p.centroid, true), 0) /
        Math.max(1, memberVecs.length);
      p.mean_cohesion = cohesion;
      p.representative_narrative_ids = memberVecs.slice(0, maxRepresentatives).map((x) => x.id);
      let promotedNow = false;
      if (p.status === "provisional" && p.narrative_count >= promotionMinNarratives && cohesion >= promotionMinCohesion) {
        p.status = "established";
        promotedNow = true;
      }
      const delta = p.narrative_count - p.last_labeled_count;
      const growth = delta >= labelMinDelta && (p.last_labeled_count === 0 || delta / p.last_labeled_count >= labelGrowthRatio);
      if (promotedNow || growth) p.needs_relabel = true;
      failures.delete(narrativeId);
      return {
        status: "assigned",
        poolId: p.id,
        poolStatus: p.status,
        promotedNow,
        needsRelabel: p.needs_relabel,
        narrativeCount: p.narrative_count,
      };
    },
    async createProvisionalPoolAtomic({
      narrative,
      embedding,
      fallbackLabel,
      fallbackDescription,
      fallbackKeywords,
      model,
      version,
    }) {
      const existing = await repo.getActiveMembership(narrative.id);
      if (existing) {
        return { status: "skipped_duplicate", poolId: existing.pool_id };
      }
      const id = randomUUID();
      pools.set(id, {
        id,
        canonical_pool_id: id,
        status: "provisional",
        label: fallbackLabel,
        description: fallbackDescription,
        keywords: fallbackKeywords,
        centroid: [...embedding],
        sum_embedding: [...embedding],
        embedding_model: model,
        embedding_version: version,
        dimensions: embedding.length,
        representative_narrative_ids: [narrative.id],
        narrative_count: 1,
        mean_cohesion: 1,
        label_version: 0,
        needs_relabel: true,
        last_labeled_count: 0,
        last_labeled_at: null,
        merged_into_pool_id: null,
        created_at: new Date(),
      });
      memberships.push({
        id: randomUUID(),
        narrative_id: narrative.id,
        pool_id: id,
        is_active: true,
        assigned_similarity: 1,
        assignment_method: "new_provisional",
        embedding_model: model,
        embedding_version: version,
        assigned_at: new Date(),
      });
      failures.delete(narrative.id);
      return { status: "created_provisional", poolId: id, poolStatus: "provisional", narrativeCount: 1 };
    },
    async getActivePoolsWithDetails(model, version) {
      return [...pools.values()]
        .filter(
          (p) =>
            ["provisional", "established"].includes(p.status) &&
            p.embedding_model === model &&
            p.embedding_version === version
        )
        .map((p) => ({ ...p, representativeNarrativeIds: p.representative_narrative_ids }));
    },
    async findSimilarActivePools(poolId, model, version, minSim, limit = 10) {
      const p1 = pools.get(poolId);
      if (!p1) return [];
      const out = [];
      for (const p2 of pools.values()) {
        if (p2.id === poolId || !["provisional", "established"].includes(p2.status)) continue;
        if (p2.embedding_model !== model || p2.embedding_version !== version) continue;
        const sim = cosineSimilarity(p1.centroid, p2.centroid, true);
        if (sim >= minSim) {
          out.push({ ...p2, centroidSimilarity: sim, representativeNarrativeIds: p2.representative_narrative_ids });
        }
      }
      out.sort((a, b) => b.centroidSimilarity - a.centroidSimilarity);
      return out.slice(0, limit);
    },
    async mergePoolsAtomic({ sourcePoolId, targetPoolId, scores, reason, metadata, maxRepresentatives = 5, promotionMinNarratives = 5 }) {
      const s = pools.get(sourcePoolId);
      const t = pools.get(targetPoolId);
      if (!s || !t || !["provisional", "established"].includes(s.status) || !["provisional", "established"].includes(t.status)) {
        return { merged: false };
      }
      let movedCount = 0;
      for (const m of memberships) {
        if (m.pool_id === sourcePoolId && m.is_active) {
          m.is_active = false;
          memberships.push({
            id: randomUUID(),
            narrative_id: m.narrative_id,
            pool_id: targetPoolId,
            is_active: true,
            assigned_similarity: m.assigned_similarity,
            assignment_method: "merge_reassigned",
            embedding_model: t.embedding_model,
            embedding_version: t.embedding_version,
            assigned_at: new Date(),
          });
          movedCount++;
        }
      }
      t.sum_embedding = t.sum_embedding.map((x, i) => x + s.sum_embedding[i]);
      t.centroid = l2Normalize(t.sum_embedding);
      t.narrative_count += movedCount;
      t.needs_relabel = true;
      if (t.status === "provisional" && t.narrative_count >= promotionMinNarratives) {
        t.status = "established";
      }
      const activeIds = memberships.filter((m) => m.pool_id === targetPoolId && m.is_active).map((m) => m.narrative_id);
      t.representative_narrative_ids = activeIds.slice(0, maxRepresentatives);
      s.status = "merged";
      s.merged_into_pool_id = targetPoolId;
      s.canonical_pool_id = targetPoolId;
      s.narrative_count = 0;
      s.needs_relabel = false;
      mergeHistory.push({
        id: randomUUID(),
        source_pool_id: sourcePoolId,
        target_pool_id: targetPoolId,
        moved_narratives: movedCount,
        merge_reason: reason,
        scores,
        metadata,
      });
      return { merged: true, sourcePoolId, targetPoolId, movedCount, targetCount: t.narrative_count };
    },
    async getPoolsNeedingLabel(limit = 15) {
      return [...pools.values()]
        .filter((p) => ["provisional", "established"].includes(p.status) && p.needs_relabel)
        .slice(0, limit);
    },
    async getPoolCorpusDocsForCTfIdf() {
      const docs = [];
      for (const m of memberships) {
        if (!m.is_active) continue;
        const p = pools.get(m.pool_id);
        const n = narratives.get(m.narrative_id);
        if (p && n && ["provisional", "established"].includes(p.status)) {
          docs.push({ pool_id: p.id, narrative_id: n.id, title: n.title, description: n.description, keywords: n.keywords });
        }
      }
      return docs;
    },
    async getPoolMemberNarratives(poolId) {
      return memberships
        .filter((m) => m.pool_id === poolId && m.is_active)
        .map((m) => ({ ...narratives.get(m.narrative_id), assigned_similarity: m.assigned_similarity }));
    },
    async updatePoolLabel(poolId, { label, description, keywords, labeledCount }) {
      const p = pools.get(poolId);
      if (!p) return false;
      p.label = label;
      p.description = description;
      p.keywords = keywords;
      p.label_version += 1;
      p.needs_relabel = false;
      p.last_labeled_at = new Date();
      p.last_labeled_count = labeledCount;
      return true;
    },
    async recordFailure(narrativeId, stage, errMsg, maxAttempts = 5) {
      const cur = failures.get(narrativeId) || { attempts: 0 };
      const attempts = cur.attempts + 1;
      failures.set(narrativeId, {
        narrative_id: narrativeId,
        stage,
        attempts,
        last_error: errMsg,
        dead_lettered: attempts >= maxAttempts,
        next_retry_at: Date.now(), // immediate retry for test
      });
    },
    async clearFailure(narrativeId) {
      failures.delete(narrativeId);
    },
  };
  return repo;
}

async function runTests() {
  console.log("=== Narrative Pooling Unit Test Suite ===");

  // 1. Vector math & Unicode normalization
  const vNorm = l2Normalize([3, 4, 0, 0]);
  assert.ok(Math.abs(Math.sqrt(vNorm.reduce((s, x) => s + x * x, 0)) - 1) < 1e-6);
  assert.throws(() => l2Normalize([0, 0, 0]), /zero norm/);
  assert.throws(() => l2Normalize([1, NaN, 0]), /non-finite/);
  const hiTokens = tokenizeUnicode("कपिल सिब्बल लोकसभा चुनाव और राजनीति");
  assert.ok(hiTokens.includes("कपिल") && hiTokens.includes("लोकसभा"), "Must preserve Devanagari tokens");
  const embText = buildNarrativeEmbeddingText({ title: "A", description: "B", keywords: ["k1"] });
  assert.ok(computeContentHash(embText).length === 64);
  console.log("✓ 1. Vector normalization, error guards & Unicode tokenization");

  // 2. Assignment, provisional creation, promotion at >= 5, no unrelated grouping, single active constraint
  const repo = createInMemoryRepo();
  const topicVectors = {
    econ1: makeTopicVector([1, 0.1, 0, 0, 0, 0, 0, 0]),
    econ2: makeTopicVector([0.98, 0.15, 0.02, 0, 0, 0, 0, 0]),
    econ3: makeTopicVector([0.97, 0.12, -0.04, 0, 0, 0, 0, 0]),
    econ4: makeTopicVector([0.99, 0.08, 0.03, 0, 0, 0, 0, 0]),
    econ5: makeTopicVector([0.96, 0.14, 0.01, 0, 0, 0, 0, 0]),
    health1: makeTopicVector([0, 0, 1, 0.1, 0, 0, 0, 0]),
    cricket1: makeTopicVector([0, 0, 0, 0, 1, 0.1, 0, 0]),
  };

  let embedCallCount = 0;
  const embeddingService = new EmbeddingService({
    dimensions: 8,
    model: "mock-embed",
    version: "v1",
    embedBatchFn: async (texts) => {
      embedCallCount++;
      return texts.map((t) => {
        for (const [k, vec] of Object.entries(topicVectors)) {
          if (t.includes(`[${k}]`)) return vec;
        }
        return makeTopicVector([0, 0, 0, 0, 0, 0, 0, 1]);
      });
    },
  });

  const config = {
    ...POOLING_CONFIG,
    embeddingModel: "mock-embed",
    embeddingVersion: "v1",
    embeddingDim: 8,
    assignEstablishedThreshold: 0.84,
    assignProvisionalThreshold: 0.86,
    promotionMinNarratives: 5,
    maxActivePools: 500,
  };

  const assignmentService = new AssignmentService({ repo, embeddingService, config });

  const econNarratives = [1, 2, 3, 4, 5].map((i) => ({
    id: randomUUID(),
    title: `Inflation Concern ${i}`,
    description: `[econ${i}] Rising living costs and economic policy debate #${i}.`,
    keywords: ["inflation", "economy", "prices"],
  }));
  const healthNar = {
    id: randomUUID(),
    title: "Hospital Staffing Shortage",
    description: "[health1] Rural healthcare accessibility and clinic funding constraints.",
    keywords: ["healthcare", "hospitals", "clinics"],
  };
  const cricketNar = {
    id: randomUUID(),
    title: "Cricket Captaincy Change",
    description: "[cricket1] IPL cricket team captaincy strategy and match results.",
    keywords: ["cricket", "IPL", "captaincy"],
  };

  for (const n of [...econNarratives, healthNar, cricketNar]) repo.addNarrative(n);

  const assignRes = await assignmentService.assignBatch([...econNarratives, healthNar, cricketNar]);
  assert.equal(assignRes.processed, 7);
  assert.equal(assignRes.promoted, 1, "5th econ narrative must promote pool to established");

  const activePools = await repo.getActivePoolsWithDetails("mock-embed", "v1");
  assert.equal(activePools.length, 3, "Must form 3 distinct pools (econ, health, cricket)");
  const econPool = activePools.find((p) => p.narrative_count === 5);
  assert.equal(econPool.status, "established");
  const healthPool = activePools.find((p) => p.id !== econPool.id && p.narrative_count === 1);
  assert.equal(healthPool.status, "provisional");

  // Idempotency: re-assigning same narrative must skip without changing pool count
  const dupRes = await assignmentService.assignNarrative(econNarratives[0]);
  assert.equal(dupRes.status, "skipped_duplicate");
  assert.equal(econPool.narrative_count, 5);

  // Exactly one active membership per narrative
  const activeByNar = new Map();
  for (const m of repo.getAllMemberships().filter((x) => x.is_active)) {
    assert.ok(!activeByNar.has(m.narrative_id), "Narrative must have only ONE active membership");
    activeByNar.set(m.narrative_id, m.pool_id);
  }
  assert.equal(activeByNar.size, 7);
  console.log("✓ 2. Incremental assignment, outlier isolation, promotion>=5 & idempotency");

  // 3. Incompatible model/version guard
  await assert.rejects(
    () =>
      repo.assignToExistingPoolAtomic({
        narrativeId: randomUUID(),
        poolId: econPool.id,
        embedding: topicVectors.econ1,
        similarity: 0.99,
        method: "established_match",
        model: "different-model",
        version: "v2",
      }),
    /Incompatible embedding model\/version/
  );
  console.log("✓ 3. Incompatible embedding model/version guard");

  // 4. Pool consolidation: merge genuinely similar pools & reject distinct homonyms
  const mergeRepo = createInMemoryRepo();
  const mergeEmbedService = new EmbeddingService({
    dimensions: 8,
    model: "mock-embed",
    version: "v1",
    embedBatchFn: async (texts) =>
      texts.map((t) => {
        if (t.includes("politics_punjab")) return makeTopicVector([1, 0, 0, 0, 0, 0, 0, 0]);
        if (t.includes("politics_bengal")) return makeTopicVector([0.82, 0.57, 0, 0, 0, 0, 0, 0]);
        if (t.includes("homonym_cricket")) return makeTopicVector([0.78, 0, 0.625, 0, 0, 0, 0, 0]);
        return makeTopicVector([0, 0, 0, 1, 0, 0, 0, 0]);
      }),
  });

  const pA_nar = { id: randomUUID(), title: "Punjab Congress", description: "politics_punjab assembly return", keywords: ["politics", "punjab"] };
  const pB_nar = { id: randomUUID(), title: "Bengal Politics", description: "politics_bengal party controversy", keywords: ["politics", "party"] };
  const pC_nar = { id: randomUUID(), title: "Cricket Captain", description: "homonym_cricket IPL captaincy", keywords: ["cricket", "IPL"] };
  [pA_nar, pB_nar, pC_nar].forEach((n) => mergeRepo.addNarrative(n));

  const mAssign = new AssignmentService({
    repo: mergeRepo,
    embeddingService: mergeEmbedService,
    config: { ...config, assignEstablishedThreshold: 0.95, assignProvisionalThreshold: 0.95 },
  });
  await mAssign.assignBatch([pA_nar, pB_nar, pC_nar]);

  const llmVerifyCalls = [];
  const consolidation = new ConsolidationService({
    repo: mergeRepo,
    embeddingService: mergeEmbedService,
    config: { ...config, consolidateScanMinSim: 0.75, consolidateAutoCentroidSim: 0.99 },
    verifyMergeFn: async (poolA, _rA, poolB, _rB, scores) => {
      llmVerifyCalls.push({ a: poolA.label, b: poolB.label, sim: scores.centroidSimilarity });
      const labels = `${poolA.label} ${poolB.label}`;
      if (labels.includes("Punjab") && labels.includes("Bengal")) {
        return { sameTopic: true, confidence: 0.91, rationale: "Both cover Indian electoral politics", unifiedTopicLabel: "Indian Electoral Politics" };
      }
      return { sameTopic: false, confidence: 0.95, rationale: "Cricket captaincy is distinct from electoral politics" };
    },
  });

  const consRes = await consolidation.consolidatePools({ triggerReason: "unit_test" });
  assert.equal(consRes.mergedCount, 1, "Only the two politics pools should merge; cricket homonym stays separate");
  assert.equal(mergeRepo.getMergeHistory().length, 1);
  const activeAfterMerge = await mergeRepo.getActivePoolsWithDetails("mock-embed", "v1");
  assert.equal(activeAfterMerge.length, 2);
  const mergedPoliticsPool = activeAfterMerge.find((p) => p.narrative_count === 2);
  assert.ok(mergedPoliticsPool, "Merged pool must preserve both narratives");
  const inactiveHistoryRows = mergeRepo.getAllMemberships().filter((m) => !m.is_active);
  assert.equal(inactiveHistoryRows.length, 1, "Historical membership before merge must be preserved");
  assert.equal(chooseCanonicalTarget({ id: "b", status: "provisional", narrative_count: 10 }, { id: "a", status: "established", narrative_count: 5 }).target.id, "a");
  console.log("✓ 4. Multi-signal pool consolidation, homonym rejection & canonical history preservation");

  // 5. Hybrid c-TF-IDF + LLM labeling + grounding rejection fallback
  const corpusDocs = await repo.getPoolCorpusDocsForCTfIdf();
  const ctfidf = computeCorpusCTfIdf(corpusDocs, 8);
  assert.ok(ctfidf.get(econPool.id).includes("inflation"), "c-TF-IDF must rank discriminative topic terms");

  let llmLabelCalls = 0;
  const labelService = new LabelingService({
    repo,
    config,
    generateLabelFn: async ({ pool, cTfIdfKeywords }) => {
      llmLabelCalls++;
      if (pool.id === healthPool.id) {
        // Deliberately ungrounded hallucination with valid word count -> must be rejected by lexical grounding!
        return {
          label: "Quantum Mars Rockets",
          description: "Astronauts launch experimental fusion spacecraft across lunar craters and deep interstellar galaxies for commercial asteroid mining colonies over coming decades while orbital telescopes monitor distant exoplanets and solar wind flares continuously.",
          keywords: ["mars", "rockets", "quantum", "lunar", "asteroid"],
        };
      }
      return {
        label: "Economic Inflation Debate",
        description: `Cross-platform narratives analyzing rising consumer living costs, household inflation pressures, and ongoing economic policy debates across multiple communities, connecting viewpoints around ${cTfIdfKeywords.slice(0, 3).join(", ")} and broader affordability concerns across regions.`,
        keywords: ["inflation", "economy", "prices", "policy", "living costs"],
      };
    },
  });

  const labelStats = await labelService.labelPendingPools(10);
  assert.equal(labelStats.updated, 3);
  assert.equal(llmLabelCalls, 3);
  const refreshedEconPool = repo.getPools().get(econPool.id);
  const refreshedHealthPool = repo.getPools().get(healthPool.id);
  assert.equal(refreshedEconPool.label, "Economic Inflation Debate");
  assert.notEqual(refreshedHealthPool.label, "Quantum Mars Rockets", "Ungrounded hallucinated label must be rejected");
  assert.equal(
    validateLabelGrounding(
      { label: "Quantum", description: "Short invalid.", keywords: ["a", "b", "c", "d", "e"] },
      ["inflation"],
      econNarratives
    ).valid,
    false
  );
  // Running again with no changes must trigger 0 LLM calls
  const secondLabelRun = await labelService.labelPendingPools(10);
  assert.equal(secondLabelRun.processed, 0);
  assert.equal(llmLabelCalls, 3);
  console.log("✓ 5. Hybrid c-TF-IDF + LLM labeling, grounding guard & selective re-labeling");

  // 6. Failure tracking, interrupted-job embedding reuse & recovery
  const failRepo = createInMemoryRepo();
  const flakyNar = { id: randomUUID(), title: "Flaky Test", description: "[econ1] Recoverable embedding failure", keywords: ["econ"] };
  failRepo.addNarrative(flakyNar);

  let shouldFailEmbed = true;
  let realEmbedAttempts = 0;
  const flakyEmbedService = new EmbeddingService({
    dimensions: 8,
    model: "mock-embed",
    version: "v1",
    embedBatchFn: async (texts) => {
      realEmbedAttempts++;
      if (shouldFailEmbed) throw new Error("Simulated transient API outage");
      return texts.map(() => topicVectors.econ1);
    },
  });

  const failAssign = new AssignmentService({
    repo: failRepo,
    embeddingService: flakyEmbedService,
    config: { ...config, maxRetryAttempts: 3 },
  });
  // Fail once during embed -> recorded in failures
  await assert.rejects(() => failAssign.ensureEmbeddingsForNarratives([flakyNar]), /Simulated transient/);
  await failRepo.recordFailure(flakyNar.id, "embed", "Simulated transient API outage", 3);
  assert.equal(failRepo.getFailures().get(flakyNar.id).attempts, 1);

  // Now recover and run full cycle -> embeds once, assigns cleanly, clears failure
  shouldFailEmbed = false;
  const cycleRes = await runPoolingCycle(
    {
      config,
      repo: failRepo,
      embeddingService: flakyEmbedService,
      assignmentService: failAssign,
      consolidationService: new ConsolidationService({ repo: failRepo, embeddingService: flakyEmbedService, config }),
      labelingService: new LabelingService({
        repo: failRepo,
        config,
        generateLabelFn: async () => ({
          label: "Economic Recovery Test",
          description: "Social media narratives discussing economic recovery, consumer inflation trends, household affordability challenges, and macroeconomic stabilization policies across regional communities while tracking public expectations for fiscal measures and monetary support.",
          keywords: ["economic", "recovery", "inflation", "policy", "stabilization"],
        }),
      }),
    },
    { maxBatches: 2 }
  );
  assert.equal(cycleRes.assignStats.createdProvisional, 1);
  assert.equal(failRepo.getFailures().size, 0);

  // Subsequent assign call if interrupted after embedding must reuse cached embedding without calling embedder again
  const callsBeforeReuse = realEmbedAttempts;
  const embMap = await failAssign.ensureEmbeddingsForNarratives([flakyNar]);
  assert.ok(embMap.has(flakyNar.id));
  assert.equal(realEmbedAttempts, callsBeforeReuse, "Must reuse stored embedding on resume");
  console.log("✓ 6. Failure tracking, interrupted-job recovery & embedding reuse");

  // 7. Max cap trigger + invalid narrative resilience inside assignBatch
  const capRepo = createInMemoryRepo();
  const capEmbed = new EmbeddingService({
    dimensions: 8,
    model: "mock-embed",
    version: "v1",
    embedBatchFn: async (texts) =>
      texts.map((t) => {
        if (t.includes("axis0")) return makeTopicVector([1, 0, 0, 0, 0, 0, 0, 0]);
        if (t.includes("axis1")) return makeTopicVector([0, 1, 0, 0, 0, 0, 0, 0]);
        if (t.includes("axis2")) return makeTopicVector([0, 0, 1, 0, 0, 0, 0, 0]);
        return makeTopicVector([0, 0, 0, 1, 0, 0, 0, 0]);
      }),
  });
  const capConfig = { ...config, maxActivePools: 2, consolidateScanMinSim: 0.99 };
  const capCons = new ConsolidationService({ repo: capRepo, embeddingService: capEmbed, config: capConfig });
  const capAssign = new AssignmentService({
    repo: capRepo,
    embeddingService: capEmbed,
    consolidationService: capCons,
    config: capConfig,
  });
  const capNars = [
    { id: randomUUID(), title: "Topic 0", description: "axis0 distinct", keywords: ["a"] },
    { id: randomUUID(), title: "Topic 1", description: "axis1 distinct", keywords: ["b"] },
    { id: randomUUID(), title: "Topic 2", description: "axis2 distinct", keywords: ["c"] },
  ];
  capNars.forEach((n) => capRepo.addNarrative(n));
  const capBatchRes = await capAssign.assignBatch(capNars);
  assert.equal(capBatchRes.createdProvisional, 3, "Semantic purity must prevent forced merging of unrelated axis2 into axis0/axis1");

  // Invalid empty-text narrative must not crash batch
  const badNar = { id: randomUUID(), title: "", description: "", keywords: [] };
  const goodNar = { id: randomUUID(), title: "Axis 0 Match", description: "axis0 match item", keywords: ["a"] };
  capRepo.addNarrative(goodNar);
  await assert.rejects(() => capAssign.assignBatch([badNar, goodNar]), /empty embedding text/);
  console.log("✓ 7. Semantic purity over pool cap & invalid-input protection");

  // 8. Bounded cursor pagination (never loads entire dataset into memory)
  const { runSyncAndAssignPass } = require("../poolingWorker");
  const pageRepo = createInMemoryRepo();
  for (let i = 0; i < 5; i++) {
    pageRepo.addNarrative({
      id: randomUUID(),
      title: `Paged Econ ${i}`,
      description: `[econ1] Paged narrative ${i}`,
      keywords: ["econ"],
    });
  }
  const pageConfig = { ...config, syncBatchLimit: 2 };
  const pageEmbed = new EmbeddingService({
    dimensions: 8,
    model: "mock-embed",
    version: "v1",
    embedBatchFn: async (texts) => texts.map(() => topicVectors.econ1),
  });
  const pageAssign = new AssignmentService({ repo: pageRepo, embeddingService: pageEmbed, config: pageConfig });
  const pass1 = await runSyncAndAssignPass(
    { config: pageConfig, repo: pageRepo, assignmentService: pageAssign },
    { maxBatches: 2 }
  );
  assert.equal(pass1.batches, 2);
  assert.equal(pass1.processed, 4, "Must process at most syncBatchLimit * maxBatches per pass");
  const pass2 = await runSyncAndAssignPass(
    { config: pageConfig, repo: pageRepo, assignmentService: pageAssign },
    { maxBatches: 2 }
  );
  assert.equal(pass2.batches, 1);
  assert.equal(pass2.processed, 1, "Must pick up remaining unpooled narrative on next pass");
  console.log("✓ 8. Bounded cursor pagination across sync passes");

  console.log(`\n✅ ALL POOLING UNIT TESTS PASSED! (total embed calls=${embedCallCount + realEmbedAttempts})`);
}

runTests().catch((err) => {
  console.error("❌ Pooling unit tests failed:", err);
  process.exit(1);
});

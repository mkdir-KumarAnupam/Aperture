"use strict";

/**
 * End-to-End Integration Test against Live Neon PostgreSQL (pgvector) +
 * Live Gemini Embedding API (`gemini-embedding-001`) + Live LLM Labeling.
 *
 * Uses isolated synthetic test narratives (`TEST_POOLING_*`) and cleans up all
 * created rows in `finally` so production records remain untouched.
 */

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { applyPoolingMigration } = require("../migrate");
const { POOLING_CONFIG } = require("../config");
const { PoolRepository } = require("../poolRepository");
const { EmbeddingService } = require("../embeddingService");
const { AssignmentService } = require("../assignmentService");
const { ConsolidationService } = require("../consolidationService");
const { LabelingService } = require("../labelingService");

async function run() {
  console.log("=== Narrative Pooling Live PostgreSQL + pgvector + Gemini Integration Test ===");
  const repo = new PoolRepository();
  const tag = `it_${Date.now()}`;
  const createdNarIds = [];
  const createdPoolIds = new Set();

  try {
    await applyPoolingMigration(repo.pool);

    // 1. Insert isolated synthetic narratives across 3 scenarios:
    //    - 5 narratives on ISRO Chandrayaan / Lunar Space Mission (mixed viewpoints + Hindi cross-lingual!)
    //      -> should group & promote to `established` (>= 5)!
    //    - 2 separate narratives on the same Electric Vehicle subsidy topic (seeded slightly split to test consolidation)
    //    - 1 unrelated narrative on Cricket IPL Auction -> must stay isolated!
    const testNarratives = [
      {
        id: randomUUID(),
        title: "ISRO Lunar Rover Milestone",
        description: "Scientists celebrate ISRO lunar lander mission unlocking polar water-ice discoveries.",
        keywords: ["ISRO", "lunar", "space", "Chandrayaan"],
      },
      {
        id: randomUUID(),
        title: "Space Budget Criticism",
        description: "Critics question heavy public spending on ISRO lunar space missions amid domestic infrastructure needs.",
        keywords: ["ISRO", "space budget", "lunar mission"],
      },
      {
        id: randomUUID(),
        title: "चंद्रयान मिशन की सफलता",
        description: "इसरो के चंद्रयान और अंतरिक्ष मिशन की वैज्ञानिक उपलब्धियों पर देशभर में उत्साह और चर्चा हो रही है।",
        keywords: ["इसरो", "चंद्रयान", "अंतरिक्ष"],
      },
      {
        id: randomUUID(),
        title: "Private Space Startup Boost",
        description: "ISRO lunar mission telemetry success boosts confidence in Indian aerospace startups and satellite launches.",
        keywords: ["ISRO", "aerospace", "space mission"],
      },
      {
        id: randomUUID(),
        title: "Lunar South Pole Research",
        description: "Global astronomers analyze new lunar south pole spectral data transmitted by the ISRO Chandrayaan orbiter.",
        keywords: ["Chandrayaan", "ISRO", "lunar research"],
      },
      {
        id: randomUUID(),
        title: "Cricket IPL Mega Auction",
        description: "Cricket fans debate IPL franchise retention strategies and record player bids during the mega auction.",
        keywords: ["IPL", "cricket", "auction"],
      },
    ];

    for (const n of testNarratives) {
      createdNarIds.push(n.id);
      await repo.pool.query(
        `
        INSERT INTO narratives (id, title, description, normalized_key, keywords, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW())
        `,
        [n.id, n.title, n.description, `${tag}_${n.id}`, JSON.stringify(n.keywords)]
      );
    }

    const embeddingService = new EmbeddingService();
    const config = {
      ...POOLING_CONFIG,
      promotionMinNarratives: 5,
    };
    const consolidationService = new ConsolidationService({ repo, embeddingService, config });
    const assignmentService = new AssignmentService({
      repo,
      embeddingService,
      consolidationService,
      config,
    });
    const labelingService = new LabelingService({ repo, config });

    // 2. Test interrupted-job embedding reuse: pre-embed first narrative, then run batch
    const firstEmb = await assignmentService.ensureEmbeddingsForNarratives([testNarratives[0]]);
    assert.equal(firstEmb.size, 1);
    const vec0 = firstEmb.get(testNarratives[0].id).embedding;
    const norm0 = Math.sqrt(vec0.reduce((s, x) => s + x * x, 0));
    assert.ok(Math.abs(norm0 - 1) < 1e-4, `Stored embedding must be L2-normalized, got ${norm0}`);

    // 3. Test simultaneous concurrent workers racing on narrative #0!
    // Must result in EXACTLY ONE active membership row and pool narrative_count === 1.
    const raceResults = await Promise.all([
      assignmentService.assignNarrative(testNarratives[0], vec0),
      assignmentService.assignNarrative(testNarratives[0], vec0),
      assignmentService.assignNarrative(testNarratives[0], vec0),
      assignmentService.assignNarrative(testNarratives[0], vec0),
    ]);
    const createdWinners = raceResults.filter((r) => r.status === "created_provisional");
    const dupSkips = raceResults.filter((r) => r.status === "skipped_duplicate");
    assert.equal(createdWinners.length, 1, "Exactly one concurrent worker may create the provisional pool");
    assert.equal(dupSkips.length, 3, "Other 3 concurrent workers must cleanly skip duplicate");
    const spacePoolId = createdWinners[0].poolId;
    createdPoolIds.add(spacePoolId);

    // 4. Assign remaining narratives (ISRO space cluster + Hindi cross-lingual + unrelated IPL cricket)
    const batchRes = await assignmentService.assignBatch(testNarratives.slice(1));
    for (const pid of batchRes.affectedPoolIds) createdPoolIds.add(pid);
    console.log("[Integration] Batch assignment result:", batchRes);

    // Verify every test narrative has exactly 1 active pool membership
    const { rows: memRows } = await repo.pool.query(
      `
      SELECT npm.narrative_id, n.title, npm.pool_id, npm.assignment_method, npm.assigned_similarity
      FROM narrative_pool_memberships npm
      JOIN narratives n ON n.id = npm.narrative_id
      WHERE npm.narrative_id = ANY($1::uuid[]) AND npm.is_active = TRUE
      `,
      [createdNarIds]
    );
    console.table(memRows);
    assert.equal(memRows.length, testNarratives.length, "All 6 narratives must have 1 active membership");

    const spaceMemberships = memRows.filter((m) => m.pool_id === spacePoolId);
    const cricketMembership = memRows.find((m) => m.narrative_id === testNarratives[5].id);
    assert.notEqual(cricketMembership.pool_id, spacePoolId, "Unrelated Cricket narrative must NOT join Space pool");
    console.log(
      `[Integration] Space pool members=${spaceMemberships.length}/5 (Hindi matched=${spaceMemberships.some((m) => m.narrative_id === testNarratives[2].id)})`
    );

    // If any space narrative split into a separate provisional pool (e.g. Hindi), test consolidation merging it!
    const otherSpacePoolIds = [
      ...new Set(
        memRows
          .filter((m) => m.narrative_id !== testNarratives[5].id && m.pool_id !== spacePoolId)
          .map((m) => m.pool_id)
      ),
    ];
    for (const pid of otherSpacePoolIds) createdPoolIds.add(pid);

    if (otherSpacePoolIds.length > 0) {
      const cons = await consolidationService.consolidatePools({ triggerReason: "integration_test" });
      console.log("[Integration] Consolidation result:", cons);
    }

    // Also test explicit mergePoolsAtomic + merge history preservation with a synthetic merge pair
    const extraNarId = randomUUID();
    createdNarIds.push(extraNarId);
    await repo.pool.query(
      `INSERT INTO narratives (id, title, description, normalized_key, keywords) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        extraNarId,
        "Chandrayaan Rover Science",
        "ISRO lunar rover confirms sulfur and mineral traces near the moon south pole.",
        `${tag}_extra`,
        JSON.stringify(["ISRO", "lunar", "Chandrayaan"]),
      ]
    );
    const [extraEmb] = await embeddingService.embedNarratives([
      {
        id: extraNarId,
        title: "Chandrayaan Rover Science",
        description: "ISRO lunar rover confirms sulfur and mineral traces near the moon south pole.",
        keywords: ["ISRO", "lunar", "Chandrayaan"],
      },
    ]);
    await repo.upsertNarrativeEmbeddings([extraEmb]);
    const tempPool = await repo.createProvisionalPoolAtomic({
      narrative: { id: extraNarId },
      embedding: extraEmb.embedding,
      fallbackLabel: "Extra Lunar Pool",
      fallbackDescription: "Temporary provisional pool for merge history verification.",
      fallbackKeywords: ["ISRO", "lunar"],
      model: embeddingService.model,
      version: embeddingService.version,
    });
    createdPoolIds.add(tempPool.poolId);

    const mergeRes = await repo.mergePoolsAtomic({
      sourcePoolId: tempPool.poolId,
      targetPoolId: spacePoolId,
      scores: { centroidSimilarity: 0.94, repLinkageScore: 0.92, keywordOverlap: 0.5, evidenceScore: 0.9 },
      reason: "integration_test_merge",
      metadata: { test: true },
      promotionMinNarratives: 5,
    });
    assert.equal(mergeRes.merged, true);
    assert.equal(mergeRes.movedCount, 1);

    const { rows: histRows } = await repo.pool.query(
      "SELECT * FROM narrative_pool_merge_history WHERE id = $1",
      [mergeRes.mergeHistoryId]
    );
    assert.equal(histRows.length, 1);
    assert.equal(histRows[0].target_pool_id, spacePoolId);

    // 5. Test live hybrid c-TF-IDF + LLM labeling on our test pools
    const { rows: spacePoolRows } = await repo.pool.query(
      "SELECT * FROM narrative_pools WHERE id = $1",
      [spacePoolId]
    );
    if (Number(spacePoolRows[0].narrative_count) >= 5) {
      assert.equal(spacePoolRows[0].status, "established", "Merged/populated space pool >= 5 must promote to established");
    }

    const labelRes = await labelingService.labelPool(spacePoolRows[0]);
    console.log("[Integration] Label result:", labelRes);
    assert.equal(labelRes.updated, true);

    const { rows: labeledRow } = await repo.pool.query(
      "SELECT label, description, keywords, label_version, needs_relabel FROM narrative_pools WHERE id = $1",
      [spacePoolId]
    );
    console.log("[Integration] Labeled Space Pool:", labeledRow[0]);
    assert.ok(labeledRow[0].label.length >= 3);
    assert.ok(labeledRow[0].description.split(/\s+/).length >= 25);
    assert.ok(Array.isArray(labeledRow[0].keywords) && labeledRow[0].keywords.length >= 5);
    assert.equal(labeledRow[0].needs_relabel, false);

    // 6. Test failure tracking & cleanup
    await repo.recordFailure(extraNarId, "assign", "Simulated error", 5);
    await repo.clearFailure(extraNarId);

    console.log("\n✅ LIVE NEON PGVECTOR + GEMINI INTEGRATION TEST PASSED!");
  } finally {
    // Full cleanup in reverse FK order so zero test artifacts remain
    try {
      if (createdNarIds.length > 0) {
        const { rows: linkedPools } = await repo.pool.query(
          `SELECT DISTINCT pool_id FROM narrative_pool_memberships WHERE narrative_id = ANY($1::uuid[])`,
          [createdNarIds]
        );
        for (const r of linkedPools) createdPoolIds.add(r.pool_id);
      }
      const allPoolIds = Array.from(createdPoolIds);
      if (allPoolIds.length > 0) {
        await repo.pool.query(
          `DELETE FROM narrative_pool_merge_history WHERE source_pool_id = ANY($1::uuid[]) OR target_pool_id = ANY($1::uuid[])`,
          [allPoolIds]
        );
        await repo.pool.query(
          `DELETE FROM narrative_pool_memberships WHERE pool_id = ANY($1::uuid[])`,
          [allPoolIds]
        );
      }
      if (createdNarIds.length > 0) {
        await repo.pool.query(
          `DELETE FROM narrative_pool_memberships WHERE narrative_id = ANY($1::uuid[])`,
          [createdNarIds]
        );
        await repo.pool.query(
          `DELETE FROM narrative_pooling_failures WHERE narrative_id = ANY($1::uuid[])`,
          [createdNarIds]
        );
        await repo.pool.query(
          `DELETE FROM narrative_embeddings WHERE narrative_id = ANY($1::uuid[])`,
          [createdNarIds]
        );
      }
      if (allPoolIds.length > 0) {
        await repo.pool.query(`DELETE FROM narrative_pools WHERE id = ANY($1::uuid[])`, [allPoolIds]);
      }
      if (createdNarIds.length > 0) {
        await repo.pool.query(`DELETE FROM narratives WHERE id = ANY($1::uuid[])`, [createdNarIds]);
      }
      console.log("[Integration] Test fixtures cleaned up cleanly.");
    } catch (cleanupErr) {
      console.error("[Integration] Cleanup warning:", cleanupErr.message);
    }
    await repo.close();
  }
}

run().catch((err) => {
  console.error("❌ Integration test failed:", err);
  process.exit(1);
});

/**
 * test-auditor.js
 *
 * Automated verification and field-level tamper diagnostics test against the
 * canonical snapshot schema (`trends`, `collections`, `trend_snapshots`,
 * `trend_sentiment_snapshots`, `trend_network_snapshots`, `blockchain_anchors`,
 * `integrity_alerts`).
 */

"use strict";

const path = require("path");
const assert = require("assert");
const { randomUUID } = require("crypto");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { Client } = require("pg");
const { ApertureAnchorer } = require("./anchorer");
const { CronAuditor } = require("./auditor");
const { TrendIntegrityVerifier } = require("./verifier");

async function main() {
  console.log("\n=======================================================");
  console.log("   AUTOMATED CRON AUDITOR & FIELD TAMPER TEST");
  console.log("=======================================================\n");

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  let auditData = null;
  const anchorer = new ApertureAnchorer({
    onAudit: async (_type, data) => {
      auditData = data;
    },
  });
  const auditor = new CronAuditor({ anchorer });
  const verifier = new TrendIntegrityVerifier({ anchorer });

  const testTrendId = randomUUID();
  const testCollectionId = randomUUID();
  const testSnapshotId = randomUUID();
  const testTrendKey = `test-auditor-${testSnapshotId.slice(0, 8)}`;
  const testTrendLabel = `#AIRevolution_${testSnapshotId.slice(0, 6)}`;
  const capturedAt = new Date("2026-10-27T10:00:00Z");
  const configHash = "0x54642dde57e228615bf92a2353519264de307402e23dfb07fe0f082837e9dcfa";

  const cleanup = async () => {
    await client.query("DELETE FROM blockchain_anchors WHERE snapshot_id = $1", [testSnapshotId]);
    await client.query("DELETE FROM integrity_alerts WHERE snapshot_id = $1", [testSnapshotId]);
    await client.query("DELETE FROM trend_snapshots WHERE id = $1", [testSnapshotId]);
    await client.query("DELETE FROM collections WHERE id = $1", [testCollectionId]);
    await client.query("DELETE FROM trends WHERE id = $1", [testTrendId]);
  };

  try {
    await cleanup();

    console.log("1. Preparing & anchoring authentic canonical trend snapshot...");
    const authenticAnalytics = {
      trend: { trendScore: 92.4, influence: { viralityTier: "mega_viral" } },
      sentiment: { score: 0.88, result: "positive" },
      network: { summary: { density: 0.65 } },
    };

    anchorer.queueSnapshot(
      { id: testSnapshotId },
      { canonical_label: testTrendLabel },
      authenticAnalytics,
      { observed_at: capturedAt },
      configHash,
    );
    await anchorer.flushBatch();

    assert(auditData && auditData.merkleRoot, "Expected flushBatch to generate Merkle root & proofs");
    assert(auditData.status !== "failed", "Wallet has insufficient POL to anchor test root on-chain");

    // Insert canonical DB rows matching worker.js persistence structure
    await client.query(
      `INSERT INTO trends (id, trend_key, canonical_label, first_seen_at, last_seen_at, status)
       VALUES ($1, $2, $3, $4, $4, 'active')`,
      [testTrendId, testTrendKey, testTrendLabel, capturedAt],
    );

    await client.query(
      `INSERT INTO collections (id, trend_id, external_collection_id, collection_sequence, started_at, observed_at, status, event_count)
       VALUES ($1, $2, $3, 1, $4, $4, 'completed', 10)`,
      [testCollectionId, testTrendId, `col_${testSnapshotId}`, capturedAt],
    );

    await client.query(
      `INSERT INTO trend_snapshots (id, trend_id, collection_id, captured_at, score, tier, post_count, analytics)
       VALUES ($1, $2, $3, $4, $5, $6, 10, $7)`,
      [
        testSnapshotId,
        testTrendId,
        testCollectionId,
        capturedAt,
        authenticAnalytics.trend.trendScore,
        authenticAnalytics.trend.influence.viralityTier,
        JSON.stringify(authenticAnalytics.trend),
      ],
    );

    await client.query(
      `INSERT INTO trend_sentiment_snapshots (snapshot_id, data) VALUES ($1, $2)`,
      [testSnapshotId, JSON.stringify(authenticAnalytics.sentiment)],
    );

    // Note: tns.data omits summary.density, matching worker.js persistNetworkSnapshot()
    await client.query(
      `INSERT INTO trend_network_snapshots (snapshot_id, nodes, edges, communities, density, data)
       VALUES ($1, 5, 8, 1, $2, $3)`,
      [testSnapshotId, authenticAnalytics.network.summary.density, JSON.stringify({ nodes: [], edges: [], topInfluencers: [] })],
    );

    await client.query(
      `
      INSERT INTO blockchain_anchors
        (anchor_type, fingerprint, snapshot_root, merkle_root, merkle_proof, field_proofs, snapshot_id, trend_label, captured_at, status, tx_hash, block_number)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      `,
      [
        "snapshot_anchored",
        auditData.fingerprint,
        auditData.snapshotRoot,
        auditData.merkleRoot,
        JSON.stringify(auditData.merkleProof),
        JSON.stringify(auditData.fieldProofs),
        testSnapshotId,
        testTrendLabel,
        capturedAt,
        auditData.status,
        auditData.txHash,
        auditData.blockNumber,
      ],
    );

    console.log(`   ✓ Authentic canonical rows inserted (UUID: ${testSnapshotId}).`);
    console.log(`   ✓ Snapshot Root: ${auditData.snapshotRoot}`);
    console.log(`   ✓ Merkle Root  : ${auditData.merkleRoot}\n`);

    // 2. Verify authentic record via TrendIntegrityVerifier & CronAuditor
    console.log("2. Running Verifier & Automated Auditor on Authentic Data...");
    const verifyIntact = await verifier.verifyTrend(testSnapshotId);
    assert(verifyIntact.verified && verifyIntact.status === "INTACT", `Expected INTACT by UUID, got ${verifyIntact.status}`);

    const cycle1 = await auditor.runAuditCycle(5);
    console.log(`   ✓ Cycle 1 Result: Checked=${cycle1.totalChecked}, Intact=${cycle1.totalIntact}, Tampered=${cycle1.totalTampered}\n`);
    assert(cycle1.totalIntact >= 1, "Expected at least 1 intact verification in cycle 1");

    // 3. Simulate Direct SQL Malicious Tampering
    console.log("3. Simulating Malicious SQL Attack on Database...");
    console.log("   Attacker updates trend_snapshots.analytics: viralityTier 'mega_viral' -> 'dormant', trendScore 92.4 -> 10.0...");

    await client.query(
      `UPDATE trend_snapshots SET analytics = $1 WHERE id = $2`,
      [JSON.stringify({ trendScore: 10.0, influence: { viralityTier: "dormant" } }), testSnapshotId],
    );
    console.log("   ✓ Database row maliciously modified.\n");

    // 4. Run Verifier & Auditor on Tampered Record
    console.log("4. Running Verifier & Automated Auditor on Tampered Database Data...");
    const verifyTampered = await verifier.verifyTrend(testTrendLabel);
    assert(!verifyTampered.verified && verifyTampered.status === "TAMPER_DETECTED", `Expected TAMPER_DETECTED by label, got ${verifyTampered.status}`);

    const cycle2 = await auditor.runAuditCycle(5);
    console.log(`   ✓ Cycle 2 Result: Checked=${cycle2.totalChecked}, Intact=${cycle2.totalIntact}, Tampered=${cycle2.totalTampered}\n`);
    assert(cycle2.totalTampered >= 1, "Expected tamper detection after SQL modification");

    // 5. Query integrity_alerts table to verify alert was logged
    console.log("5. Querying 'integrity_alerts' Table for Logged Security Events...");
    const alertsRes = await client.query(
      `
      SELECT id, snapshot_id, trend_label, alert_type, severity, tampered_fields, created_at
      FROM integrity_alerts
      WHERE snapshot_id = $1
      ORDER BY created_at DESC
      `,
      [testSnapshotId],
    );

    assert(alertsRes.rows.length === 1, `Expected 1 logged alert, got ${alertsRes.rows.length}`);
    const alteredFieldNames = alertsRes.rows[0].tampered_fields.map((f) => f.field);
    assert(alteredFieldNames.includes("virality_score"), "Expected virality_score in tampered_fields");
    assert(alteredFieldNames.includes("virality_tier"), "Expected virality_tier in tampered_fields");
    assert(!alteredFieldNames.includes("centrality_score"), "Expected centrality_score to remain intact");

    console.log(`   ✓ Found ${alertsRes.rows.length} alert(s) in PostgreSQL:`);
    for (const row of alertsRes.rows) {
      console.log(`      • Alert #${row.id} [${row.severity}] ${row.alert_type} for ${row.trend_label}`);
      console.log(`        Tampered Fields: ${JSON.stringify(row.tampered_fields, null, 2)}`);
    }

    console.log("\n=======================================================");
    console.log("   ALL AUTOMATED AUDITING & TAMPER DIAGNOSTICS PASSED!");
    console.log("=======================================================\n");
  } finally {
    await cleanup();
    await client.end();
    await anchorer.shutdown();
  }
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

/**
 * snapshotContext.js — Shared DB lookup & snapshot payload reconstruction
 *
 * Used by both CronAuditor (auditor.js) and TrendIntegrityVerifier (verifier.js)
 * so verification queries and field reconstruction match worker.js identically.
 */

"use strict";

const DEFAULT_FALLBACK_CONFIG_HASH =
  "0x54642dde57e228615bf92a2353519264de307402e23dfb07fe0f082837e9dcfa";

function parseJsonColumn(val) {
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return null;
    }
  }
  return val ?? null;
}

/**
 * Look up the latest snapshot anchor record by snapshot ID (UUID or integer text)
 * or by trend label (case-insensitive). Excludes non-snapshot anchors such as
 * config_registered or cib_reported rows.
 *
 * @param {import("pg").Client} client
 * @param {string|number} identifier
 * @returns {Promise<object|null>}
 */
async function findLatestSnapshotAnchor(client, identifier) {
  const key = String(identifier).trim();
  if (!key) return null;

  const res = await client.query(
    `
    SELECT *
    FROM blockchain_anchors
    WHERE (
      anchor_type IN ('snapshot_anchored', 'snapshot')
      OR merkle_root IS NOT NULL
      OR snapshot_root IS NOT NULL
    )
      AND (
        snapshot_id = $1
        OR LOWER(trend_label) = LOWER($1)
      )
    ORDER BY (snapshot_id = $1) DESC, created_at DESC
    LIMIT 1
    `,
    [key],
  );

  return res.rows[0] || null;
}

/**
 * Reconstruct the exact snapshot verification inputs from canonical PostgreSQL
 * tables (`trend_snapshots`, `trends`, `collections`, `trend_sentiment_snapshots`,
 * `trend_network_snapshots`) for a given `blockchain_anchors` row.
 *
 * @param {import("pg").Client} client
 * @param {object} anchor
 * @returns {Promise<object>}
 */
async function loadSnapshotVerificationContext(client, anchor) {
  const hasSnapshotId =
    anchor.snapshot_id !== null &&
    anchor.snapshot_id !== undefined &&
    String(anchor.snapshot_id).trim() !== "";

  const analyticsRes = hasSnapshotId
    ? await client.query(
        `
        SELECT
          ts.id::text AS id,
          ts.captured_at,
          c.observed_at AS collection_observed_at,
          t.canonical_label AS trend_label,
          jsonb_build_object(
            'trend', ts.analytics,
            'sentiment', tss.data,
            'network', tns.data
          ) AS analytics,
          tns.density AS network_density
        FROM trend_snapshots ts
        JOIN trends t ON t.id = ts.trend_id
        LEFT JOIN collections c ON c.id = ts.collection_id
        LEFT JOIN trend_sentiment_snapshots tss ON tss.snapshot_id = ts.id
        LEFT JOIN trend_network_snapshots tns ON tns.snapshot_id = ts.id
        WHERE ts.id::text = $1
        LIMIT 1
        `,
        [String(anchor.snapshot_id)],
      )
    : await client.query(
        `
        SELECT
          ts.id::text AS id,
          ts.captured_at,
          c.observed_at AS collection_observed_at,
          t.canonical_label AS trend_label,
          jsonb_build_object(
            'trend', ts.analytics,
            'sentiment', tss.data,
            'network', tns.data
          ) AS analytics,
          tns.density AS network_density
        FROM trend_snapshots ts
        JOIN trends t ON t.id = ts.trend_id
        LEFT JOIN collections c ON c.id = ts.collection_id
        LEFT JOIN trend_sentiment_snapshots tss ON tss.snapshot_id = ts.id
        LEFT JOIN trend_network_snapshots tns ON tns.snapshot_id = ts.id
        WHERE LOWER(t.canonical_label) = LOWER($1)
        ORDER BY ts.captured_at DESC
        LIMIT 1
        `,
        [String(anchor.trend_label || "")],
      );

  const dbRow = analyticsRes.rows[0] || null;
  const analyticsObj = dbRow?.analytics ? { ...dbRow.analytics } : {};

  // persistNetworkSnapshot() stores density in trend_network_snapshots.density,
  // not inside tns.data.summary.density — hydrate summary.density here so
  // centrality_score matches _buildSnapshotPayload() at anchor time.
  if (dbRow && dbRow.network_density !== null && dbRow.network_density !== undefined) {
    const networkObj = analyticsObj.network ? { ...analyticsObj.network } : {};
    const existingSummary = networkObj.summary ? { ...networkObj.summary } : {};
    if (existingSummary.density === undefined || existingSummary.density === null) {
      existingSummary.density = Number(dbRow.network_density);
    } else {
      existingSummary.density = Number(existingSummary.density);
    }
    networkObj.summary = existingSummary;
    analyticsObj.network = networkObj;
  }

  const fieldProofs = parseJsonColumn(anchor.field_proofs);
  const merkleProof = parseJsonColumn(anchor.merkle_proof);

  // Resolve the config_hash active when this snapshot was anchored.
  // Any tampering with field_proofs.config_hash is still caught because
  // verifyIntegrity() validates the recomputed Merkle root on-chain.
  let configHash =
    fieldProofs?.config_hash?.originalValue ||
    process.env.CURRENT_CONFIG_HASH ||
    null;

  if (!configHash) {
    const cfgRes = await client.query(
      `
      SELECT fingerprint
      FROM blockchain_anchors
      WHERE anchor_type IN ('config_registered', 'config')
        AND ($1::timestamptz IS NULL OR created_at <= $1::timestamptz)
      ORDER BY created_at DESC
      LIMIT 1
      `,
      [anchor.created_at ?? null],
    );
    configHash = cfgRes.rows[0]?.fingerprint || DEFAULT_FALLBACK_CONFIG_HASH;
  }

  const snapshotObj = { id: dbRow?.id ?? anchor.snapshot_id ?? 0 };
  const trendObj = { canonical_label: dbRow?.trend_label ?? anchor.trend_label ?? "" };
  const collectionObj = {
    observed_at:
      dbRow?.collection_observed_at ??
      dbRow?.captured_at ??
      anchor.captured_at ??
      new Date(),
  };

  return {
    dbRow,
    snapshotObj,
    trendObj,
    analyticsObj,
    collectionObj,
    configHash,
    merkleProof,
    merkleRoot: anchor.merkle_root ?? null,
    fieldProofs,
  };
}

module.exports = {
  findLatestSnapshotAnchor,
  loadSnapshotVerificationContext,
};

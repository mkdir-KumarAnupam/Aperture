/**
 * verifier.js — On-Chain Verification Service
 *
 * Core verification logic used by the Auditor, API endpoints, and Dashboard.
 *
 * Security Model:
 *   - NEVER trusts local database state alone.
 *   - Recomputes field-level leaves from active PostgreSQL data.
 *   - Fetches Merkle proof and queries Polygon smart contract on-chain.
 *   - If any data is modified, accurately pinpoints the altered fields.
 */

"use strict";

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { Client } = require("pg");
const { getAnchorer } = require("./anchorer");
const {
  findLatestSnapshotAnchor,
  loadSnapshotVerificationContext,
} = require("./snapshotContext");

class TrendIntegrityVerifier {
  constructor(opts = {}) {
    this._connectionString =
      opts.databaseUrl || process.env.DATABASE_URL;
    this._anchorer = opts.anchorer || getAnchorer();
    this._explorerBase =
      opts.explorerBase || "https://amoy.polygonscan.com/tx";
  }

  async _getDbClient() {
    const client = new Client({
      connectionString: this._connectionString,
    });
    await client.connect();
    return client;
  }

  /**
   * Verify integrity of a trend snapshot by its trend label or ID.
   *
   * @param {string|number} identifier — Trend label (e.g. "#AIRevolution") or snapshot ID
   * @returns {Promise<object>} Verification report for frontend
   */
  async verifyTrend(identifier) {
    if (!identifier) {
      throw new Error("Missing trend identifier");
    }

    const client = await this._getDbClient();
    try {
      // 1. Fetch blockchain anchor record (supports UUID snapshot_id, numeric snapshot_id, or trend label)
      const anchor = await findLatestSnapshotAnchor(client, identifier);

      if (!anchor) {
        return {
          verified: false,
          status: "NOT_ANCHORED",
          message: `No blockchain anchor record found for '${identifier}'. This trend may still be pending batching.`,
          identifier,
        };
      }

      // 2. Ensure anchorer instance is available
      if (!this._anchorer) {
        this._anchorer = getAnchorer();
      }
      if (!this._anchorer) {
        throw new Error(
          "Blockchain verification is disabled (set BLOCKCHAIN_ENABLED=true and RPC/contract env vars in dataIngestion/.env).",
        );
      }

      // 3. Reconstruct snapshot payload from canonical snapshot tables
      const ctx = await loadSnapshotVerificationContext(client, anchor);

      // 4. Run cryptographic verification
      const result = await this._anchorer.verifyIntegrity(
        ctx.snapshotObj,
        ctx.trendObj,
        ctx.analyticsObj,
        ctx.collectionObj,
        ctx.configHash,
        {
          merkleProof: ctx.merkleProof,
          merkleRoot:  ctx.merkleRoot,
          fieldProofs: ctx.fieldProofs,
        },
      );

      // 5. Format comprehensive report for frontend / dashboard
      const txHash = anchor.tx_hash;
      const polygonScanUrl = txHash ? `${this._explorerBase}/${txHash}` : null;

      return {
        verified:       result.valid,
        status:         result.status,
        trendLabel:     anchor.trend_label,
        snapshotId:     anchor.snapshot_id,
        method:         result.method,
        badge: {
          label:          result.valid ? "Verified on Polygon" : "Tamper Detected",
          variant:        result.valid ? "success" : "danger",
          polygonScanUrl,
          txHash,
          blockNumber:    anchor.block_number ? Number(anchor.block_number) : null,
          anchoredAt:     anchor.captured_at,
          merkleRoot:     anchor.merkle_root,
        },
        tamperedFields: result.tamperedFields || [],
        intactFields:   result.intactFields || [],
        onChain:        result.onChain,
        checkedAt:      new Date().toISOString(),
      };
    } finally {
      await client.end();
    }
  }

  /**
   * Get active tampering alerts from the database.
   */
  async getAlerts(limit = 20) {
    const client = await this._getDbClient();
    try {
      const res = await client.query(
        `SELECT * FROM integrity_alerts ORDER BY created_at DESC LIMIT $1`,
        [limit],
      );
      return res.rows;
    } finally {
      await client.end();
    }
  }

  /**
   * Get overall blockchain integrity statistics for dashboard.
   */
  async getStats() {
    const client = await this._getDbClient();
    try {
      const totalAnchorsRes = await client.query(
        `SELECT COUNT(*) as count FROM blockchain_anchors`,
      );
      const alertsRes = await client.query(
        `SELECT COUNT(*) as count FROM integrity_alerts WHERE resolved = false`,
      );
      const latestAnchorRes = await client.query(
        `SELECT * FROM blockchain_anchors ORDER BY created_at DESC LIMIT 1`,
      );

      return {
        totalAnchors:   parseInt(totalAnchorsRes.rows[0]?.count || "0", 10),
        activeAlerts:   parseInt(alertsRes.rows[0]?.count || "0", 10),
        latestAnchor:   latestAnchorRes.rows[0] || null,
        network:        "Polygon Amoy Testnet (Chain ID 80002)",
        contract:       process.env.CONTRACT_ADDRESS,
      };
    } finally {
      await client.end();
    }
  }
}

module.exports = { TrendIntegrityVerifier };

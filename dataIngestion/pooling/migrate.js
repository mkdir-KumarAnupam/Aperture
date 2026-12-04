"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pool } = require("../db/client");

const MIGRATION_FILE = path.resolve(
  __dirname,
  "../db/migrations/007_narrative_pooling.sql"
);
const MIGRATION_VERSION = "007_narrative_pooling";

/**
 * Applies only the additive narrative pooling migration (`007_narrative_pooling.sql`)
 * inside a single transaction and records it in `schema_migrations`.
 */
async function applyPoolingMigration(dbPool = pool) {
  const client = await dbPool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existing = await client.query(
      "SELECT 1 FROM schema_migrations WHERE version = $1",
      [MIGRATION_VERSION]
    );
    if (existing.rowCount > 0) {
      console.log(`[PoolingMigration] Already applied: ${MIGRATION_VERSION}`);
      return { applied: false, version: MIGRATION_VERSION };
    }

    const sql = await fs.promises.readFile(MIGRATION_FILE, "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        `
          INSERT INTO schema_migrations (version)
          VALUES ($1)
          ON CONFLICT (version) DO NOTHING
        `,
        [MIGRATION_VERSION]
      );
      await client.query("COMMIT");
      console.log(`[PoolingMigration] Applied successfully: ${MIGRATION_VERSION}`);
      return { applied: true, version: MIGRATION_VERSION };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  } finally {
    client.release();
  }
}

if (require.main === module) {
  applyPoolingMigration()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[PoolingMigration] Failed:", err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}

module.exports = {
  MIGRATION_VERSION,
  applyPoolingMigration,
};

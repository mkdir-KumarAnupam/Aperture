/**
 * Backfill deterministic Bot & Coordinated Campaign Detection across all trends
 * and active narrative clusters.
 *
 * Usage:
 *   node dataIngestion/scripts/backfillCoordination.mjs [--limit=N] [--inspect-only]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { pool } = require('../db/client.js');
const {
  analyzeAndStoreTrendCoordination,
  refreshNarrativePoolCoordination,
} = require('../coordination/coordinationDetector.js');

function parseArgs(argv) {
  const opts = { limit: null, inspectOnly: false };
  for (const arg of argv) {
    if (arg.startsWith('--limit=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n > 0) opts.limit = n;
    } else if (arg === '--inspect-only') {
      opts.inspectOnly = true;
    }
  }
  return opts;
}

async function printReport() {
  const { rows: summary } = await pool.query(`
    SELECT
      authenticity_label,
      COUNT(*)::int AS trends,
      ROUND(AVG(coordination_score), 1) AS avg_score,
      MAX(coordination_score) AS max_score
    FROM trend_coordination_snapshots
    GROUP BY authenticity_label
    ORDER BY avg_score DESC
  `);

  const { rows: topTrends } = await pool.query(`
    SELECT
      t.canonical_label,
      tcs.coordination_score,
      tcs.authenticity_label,
      tcs.campaign_type,
      tcs.analyzed_event_count,
      tcs.analyzed_author_count,
      (tcs.signals->>'scriptSharePct') AS script_share_pct,
      (tcs.signals->>'maxClusterAuthors') AS max_cluster_authors,
      (tcs.signals->>'ringCount') AS ring_count,
      (tcs.signals->>'peakBurstSharePct') AS peak_burst_pct
    FROM trend_coordination_snapshots tcs
    JOIN trends t ON t.id = tcs.trend_id
    ORDER BY tcs.coordination_score DESC, tcs.analyzed_event_count DESC
    LIMIT 20
  `);

  const { rows: poolSummary } = await pool.query(`
    SELECT
      authenticity_label,
      COUNT(*)::int AS pools,
      ROUND(AVG(coordination_score), 1) AS avg_score
    FROM narrative_pool_coordination
    GROUP BY authenticity_label
    ORDER BY avg_score DESC
  `);

  console.log('\n=== Trend Coordination Distribution ===');
  console.table(summary);
  console.log('\n=== Top 20 Coordinated Trends ===');
  console.table(topTrends);
  console.log('\n=== Narrative Pool Coordination Distribution ===');
  console.table(poolSummary);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.inspectOnly) {
    await printReport();
    await pool.end();
    return;
  }

  const limitClause = opts.limit ? `LIMIT ${Number(opts.limit)}` : '';
  const { rows: trends } = await pool.query(`
    SELECT t.id, t.canonical_label
    FROM trends t
    WHERE EXISTS (SELECT 1 FROM trend_events te WHERE te.trend_id = t.id)
    ORDER BY t.last_seen_at DESC NULLS LAST
    ${limitClause}
  `);

  console.log(`[Coordination Backfill] Processing ${trends.length} trend(s)...`);
  let done = 0;
  let flagged = 0;

  async function runWithConcurrency(items, concurrency, workerFn) {
    let idx = 0;
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (idx < items.length) {
        const current = items[idx++];
        await workerFn(current);
      }
    });
    await Promise.all(runners);
  }

  await runWithConcurrency(trends, 8, async (t) => {
    try {
      const res = await analyzeAndStoreTrendCoordination(pool, t.id);
      if (res && res.coordinationScore >= 28) flagged += 1;
    } catch (err) {
      console.error(`[Coordination Backfill] Failed trend=${t.canonical_label}: ${err.message}`);
    }
    done += 1;
    if (done % 50 === 0 || done === trends.length) {
      console.log(`[Coordination Backfill] Trends progress: ${done}/${trends.length} (flagged=${flagged})`);
    }
  });

  const { rows: pools } = await pool.query(`
    SELECT id
    FROM narrative_pools
    WHERE status IN ('provisional', 'established')
    ORDER BY updated_at DESC
  `);

  console.log(`[Coordination Backfill] Rolling up ${pools.length} active narrative pool(s)...`);
  let poolDone = 0;
  await runWithConcurrency(pools, 10, async (p) => {
    try {
      await refreshNarrativePoolCoordination(pool, p.id);
    } catch (err) {
      console.error(`[Coordination Backfill] Failed pool=${p.id}: ${err.message}`);
    }
    poolDone += 1;
    if (poolDone % 100 === 0 || poolDone === pools.length) {
      console.log(`[Coordination Backfill] Pools progress: ${poolDone}/${pools.length}`);
    }
  });

  await printReport();
  await pool.end();
}

main().catch(async (err) => {
  console.error('[Coordination Backfill] Fatal:', err);
  await pool.end().catch(() => {});
  process.exit(1);
});

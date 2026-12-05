/**
 * Offline & incremental backfill script for cross-trend Narrative Clustering (Phase 1).
 *
 * Usage:
 *   node dataIngestion/scripts/backfillNarrativeClusters.js [options]
 *
 * Options:
 *   --batch-size=25        Narratives embedded per Gemini call (default 25)
 *   --limit=N              Max narratives to process
 *   --high-threshold=0.80  Direct DP-Means cosine match threshold
 *   --low-threshold=0.69   Lower bound triggering selective JEV/Decision tie-breaker
 *   --merge-threshold=0.85 Centroid similarity threshold for pool consolidation
 *   --skip-tiebreak        Skip Decision/JEV tie-breaker calls (embedding-only DP-Means)
 *   --skip-consolidate     Skip near-duplicate pool merge pass
 *   --skip-relabel         Skip LLM label synthesis for multi-member clusters
 *   --reset                Clear pools/memberships/merges before clustering (keeps embeddings!)
 *   --inspect-only         Print current pool & cluster quality report without writes
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  DEFAULT_HIGH_THRESHOLD,
  DEFAULT_LOW_THRESHOLD,
  DEFAULT_MERGE_THRESHOLD,
  ensureNarrativeEmbeddingsBatch,
  assignNarrativeToCluster,
  consolidateSimilarPools,
  relabelPendingPools,
} from '../sentiment/src/narrativeClusterer.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('dotenv').config({ path: path.resolve(__dirname, '../sentiment/.env') });

const { pool } = require('../db/client.js');
const { localSharedRedis } = require('../config.js');

function parseArgs(argv) {
  const opts = {
    batchSize: 25,
    limit: null,
    highThreshold: DEFAULT_HIGH_THRESHOLD,
    lowThreshold: DEFAULT_LOW_THRESHOLD,
    mergeThreshold: DEFAULT_MERGE_THRESHOLD,
    skipTiebreak: false,
    skipConsolidate: false,
    skipRelabel: false,
    reset: false,
    inspectOnly: false,
  };
  for (const arg of argv.slice(2)) {
    if (arg === '--skip-tiebreak') opts.skipTiebreak = true;
    else if (arg === '--skip-consolidate') opts.skipConsolidate = true;
    else if (arg === '--skip-relabel') opts.skipRelabel = true;
    else if (arg === '--reset') opts.reset = true;
    else if (arg === '--inspect-only') opts.inspectOnly = true;
    else if (arg.startsWith('--batch-size=')) opts.batchSize = Math.max(1, parseInt(arg.split('=')[1], 10) || 25);
    else if (arg.startsWith('--limit=')) opts.limit = Math.max(1, parseInt(arg.split('=')[1], 10) || 0) || null;
    else if (arg.startsWith('--high-threshold=')) opts.highThreshold = parseFloat(arg.split('=')[1]) || opts.highThreshold;
    else if (arg.startsWith('--low-threshold=')) opts.lowThreshold = parseFloat(arg.split('=')[1]) || opts.lowThreshold;
    else if (arg.startsWith('--merge-threshold=')) opts.mergeThreshold = parseFloat(arg.split('=')[1]) || opts.mergeThreshold;
  }
  return opts;
}

async function printClusterReport() {
  const summaryRes = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM narratives) AS total_narratives,
      (SELECT COUNT(*)::int FROM narrative_embeddings) AS total_embeddings,
      (SELECT COUNT(*)::int FROM narrative_pool_memberships WHERE is_active = TRUE) AS assigned_narratives,
      (SELECT COUNT(*)::int FROM narrative_pools WHERE status = 'established') AS established_pools,
      (SELECT COUNT(*)::int FROM narrative_pools WHERE status = 'provisional') AS provisional_pools,
      (SELECT COUNT(*)::int FROM narrative_pools WHERE status = 'merged') AS merged_pools,
      (SELECT COALESCE(MAX(narrative_count), 0)::int FROM narrative_pools WHERE status IN ('provisional','established')) AS max_cluster_size,
      (SELECT COUNT(*)::int FROM narrative_pooling_failures WHERE dead_lettered = FALSE) AS pending_failures
  `);
  console.log('\n=== Narrative Clustering Status ===');
  console.table(summaryRes.rows);

  const topRes = await pool.query(`
    SELECT
      p.id,
      p.status,
      p.label,
      p.narrative_count,
      p.mean_cohesion,
      COUNT(DISTINCT ntl.trend_id)::int AS trend_count,
      COALESCE(SUM(ntl.relevant_event_count), 0)::int AS total_events
    FROM narrative_pools p
    JOIN narrative_pool_memberships m ON m.pool_id = p.id AND m.is_active = TRUE
    LEFT JOIN narrative_trend_links ntl ON ntl.narrative_id = m.narrative_id
    WHERE p.status IN ('established', 'provisional')
    GROUP BY p.id, p.status, p.label, p.narrative_count, p.mean_cohesion
    HAVING p.narrative_count >= 2
    ORDER BY trend_count DESC, p.narrative_count DESC, total_events DESC
    LIMIT 18
  `);
  console.log('\n=== Top Multi-Trend / Multi-Narrative Clusters ===');
  for (const row of topRes.rows) {
    console.log(
      `[${row.status.toUpperCase()}] (${row.narrative_count} narratives | ${row.trend_count} trends | ${row.total_events} events | cohesion=${row.mean_cohesion}) ${row.label}`
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  console.log('[Backfill] Options:', opts);

  if (opts.inspectOnly) {
    await printClusterReport();
    return;
  }

  if (opts.reset) {
    console.log('[Backfill] Resetting narrative_pools & memberships (keeping narrative_embeddings)...');
    await pool.query(`
      TRUNCATE TABLE
        narrative_pool_merge_history,
        narrative_pool_memberships,
        narrative_pools,
        narrative_pooling_failures
      RESTART IDENTITY CASCADE
    `);
    const keys = await localSharedRedis.keys('aperture:nar_cluster:*');
    if (keys.length > 0) await localSharedRedis.del(...keys);
  }

  // Fetch unassigned narratives (or all if --reset cleared them), enriched with primary trend label
  const limitClause = opts.limit ? `LIMIT ${opts.limit}` : '';
  const narRes = await pool.query(`
    SELECT
      n.id,
      n.title,
      n.description,
      n.keywords,
      n.created_at,
      (
        SELECT t.canonical_label
        FROM narrative_trend_links ntl
        JOIN trends t ON t.id = ntl.trend_id
        WHERE ntl.narrative_id = n.id
        ORDER BY ntl.relevant_event_count DESC, ntl.last_seen_at DESC
        LIMIT 1
      ) AS trend_label
    FROM narratives n
    LEFT JOIN narrative_pool_memberships m
      ON m.narrative_id = n.id AND m.is_active = TRUE
    WHERE m.id IS NULL
    ORDER BY n.created_at ASC
    ${limitClause}
  `);

  const targets = narRes.rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    keywords: Array.isArray(r.keywords) ? r.keywords : [],
    trendLabel: r.trend_label || undefined,
  }));

  console.log(`[Backfill] Unassigned narratives to process: ${targets.length}`);

  const stats = {
    embeddedGenerated: 0,
    embeddedCached: 0,
    embedFailed: 0,
    assignedDirectOrExisting: 0,
    assignedTiebreak: 0,
    createdProvisional: 0,
    promoted: 0,
    assignFailed: 0,
  };

  for (let i = 0; i < targets.length; i += opts.batchSize) {
    const slice = targets.slice(i, i + opts.batchSize);
    const embRes = await ensureNarrativeEmbeddingsBatch({ narratives: slice, pool });
    stats.embeddedGenerated += embRes.generated;
    stats.embeddedCached += embRes.skipped;
    stats.embedFailed += embRes.failed;

    for (const nar of slice) {
      const embEntry = embRes.embeddedMap.get(nar.id);
      if (!embEntry?.embedding) {
        stats.assignFailed++;
        continue;
      }

      const res = await assignNarrativeToCluster({
        narrative: nar,
        embedding: embEntry.embedding,
        pool,
        cacheRedis: localSharedRedis,
        highThreshold: opts.highThreshold,
        lowThreshold: opts.lowThreshold,
        skipTiebreaker: opts.skipTiebreak,
      });

      if (!res.ok) {
        stats.assignFailed++;
      } else if (res.action === 'created_provisional') {
        stats.createdProvisional++;
      } else {
        if (res.tiebreakMeta?.mode === 'tiebreaker') stats.assignedTiebreak++;
        else stats.assignedDirectOrExisting++;
        if (res.action === 'assigned_and_promoted') stats.promoted++;
      }
    }

    const done = Math.min(targets.length, i + slice.length);
    console.log(
      `[Backfill] Progress ${done}/${targets.length} | emb(new=${stats.embeddedGenerated},cached=${stats.embeddedCached}) | clusters(new=${stats.createdProvisional},matched=${stats.assignedDirectOrExisting},tiebreak=${stats.assignedTiebreak},promoted=${stats.promoted})`
    );
  }

  if (!opts.skipConsolidate) {
    console.log(`[Backfill] Running pool consolidation pass (mergeThreshold=${opts.mergeThreshold})...`);
    const consRes = await consolidateSimilarPools({
      pool,
      mergeThreshold: opts.mergeThreshold,
      cacheRedis: localSharedRedis,
      verifyWithTiebreaker: !opts.skipTiebreak,
    });
    console.log(`[Backfill] Consolidation complete:`, {
      candidatesScanned: consRes.candidatesScanned,
      mergedCount: consRes.mergedCount,
    });
  }

  if (!opts.skipRelabel) {
    console.log('[Backfill] Synthesizing cluster titles/descriptions for multi-member pools...');
    const relRes = await relabelPendingPools({ pool, limit: 80 });
    console.log('[Backfill] Relabeling complete:', relRes);
  }

  console.log('\n=== Backfill Run Summary ===');
  console.log(stats);
  await printClusterReport();
}

main()
  .catch((err) => {
    console.error('[Backfill] Fatal error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
    await localSharedRedis.quit().catch(() => {});
    process.exit(process.exitCode || 0);
  });

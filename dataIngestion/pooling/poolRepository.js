"use strict";

const path = require("node:path");
const { Pool } = require("pg");
const dotenv = require("dotenv");
const { POOLING_CONFIG } = require("./config");
const {
  addVectors,
  cosineSimilarity,
  l2Normalize,
  parsePgVector,
  sumVectors,
  toPgVector,
} = require("./vectorMath");

dotenv.config({ path: path.resolve(__dirname, "../.env") });

function createPoolingPgPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error("[PoolingRepo] DATABASE_URL is not configured.");
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: POOLING_CONFIG.dbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 25_000,
    query_timeout: 30_000,
    statement_timeout: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  pool.on("error", (err) => {
    console.error("[PoolingRepo] Unexpected idle PostgreSQL client error:", err.message);
  });
  return pool;
}

/**
 * Selects up to `maxReps` diverse representative narrative IDs near the pool centroid
 * using Maximal Marginal Relevance (MMR).
 */
function selectRepresentativeIds(memberRows, centroid, maxReps = POOLING_CONFIG.maxRepresentatives) {
  if (!Array.isArray(memberRows) || memberRows.length === 0) return [];
  const scored = memberRows
    .map((m) => ({
      narrativeId: m.narrativeId,
      embedding: m.embedding,
      simToCentroid: cosineSimilarity(m.embedding, centroid, true),
    }))
    .sort((a, b) => b.simToCentroid - a.simToCentroid);

  const selected = [];
  const remaining = [...scored];
  while (selected.length < maxReps && remaining.length > 0) {
    if (selected.length === 0) {
      selected.push(remaining.shift());
      continue;
    }
    let bestIdx = 0;
    let bestMmr = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let maxSimToSelected = -1;
      for (const s of selected) {
        const sim = cosineSimilarity(cand.embedding, s.embedding, true);
        if (sim > maxSimToSelected) maxSimToSelected = sim;
      }
      const mmr = 0.72 * cand.simToCentroid - 0.28 * maxSimToSelected;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }
    selected.push(remaining.splice(bestIdx, 1)[0]);
  }
  return selected.map((s) => s.narrativeId);
}

class PoolRepository {
  /**
   * @param {object} [opts]
   * @param {import("pg").Pool} [opts.pool]
   */
  constructor(opts = {}) {
    this.pool = opts.pool || createPoolingPgPool();
    this._ownsPool = !opts.pool;
  }

  async close() {
    if (this._ownsPool && this.pool) {
      await this.pool.end();
    }
  }

  async withTransaction(fn) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        const retryable = err?.code === "40P01" || err?.code === "40001";
        if (retryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 60 * attempt + Math.floor(Math.random() * 80)));
          continue;
        }
        throw err;
      } finally {
        client.release();
      }
    }
  }

  /**
   * Fetches narratives that do not yet have an active pool membership and are
   * eligible for processing (not permanently dead-lettered and past retry window).
   */
  async fetchUnpooledNarratives(limit = POOLING_CONFIG.syncBatchLimit) {
    const { rows } = await this.pool.query(
      `
      SELECT
        n.id,
        n.title,
        n.description,
        n.keywords,
        n.created_at,
        n.updated_at
      FROM narratives n
      LEFT JOIN narrative_pool_memberships npm
        ON npm.narrative_id = n.id AND npm.is_active = TRUE
      LEFT JOIN narrative_pooling_failures npf
        ON npf.narrative_id = n.id
      WHERE npm.id IS NULL
        AND (
          npf.narrative_id IS NULL
          OR (npf.dead_lettered = FALSE AND npf.next_retry_at <= NOW())
        )
      ORDER BY n.created_at ASC, n.id ASC
      LIMIT $1
      `,
      [limit]
    );
    return rows;
  }

  async fetchNarrativesByIds(narrativeIds) {
    if (!Array.isArray(narrativeIds) || narrativeIds.length === 0) return [];
    const { rows } = await this.pool.query(
      `
      SELECT id, title, description, keywords, created_at, updated_at
      FROM narratives
      WHERE id = ANY($1::uuid[])
      `,
      [narrativeIds]
    );
    return rows;
  }

  async getActiveMembership(narrativeId, client = this.pool) {
    const { rows } = await client.query(
      `
      SELECT id, narrative_id, pool_id, assigned_similarity, assignment_method, embedding_model, embedding_version
      FROM narrative_pool_memberships
      WHERE narrative_id = $1 AND is_active = TRUE
      LIMIT 1
      `,
      [narrativeId]
    );
    return rows[0] || null;
  }

  async getExistingEmbeddings(narrativeIds, model, version, client = this.pool) {
    if (!Array.isArray(narrativeIds) || narrativeIds.length === 0) return new Map();
    const { rows } = await client.query(
      `
      SELECT narrative_id, embedding::text AS embedding_text, embedding_model, embedding_version, dimensions, is_normalized, content_hash
      FROM narrative_embeddings
      WHERE narrative_id = ANY($1::uuid[])
        AND embedding_model = $2
        AND embedding_version = $3
      `,
      [narrativeIds, model, version]
    );
    const map = new Map();
    for (const r of rows) {
      const vec = parsePgVector(r.embedding_text);
      if (vec && vec.length === r.dimensions) {
        map.set(String(r.narrative_id), {
          narrativeId: r.narrative_id,
          embedding: r.is_normalized ? vec : l2Normalize(vec),
          embeddingModel: r.embedding_model,
          embeddingVersion: r.embedding_version,
          dimensions: r.dimensions,
          isNormalized: true,
          contentHash: r.content_hash,
        });
      }
    }
    return map;
  }

  async upsertNarrativeEmbeddings(records, client = this.pool) {
    if (!Array.isArray(records) || records.length === 0) return;
    for (const rec of records) {
      await client.query(
        `
        INSERT INTO narrative_embeddings (
          narrative_id, embedding, embedding_model, embedding_version,
          dimensions, is_normalized, content_hash, created_at, updated_at
        )
        VALUES ($1, $2::vector, $3, $4, $5, $6, $7, NOW(), NOW())
        ON CONFLICT (narrative_id)
        DO UPDATE SET
          embedding = EXCLUDED.embedding,
          embedding_model = EXCLUDED.embedding_model,
          embedding_version = EXCLUDED.embedding_version,
          dimensions = EXCLUDED.dimensions,
          is_normalized = EXCLUDED.is_normalized,
          content_hash = EXCLUDED.content_hash,
          updated_at = NOW()
        `,
        [
          rec.narrativeId,
          toPgVector(rec.embedding),
          rec.embeddingModel,
          rec.embeddingVersion,
          rec.dimensions,
          Boolean(rec.isNormalized),
          rec.contentHash,
        ]
      );
    }
  }

  async countActivePools(model, version, client = this.pool) {
    const { rows } = await client.query(
      `
      SELECT COUNT(*)::int AS cnt
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND embedding_model = $1
        AND embedding_version = $2
      `,
      [model, version]
    );
    return rows[0]?.cnt || 0;
  }

  /**
   * Finds top-K nearest active pools by pgvector cosine distance.
   * Strictly filters to matching embedding_model + embedding_version + dimensions.
   */
  async findCandidatePools(embedding, model, version, dimensions, topK = POOLING_CONFIG.candidateTopK, client = this.pool) {
    const vecStr = toPgVector(embedding);
    const { rows } = await client.query(
      `
      SELECT
        id,
        canonical_pool_id,
        status,
        label,
        description,
        keywords,
        representative_narrative_ids,
        narrative_count,
        mean_cohesion,
        embedding_model,
        embedding_version,
        dimensions,
        (1 - (centroid_embedding <=> $1::vector)) AS centroid_similarity
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND embedding_model = $2
        AND embedding_version = $3
        AND dimensions = $4
      ORDER BY centroid_embedding <=> $1::vector ASC
      LIMIT $5
      `,
      [vecStr, model, version, dimensions, topK]
    );
    return rows.map((r) => ({
      ...r,
      centroidSimilarity: Number(r.centroid_similarity),
      representativeNarrativeIds: Array.isArray(r.representative_narrative_ids)
        ? r.representative_narrative_ids
        : [],
      keywords: Array.isArray(r.keywords) ? r.keywords : [],
    }));
  }

  async getNarrativeDetailsForScoring(narrativeIds, model, version, client = this.pool) {
    if (!Array.isArray(narrativeIds) || narrativeIds.length === 0) return new Map();
    const { rows } = await client.query(
      `
      SELECT
        n.id,
        n.title,
        n.description,
        n.keywords,
        ne.embedding::text AS embedding_text,
        ne.dimensions
      FROM narratives n
      JOIN narrative_embeddings ne ON ne.narrative_id = n.id
      WHERE n.id = ANY($1::uuid[])
        AND ne.embedding_model = $2
        AND ne.embedding_version = $3
      `,
      [narrativeIds, model, version]
    );
    const map = new Map();
    for (const r of rows) {
      map.set(String(r.id), {
        id: r.id,
        title: r.title,
        description: r.description,
        keywords: Array.isArray(r.keywords) ? r.keywords : [],
        embedding: parsePgVector(r.embedding_text),
      });
    }
    return map;
  }

  async _resolveAndLockActivePool(client, initialPoolId) {
    let targetId = initialPoolId;
    for (let hops = 0; hops < 8; hops++) {
      const { rows } = await client.query(
        `
        SELECT
          id, canonical_pool_id, status, label, description, keywords,
          centroid_embedding::text AS centroid_text,
          sum_embedding, embedding_model, embedding_version, dimensions,
          representative_narrative_ids, narrative_count, mean_cohesion,
          label_version, needs_relabel, last_labeled_count, promoted_at, merged_into_pool_id
        FROM narrative_pools
        WHERE id = $1
        FOR UPDATE
        `,
        [targetId]
      );
      const poolRow = rows[0];
      if (!poolRow) {
        throw new Error(`Pool '${targetId}' not found.`);
      }
      if (poolRow.status !== "merged") {
        return poolRow;
      }
      if (!poolRow.merged_into_pool_id || poolRow.merged_into_pool_id === targetId) {
        throw new Error(`Merged pool '${targetId}' lacks valid merged_into_pool_id.`);
      }
      targetId = poolRow.merged_into_pool_id;
    }
    throw new Error(`Pool redirect loop exceeded max hops starting from '${initialPoolId}'.`);
  }

  async assignToExistingPoolAtomic({
    narrativeId,
    poolId,
    embedding,
    similarity,
    method,
    model,
    version,
    maxRepresentatives = POOLING_CONFIG.maxRepresentatives,
    promotionMinNarratives = POOLING_CONFIG.promotionMinNarratives,
    promotionMinCohesion = POOLING_CONFIG.promotionMinCohesion,
    labelGrowthRatio = POOLING_CONFIG.labelGrowthRatio,
    labelMinDelta = POOLING_CONFIG.labelMinDelta,
  }) {
    return await this.withTransaction(async (client) => {
      const existing = await this.getActiveMembership(narrativeId, client);
      if (existing) {
        return {
          status: "skipped_duplicate",
          poolId: existing.pool_id,
          membershipId: existing.id,
        };
      }

      const poolRow = await this._resolveAndLockActivePool(client, poolId);
      if (poolRow.embedding_model !== model || poolRow.embedding_version !== version) {
        throw new Error(
          `Incompatible embedding model/version: narrative=${model}:${version}, pool=${poolRow.embedding_model}:${poolRow.embedding_version}`
        );
      }
      if (poolRow.dimensions !== embedding.length) {
        throw new Error(`Dimension mismatch: pool=${poolRow.dimensions}, vector=${embedding.length}`);
      }

      const insertRes = await client.query(
        `
        INSERT INTO narrative_pool_memberships (
          narrative_id, pool_id, is_active, assigned_similarity,
          assignment_method, embedding_model, embedding_version, assigned_at, updated_at
        )
        VALUES ($1, $2, TRUE, $3, $4, $5, $6, NOW(), NOW())
        ON CONFLICT (narrative_id) WHERE is_active = TRUE
        DO NOTHING
        RETURNING id
        `,
        [narrativeId, poolRow.id, Number(similarity.toFixed(5)), method, model, version]
      );

      if (insertRes.rowCount === 0) {
        const raced = await this.getActiveMembership(narrativeId, client);
        return {
          status: "skipped_duplicate",
          poolId: raced?.pool_id || poolRow.id,
          membershipId: raced?.id || null,
        };
      }

      const oldSum = Array.isArray(poolRow.sum_embedding)
        ? poolRow.sum_embedding.map(Number)
        : parsePgVector(poolRow.centroid_text);
      const newSum = addVectors(oldSum, embedding);
      const newCentroid = l2Normalize(newSum);
      const newCount = Number(poolRow.narrative_count || 0) + 1;

      const memberVecMap = await this._getPoolMemberEmbeddings(client, poolRow.id, model, version, 250);
      memberVecMap.set(String(narrativeId), embedding);
      const memberRows = Array.from(memberVecMap.entries()).map(([nid, vec]) => ({
        narrativeId: nid,
        embedding: vec,
      }));
      const newReps = selectRepresentativeIds(memberRows, newCentroid, maxRepresentatives);
      const cohesion =
        memberRows.length > 0
          ? memberRows.reduce((s, m) => s + cosineSimilarity(m.embedding, newCentroid, true), 0) /
            memberRows.length
          : 1;

      let nextStatus = poolRow.status;
      let promotedNow = false;
      if (
        poolRow.status === "provisional" &&
        newCount >= promotionMinNarratives &&
        cohesion >= promotionMinCohesion
      ) {
        nextStatus = "established";
        promotedNow = true;
      }

      const lastLabeledCount = Number(poolRow.last_labeled_count || 0);
      const deltaCount = newCount - lastLabeledCount;
      const growthTriggered =
        deltaCount >= labelMinDelta &&
        (lastLabeledCount === 0 || deltaCount / lastLabeledCount >= labelGrowthRatio);
      const needsRelabel = Boolean(poolRow.needs_relabel || promotedNow || growthTriggered);

      await client.query(
        `
        UPDATE narrative_pools
        SET
          status = $2,
          centroid_embedding = $3::vector,
          sum_embedding = $4::double precision[],
          representative_narrative_ids = $5::jsonb,
          narrative_count = $6,
          mean_cohesion = $7,
          needs_relabel = $8,
          promoted_at = CASE WHEN $9 THEN COALESCE(promoted_at, NOW()) ELSE promoted_at END,
          updated_at = NOW()
        WHERE id = $1
        `,
        [
          poolRow.id,
          nextStatus,
          toPgVector(newCentroid),
          newSum,
          JSON.stringify(newReps),
          newCount,
          Number(cohesion.toFixed(5)),
          needsRelabel,
          promotedNow,
        ]
      );

      await client.query("DELETE FROM narrative_pooling_failures WHERE narrative_id = $1", [narrativeId]);

      return {
        status: "assigned",
        poolId: poolRow.id,
        poolStatus: nextStatus,
        promotedNow,
        needsRelabel,
        narrativeCount: newCount,
        membershipId: insertRes.rows[0].id,
      };
    });
  }

  async createProvisionalPoolAtomic({
    narrative,
    embedding,
    fallbackLabel,
    fallbackDescription,
    fallbackKeywords,
    model,
    version,
  }) {
    return await this.withTransaction(async (client) => {
      const existing = await this.getActiveMembership(narrative.id, client);
      if (existing) {
        return {
          status: "skipped_duplicate",
          poolId: existing.pool_id,
          membershipId: existing.id,
        };
      }

      const poolRes = await client.query(
        `
        WITH new_id AS (SELECT gen_random_uuid() AS id)
        INSERT INTO narrative_pools (
          id, canonical_pool_id, status, label, description, keywords,
          centroid_embedding, sum_embedding, embedding_model, embedding_version,
          dimensions, representative_narrative_ids, narrative_count, mean_cohesion,
          label_version, needs_relabel, last_labeled_count, created_at, updated_at
        )
        SELECT
          new_id.id, new_id.id, 'provisional', $1, $2, $3::jsonb,
          $4::vector, $5::double precision[], $6, $7,
          $8, $9::jsonb, 1, 1.00000,
          0, TRUE, 0, NOW(), NOW()
        FROM new_id
        RETURNING id
        `,
        [
          fallbackLabel,
          fallbackDescription,
          JSON.stringify(fallbackKeywords || []),
          toPgVector(embedding),
          embedding,
          model,
          version,
          embedding.length,
          JSON.stringify([narrative.id]),
        ]
      );
      const poolId = poolRes.rows[0].id;

      const memRes = await client.query(
        `
        INSERT INTO narrative_pool_memberships (
          narrative_id, pool_id, is_active, assigned_similarity,
          assignment_method, embedding_model, embedding_version, assigned_at, updated_at
        )
        VALUES ($1, $2, TRUE, 1.00000, 'new_provisional', $3, $4, NOW(), NOW())
        ON CONFLICT (narrative_id) WHERE is_active = TRUE
        DO NOTHING
        RETURNING id
        `,
        [narrative.id, poolId, model, version]
      );

      if (memRes.rowCount === 0) {
        // Concurrent worker assigned this narrative first; remove unused empty provisional row
        await client.query("DELETE FROM narrative_pools WHERE id = $1", [poolId]);
        const raced = await this.getActiveMembership(narrative.id, client);
        return {
          status: "skipped_duplicate",
          poolId: raced?.pool_id,
          membershipId: raced?.id,
        };
      }

      await client.query("DELETE FROM narrative_pooling_failures WHERE narrative_id = $1", [narrative.id]);

      return {
        status: "created_provisional",
        poolId,
        poolStatus: "provisional",
        needsRelabel: true,
        narrativeCount: 1,
        membershipId: memRes.rows[0].id,
      };
    });
  }

  async _getPoolMemberEmbeddings(client, poolId, model, version, limit = 500) {
    const { rows } = await client.query(
      `
      SELECT npm.narrative_id, ne.embedding::text AS embedding_text, ne.dimensions
      FROM narrative_pool_memberships npm
      JOIN narrative_embeddings ne ON ne.narrative_id = npm.narrative_id
      WHERE npm.pool_id = $1
        AND npm.is_active = TRUE
        AND ne.embedding_model = $2
        AND ne.embedding_version = $3
      ORDER BY npm.assigned_at DESC
      LIMIT $4
      `,
      [poolId, model, version, limit]
    );
    const map = new Map();
    for (const r of rows) {
      const vec = parsePgVector(r.embedding_text);
      if (vec && vec.length === r.dimensions) {
        map.set(String(r.narrative_id), vec);
      }
    }
    return map;
  }

  async getActivePoolsWithDetails(model, version) {
    const { rows } = await this.pool.query(
      `
      SELECT
        id, canonical_pool_id, status, label, description, keywords,
        centroid_embedding::text AS centroid_text,
        embedding_model, embedding_version, dimensions,
        representative_narrative_ids, narrative_count, mean_cohesion,
        label_version, needs_relabel, last_labeled_at, last_labeled_count,
        created_at, updated_at
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND embedding_model = $1
        AND embedding_version = $2
      ORDER BY narrative_count DESC, created_at ASC
      `,
      [model, version]
    );
    return rows.map((r) => ({
      ...r,
      centroid: parsePgVector(r.centroid_text),
      keywords: Array.isArray(r.keywords) ? r.keywords : [],
      representativeNarrativeIds: Array.isArray(r.representative_narrative_ids)
        ? r.representative_narrative_ids
        : [],
    }));
  }

  async findSimilarActivePools(poolId, model, version, minSim, limit = 10) {
    const { rows } = await this.pool.query(
      `
      SELECT
        p2.id,
        p2.status,
        p2.label,
        p2.description,
        p2.keywords,
        p2.representative_narrative_ids,
        p2.narrative_count,
        p2.created_at,
        (1 - (p1.centroid_embedding <=> p2.centroid_embedding)) AS centroid_similarity
      FROM narrative_pools p1
      JOIN narrative_pools p2 ON p2.id <> p1.id
      WHERE p1.id = $1
        AND p1.status IN ('provisional', 'established')
        AND p2.status IN ('provisional', 'established')
        AND p2.embedding_model = $2
        AND p2.embedding_version = $3
        AND p1.embedding_model = $2
        AND p1.embedding_version = $3
        AND (1 - (p1.centroid_embedding <=> p2.centroid_embedding)) >= $4
      ORDER BY p1.centroid_embedding <=> p2.centroid_embedding ASC
      LIMIT $5
      `,
      [poolId, model, version, minSim, limit]
    );
    return rows.map((r) => ({
      ...r,
      centroidSimilarity: Number(r.centroid_similarity),
      keywords: Array.isArray(r.keywords) ? r.keywords : [],
      representativeNarrativeIds: Array.isArray(r.representative_narrative_ids)
        ? r.representative_narrative_ids
        : [],
    }));
  }

  async mergePoolsAtomic({
    sourcePoolId,
    targetPoolId,
    scores = {},
    reason,
    metadata = {},
    maxRepresentatives = POOLING_CONFIG.maxRepresentatives,
    promotionMinNarratives = POOLING_CONFIG.promotionMinNarratives,
    promotionMinCohesion = POOLING_CONFIG.promotionMinCohesion,
  }) {
    if (sourcePoolId === targetPoolId) {
      return { merged: false, reason: "same_pool" };
    }

    return await this.withTransaction(async (client) => {
      // Deterministic lock ordering by UUID ascending prevents ABBA deadlocks
      const orderedIds = [sourcePoolId, targetPoolId].sort();
      const { rows: lockedRows } = await client.query(
        `
        SELECT
          id, canonical_pool_id, status, sum_embedding, embedding_model, embedding_version,
          dimensions, narrative_count, created_at
        FROM narrative_pools
        WHERE id = ANY($1::uuid[])
        ORDER BY id ASC
        FOR UPDATE
        `,
        [orderedIds]
      );

      if (lockedRows.length !== 2) {
        return { merged: false, reason: "missing_pool" };
      }

      const sourceRow = lockedRows.find((r) => r.id === sourcePoolId);
      const targetRow = lockedRows.find((r) => r.id === targetPoolId);
      if (!sourceRow || !targetRow) {
        return { merged: false, reason: "missing_pool" };
      }
      if (
        !["provisional", "established"].includes(sourceRow.status) ||
        !["provisional", "established"].includes(targetRow.status)
      ) {
        return { merged: false, reason: "pool_not_active" };
      }
      if (
        sourceRow.embedding_model !== targetRow.embedding_model ||
        sourceRow.embedding_version !== targetRow.embedding_version ||
        sourceRow.dimensions !== targetRow.dimensions
      ) {
        throw new Error("Cannot merge pools with incompatible embedding models or dimensions.");
      }

      const deactivated = await client.query(
        `
        UPDATE narrative_pool_memberships
        SET is_active = FALSE, updated_at = NOW()
        WHERE pool_id = $1 AND is_active = TRUE
        RETURNING narrative_id, assigned_similarity
        `,
        [sourcePoolId]
      );

      const movedCount = deactivated.rowCount || 0;
      for (const row of deactivated.rows) {
        await client.query(
          `
          INSERT INTO narrative_pool_memberships (
            narrative_id, pool_id, is_active, assigned_similarity,
            assignment_method, embedding_model, embedding_version, assigned_at, updated_at
          )
          VALUES ($1, $2, TRUE, $3, 'merge_reassigned', $4, $5, NOW(), NOW())
          ON CONFLICT (narrative_id) WHERE is_active = TRUE
          DO NOTHING
          `,
          [
            row.narrative_id,
            targetPoolId,
            Number(row.assigned_similarity || 0.8),
            targetRow.embedding_model,
            targetRow.embedding_version,
          ]
        );
      }

      const allMembersMap = await this._getPoolMemberEmbeddings(
        client,
        targetPoolId,
        targetRow.embedding_model,
        targetRow.embedding_version,
        250
      );
      const { rows: countRes } = await client.query(
        `
        SELECT COUNT(*)::int AS cnt
        FROM narrative_pool_memberships
        WHERE pool_id = $1 AND is_active = TRUE
        `,
        [targetPoolId]
      );
      const actualCount = countRes[0]?.cnt || 0;

      const memberRows = Array.from(allMembersMap.entries()).map(([nid, vec]) => ({
        narrativeId: nid,
        embedding: vec,
      }));
      const exactSum =
        Array.isArray(targetRow.sum_embedding) && Array.isArray(sourceRow.sum_embedding)
          ? addVectors(targetRow.sum_embedding.map(Number), sourceRow.sum_embedding.map(Number))
          : sumVectors(memberRows.map((m) => m.embedding));
      const exactCentroid = l2Normalize(exactSum);
      const newReps = selectRepresentativeIds(memberRows, exactCentroid, maxRepresentatives);
      const cohesion =
        memberRows.length > 0
          ? memberRows.reduce((s, m) => s + cosineSimilarity(m.embedding, exactCentroid, true), 0) /
            memberRows.length
          : 1;

      const promoteTarget =
        targetRow.status === "provisional" &&
        actualCount >= promotionMinNarratives &&
        cohesion >= promotionMinCohesion;
      const nextTargetStatus = promoteTarget ? "established" : targetRow.status;

      await client.query(
        `
        UPDATE narrative_pools
        SET
          status = $2,
          centroid_embedding = $3::vector,
          sum_embedding = $4::double precision[],
          representative_narrative_ids = $5::jsonb,
          narrative_count = $6,
          mean_cohesion = $7,
          needs_relabel = TRUE,
          promoted_at = CASE WHEN $8 THEN COALESCE(promoted_at, NOW()) ELSE promoted_at END,
          updated_at = NOW()
        WHERE id = $1
        `,
        [
          targetPoolId,
          nextTargetStatus,
          toPgVector(exactCentroid),
          exactSum,
          JSON.stringify(newReps),
          actualCount,
          Number(cohesion.toFixed(5)),
          promoteTarget,
        ]
      );

      await client.query(
        `
        UPDATE narrative_pools
        SET
          status = 'merged',
          canonical_pool_id = $2,
          merged_into_pool_id = $2,
          narrative_count = 0,
          needs_relabel = FALSE,
          updated_at = NOW()
        WHERE id = $1
        `,
        [sourcePoolId, targetPoolId]
      );

      // Keep canonical_pool_id flat for earlier pools that merged into sourcePoolId
      await client.query(
        `
        UPDATE narrative_pools
        SET canonical_pool_id = $2, updated_at = NOW()
        WHERE canonical_pool_id = $1 AND id <> $2
        `,
        [sourcePoolId, targetPoolId]
      );

      const histRes = await client.query(
        `
        INSERT INTO narrative_pool_merge_history (
          source_pool_id, target_pool_id, centroid_similarity,
          rep_linkage_score, keyword_overlap, evidence_score,
          moved_narratives, merge_reason, merge_metadata, merged_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW())
        RETURNING id
        `,
        [
          sourcePoolId,
          targetPoolId,
          scores.centroidSimilarity ?? null,
          scores.repLinkageScore ?? null,
          scores.keywordOverlap ?? null,
          scores.evidenceScore ?? null,
          movedCount,
          reason,
          JSON.stringify(metadata),
        ]
      );

      return {
        merged: true,
        mergeHistoryId: histRes.rows[0].id,
        sourcePoolId,
        targetPoolId,
        movedCount,
        targetCount: actualCount,
        targetStatus: nextTargetStatus,
      };
    });
  }

  async getPoolsNeedingLabel(limit = POOLING_CONFIG.labelBatchLimit, staleHours = POOLING_CONFIG.labelStaleHours) {
    const { rows } = await this.pool.query(
      `
      SELECT
        id, status, label, description, keywords,
        representative_narrative_ids, narrative_count,
        label_version, needs_relabel, last_labeled_at, last_labeled_count
      FROM narrative_pools
      WHERE status IN ('provisional', 'established')
        AND (
          needs_relabel = TRUE
          OR last_labeled_at IS NULL
          OR last_labeled_at < NOW() - ($2::text || ' hours')::interval
        )
      ORDER BY
        (status = 'established') DESC,
        needs_relabel DESC,
        narrative_count DESC,
        updated_at DESC
      LIMIT $1
      `,
      [limit, String(staleHours)]
    );
    return rows;
  }

  async getPoolCorpusDocsForCTfIdf(limitPools = 500, maxDocsPerPool = 15) {
    const { rows } = await this.pool.query(
      `
      SELECT pool_id, narrative_id, title, description, keywords
      FROM (
        SELECT
          npm.pool_id,
          n.id AS narrative_id,
          n.title,
          n.description,
          n.keywords,
          ROW_NUMBER() OVER (
            PARTITION BY npm.pool_id
            ORDER BY npm.assigned_similarity DESC, npm.assigned_at ASC
          ) AS rn
        FROM narrative_pool_memberships npm
        JOIN narrative_pools np ON np.id = npm.pool_id
        JOIN narratives n ON n.id = npm.narrative_id
        WHERE npm.is_active = TRUE
          AND np.status IN ('provisional', 'established')
      ) sub
      WHERE rn <= $1
      LIMIT $2
      `,
      [maxDocsPerPool, limitPools * maxDocsPerPool]
    );
    return rows;
  }

  async getPoolMemberNarratives(poolId, limit = 30) {
    const { rows } = await this.pool.query(
      `
      SELECT
        n.id,
        n.title,
        n.description,
        n.keywords,
        npm.assigned_similarity
      FROM narrative_pool_memberships npm
      JOIN narratives n ON n.id = npm.narrative_id
      WHERE npm.pool_id = $1 AND npm.is_active = TRUE
      ORDER BY npm.assigned_similarity DESC, npm.assigned_at ASC
      LIMIT $2
      `,
      [poolId, limit]
    );
    return rows;
  }

  async updatePoolLabel(poolId, { label, description, keywords, labeledCount }) {
    const { rowCount } = await this.pool.query(
      `
      UPDATE narrative_pools
      SET
        label = $2,
        description = $3,
        keywords = $4::jsonb,
        label_version = label_version + 1,
        needs_relabel = FALSE,
        last_labeled_at = NOW(),
        last_labeled_count = GREATEST(narrative_count, $5),
        updated_at = NOW()
      WHERE id = $1 AND status IN ('provisional', 'established')
      `,
      [poolId, label, description, JSON.stringify(keywords || []), labeledCount || 0]
    );
    return rowCount > 0;
  }

  async recordFailure(narrativeId, stage, errorMessage, maxAttempts = POOLING_CONFIG.maxRetryAttempts) {
    const safeError = String(errorMessage || "Unknown pooling error").slice(0, 1000);
    await this.pool.query(
      `
      INSERT INTO narrative_pooling_failures (
        narrative_id, stage, attempts, last_error, dead_lettered, next_retry_at, created_at, updated_at
      )
      VALUES (
        $1, $2, 1, $3, (1 >= $4),
        NOW() + INTERVAL '5 minutes',
        NOW(), NOW()
      )
      ON CONFLICT (narrative_id)
      DO UPDATE SET
        stage = EXCLUDED.stage,
        attempts = narrative_pooling_failures.attempts + 1,
        last_error = EXCLUDED.last_error,
        dead_lettered = (narrative_pooling_failures.attempts + 1 >= $4),
        next_retry_at = NOW() + (POWER(2, LEAST(narrative_pooling_failures.attempts, 5)) * INTERVAL '5 minutes'),
        updated_at = NOW()
      `,
      [narrativeId, stage, safeError, maxAttempts]
    );
  }

  async clearFailure(narrativeId) {
    await this.pool.query("DELETE FROM narrative_pooling_failures WHERE narrative_id = $1", [narrativeId]);
  }
}

module.exports = {
  PoolRepository,
  createPoolingPgPool,
  selectRepresentativeIds,
};

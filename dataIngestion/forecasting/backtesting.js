/**
 * Real rolling backtesting engine for Aperture forecasting.
 * Replays `generateForecast()` at historical cutoffs against Postgres `trend_snapshots`
 * (or supplied snapshot series) without lookahead leakage, measuring Directional Accuracy,
 * MAE, RMSE, and Skill vs Naive Persistence across multiple horizons (1h, 3h, 6h, 12h, 24h).
 */

const { generateForecast } = require('./index');

const DEFAULT_HORIZONS = [1, 3, 6, 12, 24];

/**
 * Downsamples raw snapshots to 1 representative snapshot per UTC hour (keeping latest per hour),
 * ordered newest-first (descending timestamp) up to `maxHours`.
 */
function downsampleHourly(snapshots, maxHours = 72) {
    if (!Array.isArray(snapshots) || snapshots.length === 0) return [];
    const sortedAsc = [...snapshots]
        .map((s) => {
            const ts = Number(s.timestamp || (s.captured_at ? new Date(s.captured_at).getTime() : 0));
            const cur = s.analytics?.forecastData?.currentSnapshot || {};
            const score = Number(cur.score ?? s.analytics?.trendScore ?? s.score ?? 0);
            return {
                score,
                velocity: Number(cur.velocity ?? s.velocity ?? 0),
                acceleration: Number(cur.acceleration ?? s.acceleration ?? 0),
                burstScore: Number(cur.burstScore ?? s.burstScore ?? 0),
                totalEngagement: Number(cur.totalEngagement ?? s.totalEngagement ?? 0),
                viralityScore: Number(cur.viralityScore ?? s.viralityScore ?? 0),
                platformCount: Number(cur.platformCount ?? s.platformCount ?? 1),
                rank: cur.rank ?? s.rank ?? null,
                timestamp: ts,
                hourBucket: Math.floor(ts / 3600_000),
            };
        })
        .filter((s) => Number.isFinite(s.timestamp) && s.timestamp > 0 && Number.isFinite(s.score))
        .sort((a, b) => a.timestamp - b.timestamp);

    const byHour = new Map();
    for (const item of sortedAsc) {
        // overwrite earlier tick in same UTC hour so latest tick represents that hour
        byHour.set(item.hourBucket, item);
    }

    return [...byHour.values()]
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, maxHours);
}

function classifyDirection(delta, band = 1.5) {
    if (delta > band) return 'rising';
    if (delta < -band) return 'declining';
    return 'stable';
}

function interpolatePrediction(forecast, cutoffScore, horizonHours) {
    if (horizonHours <= 6 && typeof forecast.predictedScore6h === 'number') {
        const t = horizonHours / 6;
        return cutoffScore + (forecast.predictedScore6h - cutoffScore) * t;
    }
    if (horizonHours <= 12 && typeof forecast.predictedScore12h === 'number' && typeof forecast.predictedScore6h === 'number') {
        const t = (horizonHours - 6) / 6;
        return forecast.predictedScore6h + (forecast.predictedScore12h - forecast.predictedScore6h) * t;
    }
    if (typeof forecast.predictedScore24h === 'number' && typeof forecast.predictedScore12h === 'number') {
        const t = Math.min(1, (horizonHours - 12) / 12);
        return forecast.predictedScore12h + (forecast.predictedScore24h - forecast.predictedScore12h) * t;
    }
    return cutoffScore;
}

function findNearestTarget(hourlyDesc, targetTs, toleranceMs) {
    let best = null;
    let bestDist = Infinity;
    for (const snap of hourlyDesc) {
        const dist = Math.abs(snap.timestamp - targetTs);
        if (dist <= toleranceMs && dist < bestDist) {
            bestDist = dist;
            best = snap;
        }
    }
    return best;
}

/**
 * Evaluates a single trend's hourly snapshot series (newest-first) using strict rolling cutoffs.
 */
function evaluateTrendSeries(hourlyDesc, options = {}) {
    const horizons = options.horizons || DEFAULT_HORIZONS;
    const weightsOverride = options.weightsOverride || null;
    const buckets = {};
    for (const h of horizons) {
        buckets[h] = { samples: 0, dirHits: 0, absErrSum: 0, sqErrSum: 0, baseAbsErrSum: 0 };
    }

    if (!Array.isArray(hourlyDesc) || hourlyDesc.length < 2) {
        return buckets;
    }

    // Iterate chronologically over historical cutoffs (hourlyDesc is descending, so oldest is last)
    for (let idx = hourlyDesc.length - 2; idx >= 1; idx--) {
        const cutoff = hourlyDesc[idx];
        // Strictly causal history slice <= cutoff timestamp
        const historySlice = hourlyDesc.slice(idx);

        const syntheticTrendResult = {
            trendScore: cutoff.score,
            _windows: {
                '24h': { velocity: cutoff.velocity },
                '7d': { velocity: cutoff.velocity - cutoff.acceleration },
            },
            _overall: { burstScore: cutoff.burstScore },
            totalEngagement: cutoff.totalEngagement,
            influence: { viralityScore: cutoff.viralityScore },
            globalRanking: { leaderboardPosition: cutoff.rank },
            platformCount: cutoff.platformCount,
            fastestPlatform: 'x',
        };

        const { forecast } = generateForecast(syntheticTrendResult, historySlice, {
            weightsOverride,
            timestampMs: cutoff.timestamp,
        });

        for (const h of horizons) {
            const targetTs = cutoff.timestamp + h * 3600_000;
            const toleranceMs = Math.max(45 * 60_000, h * 0.35 * 3600_000);
            const target = findNearestTarget(hourlyDesc, targetTs, toleranceMs);
            if (!target || target.timestamp <= cutoff.timestamp) continue;

            const pred = interpolatePrediction(forecast, cutoff.score, h);
            const err = pred - target.score;
            const baselineErr = cutoff.score - target.score;

            const predDir = classifyDirection(pred - cutoff.score);
            const actualDir = classifyDirection(target.score - cutoff.score);

            const b = buckets[h];
            b.samples += 1;
            if (predDir === actualDir) b.dirHits += 1;
            b.absErrSum += Math.abs(err);
            b.sqErrSum += err * err;
            b.baseAbsErrSum += Math.abs(baselineErr);
        }
    }

    return buckets;
}

function summarizeBuckets(aggBuckets, horizons = DEFAULT_HORIZONS) {
    const byHorizon = {};
    let totalSamples = 0;
    let totalDirHits = 0;
    let totalAbsErr = 0;
    let totalSqErr = 0;
    let totalBaseAbsErr = 0;

    for (const h of horizons) {
        const b = aggBuckets[h] || { samples: 0, dirHits: 0, absErrSum: 0, sqErrSum: 0, baseAbsErrSum: 0 };
        totalSamples += b.samples;
        totalDirHits += b.dirHits;
        totalAbsErr += b.absErrSum;
        totalSqErr += b.sqErrSum;
        totalBaseAbsErr += b.baseAbsErrSum;

        if (b.samples > 0) {
            const mae = Number((b.absErrSum / b.samples).toFixed(3));
            const baselineMae = Number((b.baseAbsErrSum / b.samples).toFixed(3));
            const rmse = Number(Math.sqrt(b.sqErrSum / b.samples).toFixed(3));
            const dirAcc = Number(((b.dirHits / b.samples) * 100).toFixed(1));
            const skillVsPersistence = baselineMae > 0 ? Number((1 - mae / baselineMae).toFixed(3)) : 0;
            byHorizon[`${h}h`] = { samples: b.samples, directionalAccuracyPct: dirAcc, mae, rmse, baselineMae, skillVsPersistence };
        } else {
            byHorizon[`${h}h`] = { samples: 0, directionalAccuracyPct: null, mae: null, rmse: null, baselineMae: null, skillVsPersistence: null };
        }
    }

    const overallMae = totalSamples > 0 ? Number((totalAbsErr / totalSamples).toFixed(3)) : null;
    const overallBaselineMae = totalSamples > 0 ? Number((totalBaseAbsErr / totalSamples).toFixed(3)) : null;
    return {
        totalSamples,
        overallDirectionalAccuracyPct: totalSamples > 0 ? Number(((totalDirHits / totalSamples) * 100).toFixed(1)) : null,
        overallMae,
        overallRmse: totalSamples > 0 ? Number(Math.sqrt(totalSqErr / totalSamples).toFixed(3)) : null,
        overallBaselineMae,
        overallSkillVsPersistence:
            overallMae !== null && overallBaselineMae > 0
                ? Number((1 - overallMae / overallBaselineMae).toFixed(3))
                : null,
        byHorizon,
    };
}

async function loadHourlySeriesMap(pool, lookbackHours = 168) {
    const { rows } = await pool.query(
        `
        SELECT t.id AS trend_id, t.canonical_label, ts.score, ts.analytics, ts.captured_at
        FROM trend_snapshots ts
        JOIN trends t ON t.id = ts.trend_id
        WHERE ts.captured_at >= NOW() - ($1::int * INTERVAL '1 hour')
        ORDER BY t.id, ts.captured_at ASC
        `,
        [lookbackHours]
    );

    const byTrend = new Map();
    for (const r of rows) {
        if (!byTrend.has(r.trend_id)) byTrend.set(r.trend_id, { label: r.canonical_label, rows: [] });
        byTrend.get(r.trend_id).rows.push(r);
    }

    const seriesMap = new Map();
    for (const [tid, entry] of byTrend.entries()) {
        const hourlyDesc = downsampleHourly(entry.rows, 72);
        seriesMap.set(tid, { label: entry.label, hourlyDesc });
    }
    return seriesMap;
}

function backtestSeriesMap(seriesMap, options = {}) {
    const horizons = options.horizons || DEFAULT_HORIZONS;
    const agg = {};
    for (const h of horizons) {
        agg[h] = { samples: 0, dirHits: 0, absErrSum: 0, sqErrSum: 0, baseAbsErrSum: 0 };
    }

    let trendsEvaluated = 0;
    for (const [, entry] of seriesMap.entries()) {
        if (!entry.hourlyDesc || entry.hourlyDesc.length < 2) continue;
        trendsEvaluated++;
        const res = evaluateTrendSeries(entry.hourlyDesc, { horizons, weightsOverride: options.weightsOverride });
        for (const h of horizons) {
            agg[h].samples += res[h].samples;
            agg[h].dirHits += res[h].dirHits;
            agg[h].absErrSum += res[h].absErrSum;
            agg[h].sqErrSum += res[h].sqErrSum;
            agg[h].baseAbsErrSum += res[h].baseAbsErrSum;
        }
    }

    return {
        trendsScanned: seriesMap.size,
        trendsEvaluated,
        ...summarizeBuckets(agg, horizons),
    };
}

/**
 * Loads snapshot histories from Postgres `trend_snapshots` and runs rolling backtests across all trends.
 */
async function backtestPostgres(pool, options = {}) {
    const seriesMap = options.seriesMap || await loadHourlySeriesMap(pool, Number(options.lookbackHours || 168));
    return backtestSeriesMap(seriesMap, options);
}

/**
 * Backwards-compatible wrapper for evaluating an array of historical snapshots.
 */
function validatePredictions(historicalSnapshots, horizons = [1, 3, 6]) {
    const hourlyDesc = downsampleHourly(historicalSnapshots, 72);
    if (hourlyDesc.length < 3) {
        return { error: 'Insufficient hourly snapshots for meaningful backtesting', hourlyCount: hourlyDesc.length };
    }
    const buckets = evaluateTrendSeries(hourlyDesc, { horizons });
    const summary = summarizeBuckets(buckets, horizons);
    return {
        hourlyCount: hourlyDesc.length,
        accuracy: summary.overallDirectionalAccuracyPct ?? 0,
        totalPredictions: summary.totalSamples,
        ...summary,
    };
}

module.exports = {
    DEFAULT_HORIZONS,
    downsampleHourly,
    evaluateTrendSeries,
    summarizeBuckets,
    loadHourlySeriesMap,
    backtestSeriesMap,
    backtestPostgres,
    validatePredictions,
};

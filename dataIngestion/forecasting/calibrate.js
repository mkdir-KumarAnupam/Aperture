/**
 * ============================================================================
 * FORECAST BACKTESTING & EMPIRICAL WEIGHT CALIBRATION CLI
 * ============================================================================
 *
 * Usage:
 *   node forecasting/calibrate.js              # Backtest + calibrate weights if data suffices
 *   node forecasting/calibrate.js --backtest   # Evaluation report only (no file write)
 *   node forecasting/calibrate.js --dry-run    # Print candidate weights without saving
 */

const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('../db/client');
const FORECAST_CONFIG = require('./config');
const { loadHourlySeriesMap, backtestSeriesMap } = require('./backtesting');

const WEIGHT_KEYS = [
    'velocity',
    'acceleration',
    'burst',
    'engagementMomentum',
    'influenceMomentum',
    'rankMomentum',
    'crossPlatform',
];

function normalizeWeights(w) {
    const out = {};
    let sum = 0;
    for (const k of WEIGHT_KEYS) {
        const val = Math.max(0.02, Number(w[k] || 0));
        out[k] = val;
        sum += val;
    }
    for (const k of WEIGHT_KEYS) {
        out[k] = Number((out[k] / sum).toFixed(4));
    }
    return out;
}

function objectiveScore(report) {
    if (!report || report.totalSamples === 0) return Infinity;
    // Prioritize T+6h and T+24h horizons when available; blend shorter horizons cleanly
    const hWeights = { '1h': 0.5, '3h': 0.8, '6h': 2.0, '12h': 1.5, '24h': 2.5 };
    let weightedLoss = 0;
    let totalW = 0;
    for (const [hKey, w] of Object.entries(hWeights)) {
        const b = report.byHorizon?.[hKey];
        if (!b || b.samples === 0 || b.mae === null) continue;
        const dirPenalty = (100 - (b.directionalAccuracyPct ?? 0)) * 0.15;
        weightedLoss += w * (b.rmse + b.mae * 0.5 + dirPenalty);
        totalW += w;
    }
    return totalW > 0 ? weightedLoss / totalW : Infinity;
}

async function runCalibration({ backtestOnly = false, dryRun = false } = {}) {
    console.log('\n=== Forecasting Backtest & Calibration ===');
    const seriesMap = await loadHourlySeriesMap(pool, 168);
    const baselineWeights = { ...FORECAST_CONFIG.defaultWeights };
    const baselineReport = backtestSeriesMap(seriesMap, {
        horizons: [1, 3, 6, 12, 24],
        weightsOverride: baselineWeights,
    });

    console.log(`Trends scanned: ${baselineReport.trendsScanned} | Trends with >=2 hourly points: ${baselineReport.trendsEvaluated} | Total predictions: ${baselineReport.totalSamples}`);
    console.table(baselineReport.byHorizon);

    if (backtestOnly || baselineReport.totalSamples < 5) {
        if (baselineReport.totalSamples < 5) {
            console.log(
                '\n[Calibrate] Insufficient multi-hour samples (< 5). Accumulate >= 6h–24h of hourly snapshots before calibrating weights.'
            );
        }
        return { baselineReport, calibratedReport: null, saved: false };
    }

    let bestWeights = normalizeWeights(baselineWeights);
    let bestReport = baselineReport;
    let bestLoss = objectiveScore(baselineReport);

    // Coordinate ascent/descent refinement over simplex of the 7 forecast weights
    const deltas = [0.08, -0.06, 0.04, -0.03];
    for (let pass = 0; pass < 2; pass++) {
        let improved = false;
        for (const key of WEIGHT_KEYS) {
            for (const delta of deltas) {
                const candidate = normalizeWeights({
                    ...bestWeights,
                    [key]: Math.max(0.02, bestWeights[key] + delta),
                });
                const rep = backtestSeriesMap(seriesMap, {
                    horizons: [1, 3, 6, 12, 24],
                    weightsOverride: candidate,
                });
                const loss = objectiveScore(rep);
                if (loss + 1e-6 < bestLoss) {
                    bestLoss = loss;
                    bestWeights = candidate;
                    bestReport = rep;
                    improved = true;
                }
            }
        }
        if (!improved) break;
    }

    const baseLoss = objectiveScore(baselineReport);
    console.log(`\nBaseline objective loss: ${baseLoss.toFixed(3)} | Calibrated objective loss: ${bestLoss.toFixed(3)}`);
    console.log('Calibrated Weights:', bestWeights);
    console.table(bestReport.byHorizon);

    let saved = false;
    if (!dryRun && bestLoss < baseLoss) {
        const out = {
            updatedAt: new Date().toISOString(),
            totalSamples: bestReport.totalSamples,
            baselineLoss: Number(baseLoss.toFixed(4)),
            calibratedLoss: Number(bestLoss.toFixed(4)),
            weights: bestWeights,
            byHorizon: bestReport.byHorizon,
        };
        fs.writeFileSync(FORECAST_CONFIG.CALIBRATED_PATH, JSON.stringify(out, null, 2));
        saved = true;
        console.log(`\n✅ Saved calibrated weights to ${FORECAST_CONFIG.CALIBRATED_PATH}`);
    } else if (!dryRun) {
        console.log('\n[Calibrate] Default weights already matched or outperformed candidates; keeping current defaults.');
    }

    return { baselineReport, calibratedReport: bestReport, bestWeights, saved };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const backtestOnly = args.includes('--backtest');
    const dryRun = args.includes('--dry-run');
    runCalibration({ backtestOnly, dryRun })
        .then(async () => {
            await pool.end();
            process.exit(0);
        })
        .catch(async (err) => {
            console.error('Calibration failed:', err);
            await pool.end().catch(() => {});
            process.exit(1);
        });
}

module.exports = { runCalibration, objectiveScore, normalizeWeights };

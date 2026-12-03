const { calculateMomentum } = require('./momentum');
const { calculateForecastScore } = require('./scoring');
const { calculateBreakout } = require('./breakout');
const { predictScores } = require('./statistics');
const { calculateConfidence } = require('./confidence');

/**
 * Main forecasting orchestrator
 * @param {Object} trendResult - The enriched trend result from trendGlobalStats
 * @param {Array} history - Array of historical snapshots for this trend { score, timestamp, tier }
 */
function generateForecast(trendResult, history, options = {}) {
    const weightsOverride = options?.weightsOverride || null;
    const nowTs = Number(options?.timestampMs || Date.now());

    // Determine current snapshot based on trendResult
    const currentSnapshot = {
        score: trendResult.trendScore || 0,
        velocity: trendResult._windows && trendResult._windows["24h"] ? trendResult._windows["24h"].velocity : 0,
        acceleration: trendResult._windows && trendResult._windows["24h"] ? (trendResult._windows["24h"].velocity - (trendResult._windows["7d"] ? trendResult._windows["7d"].velocity : 0)) : 0,
        burstScore: trendResult._overall ? trendResult._overall.burstScore : 0,
        totalEngagement: trendResult.posts ? trendResult.posts.reduce((sum, p) => sum + (p.interactions || 0), 0) : Number(trendResult.totalEngagement || 0),
        viralityScore: trendResult.influence ? trendResult.influence.viralityScore : 0,
        rank: trendResult.globalRanking ? trendResult.globalRanking.leaderboardPosition : null,
        platformCount: trendResult.platformActivity ? Object.keys(trendResult.platformActivity).length : Number(trendResult.platformCount || 1),
        timestamp: nowTs
    };

    // history is ordered newest first. history[0] may match current; pick first older distinct entry if available
    const previousSnapshot =
        Array.isArray(history) && history.length > 1
            ? (Math.abs(nowTs - Number(history[0]?.timestamp || 0)) < 30_000 ? history[1] : history[0])
            : null;

    // Calculate signals
    const momentum = calculateMomentum(currentSnapshot, previousSnapshot);
    const forecastScore = calculateForecastScore(momentum, currentSnapshot, weightsOverride);
    const { breakoutProbability, direction } = calculateBreakout(momentum, currentSnapshot, forecastScore);
    const predictions = predictScores(history, forecastScore, currentSnapshot);
    const confidence = calculateConfidence(history ? history.length : 0);

    let nextLikelyPlatform = null;
    let estimatedSpreadMinutes = null;
    if (momentum.crossPlatformSpread && currentSnapshot.platformCount > 1) {
        nextLikelyPlatform = trendResult.fastestPlatform === 'x' ? 'telegram' : 'reddit';
        estimatedSpreadMinutes = 45;
    }

    // Align 6h/24h growth probabilities with both breakoutProbability and predicted score trajectory
    const delta6 = predictions.predictedScore6h != null ? predictions.predictedScore6h - currentSnapshot.score : 0;
    const delta24 = predictions.predictedScore24h != null ? predictions.predictedScore24h - currentSnapshot.score : 0;
    const growthProbability6h = Math.max(5, Math.min(95, Math.round(breakoutProbability * 0.75 + 25 * 0.5 + delta6 * 1.4)));
    const growthProbability24h = Math.max(5, Math.min(95, Math.round(breakoutProbability * 0.65 + 25 * 0.5 + delta24 * 1.1)));

    const forecast = {
        forecastScore,
        direction,
        breakoutProbability,
        growthProbability6h,
        growthProbability24h,
        declineProbability6h: 100 - growthProbability6h,
        declineProbability24h: 100 - growthProbability24h,
        ...predictions,
        nextLikelyPlatform,
        estimatedSpreadMinutes,
        confidence,
        timestamp: nowTs
    };

    const signals = {
        velocity: momentum.velocityDelta,
        acceleration: momentum.accelerationDelta,
        engagementDelta: momentum.engagementDelta,
        influenceDelta: momentum.influenceDelta,
        rankDelta: momentum.rankDelta,
        crossPlatformSpread: momentum.crossPlatformSpread
    };

    return { forecast, signals, currentSnapshot };
}

module.exports = { generateForecast };

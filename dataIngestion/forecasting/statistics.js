function predictScores(history, forecastScore, currentScore) {
    const baseScore = Number(currentScore?.score || 0);
    const velocity = Number(currentScore?.velocity || 0);
    const momentumDrift = ((Number(forecastScore || 50) - 50) / 50) * 1.4; // bounded -1.4..+1.4 pts/hr

    if (!Array.isArray(history) || history.length < 2) {
        // Fallback when only 1 snapshot exists: gentle damped projection from velocity + forecastScore
        const drift = Math.max(-4, Math.min(4, momentumDrift + Math.min(2.5, velocity * 0.15)));
        const p = (hours) => Math.round(Math.min(100, Math.max(4, baseScore + drift * Math.sqrt(hours))));
        return {
            predictedScore6h: p(6),
            predictedScore12h: p(12),
            predictedScore24h: p(24),
            timeToPeakHours: drift > 0.25 && baseScore < 98 ? Math.min(72, Math.max(1, Math.round((100 - baseScore) / drift))) : null
        };
    }

    // Exponential smoothing across available history (oldest -> newest)
    const alpha = 0.35;
    let smoothedValue = Number(history[history.length - 1]?.score ?? baseScore);
    for (let i = history.length - 2; i >= 0; i--) {
        const s = Number(history[i]?.score ?? smoothedValue);
        smoothedValue = alpha * s + (1 - alpha) * smoothedValue;
    }

    // Use full available span floored at 2 hours so 1-5 min polling jitter doesn't amplify into ±50 pts/hr
    const newest = history[0];
    const oldest = history[history.length - 1];
    const rawHours = Math.abs((Number(newest?.timestamp || 0) - Number(oldest?.timestamp || 0))) / 3600000;
    const effectiveHours = Math.max(2, rawHours || 2);
    const rawHourlyRate = (Number(newest?.score ?? baseScore) - Number(oldest?.score ?? baseScore)) / effectiveHours;

    // Blend observed trend slope with smoothed level offset & forecastScore momentum, damped to [-5, +5] pts/hr
    const levelDelta = (baseScore - smoothedValue) * 0.25;
    const blendedHourlyRate = Math.max(-5, Math.min(5, (rawHourlyRate * 0.6) + (momentumDrift * 0.8) + levelDelta));

    const predict = (hours) => {
        // Sub-linear horizon damping avoids pinning at 0 or 100 over 12-24h
        const predicted = smoothedValue + (blendedHourlyRate * Math.sqrt(hours) * 1.6);
        return Math.round(Math.min(100, Math.max(4, predicted)));
    };

    let timeToPeakHours = null;
    if (blendedHourlyRate > 0.25 && baseScore < 98) {
        const est = Math.round((100 - baseScore) / blendedHourlyRate);
        if (est >= 1 && est <= 72) timeToPeakHours = est;
    }

    return {
        predictedScore6h: predict(6),
        predictedScore12h: predict(12),
        predictedScore24h: predict(24),
        timeToPeakHours
    };
}

module.exports = { predictScores };

function calculateMomentum(currentSnapshot, previousSnapshot) {
    if (!previousSnapshot) {
        return {
            velocityDelta: Number(currentSnapshot?.velocity || 0) * 0.25,
            accelerationDelta: Number(currentSnapshot?.acceleration || 0),
            engagementDelta: 0,
            influenceDelta: 0,
            rankDelta: 0,
            crossPlatformSpread: Number(currentSnapshot?.platformCount || 1) > 1 && Number(currentSnapshot?.velocity || 0) > 0
        };
    }

    // scoreHistory entries only store { score, timestamp, tier }; fall back cleanly when velocity/engagement are absent
    const scoreDelta = (currentSnapshot.score || 0) - (previousSnapshot.score || 0);
    const velocityDelta =
        previousSnapshot.velocity != null
            ? (currentSnapshot.velocity || 0) - previousSnapshot.velocity
            : Number((scoreDelta * 0.4).toFixed(3));
    const accelerationDelta =
        previousSnapshot.acceleration != null
            ? (currentSnapshot.acceleration || 0) - previousSnapshot.acceleration
            : Number((currentSnapshot.acceleration || 0).toFixed(3));

    const currentEng = currentSnapshot.totalEngagement || 0;
    const engagementDelta =
        previousSnapshot.totalEngagement != null ? currentEng - previousSnapshot.totalEngagement : 0;

    const currentInf = currentSnapshot.viralityScore || 0;
    const influenceDelta =
        previousSnapshot.viralityScore != null ? currentInf - previousSnapshot.viralityScore : 0;

    let rankDelta = 0;
    if (currentSnapshot.rank && previousSnapshot.rank) {
        rankDelta = previousSnapshot.rank - currentSnapshot.rank;
    }

    const currentPlatforms = currentSnapshot.platformCount || 1;
    const prevPlatforms = previousSnapshot.platformCount;
    const crossPlatformSpread =
        prevPlatforms != null ? currentPlatforms > prevPlatforms : currentPlatforms > 1 && (currentSnapshot.velocity || 0) > 0;

    return {
        velocityDelta,
        accelerationDelta,
        engagementDelta,
        influenceDelta,
        rankDelta,
        crossPlatformSpread
    };
}

module.exports = { calculateMomentum };

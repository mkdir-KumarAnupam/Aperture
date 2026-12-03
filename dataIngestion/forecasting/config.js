const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_WEIGHTS = {
    velocity: 0.25,
    acceleration: 0.20,
    burst: 0.15,
    engagementMomentum: 0.15,
    influenceMomentum: 0.10,
    rankMomentum: 0.10,
    crossPlatform: 0.05
};

const CALIBRATED_PATH = path.join(__dirname, 'calibrated-weights.json');

function loadCalibratedWeights() {
    try {
        if (fs.existsSync(CALIBRATED_PATH)) {
            const raw = JSON.parse(fs.readFileSync(CALIBRATED_PATH, 'utf8'));
            if (raw && raw.weights && typeof raw.weights === 'object') {
                return { ...DEFAULT_WEIGHTS, ...raw.weights };
            }
        }
    } catch {
        // Fallback safely to defaults
    }
    return { ...DEFAULT_WEIGHTS };
}

const FORECAST_CONFIG = {
    horizons: [1, 3, 6, 12, 24],
    defaultWeights: DEFAULT_WEIGHTS,
    weights: loadCalibratedWeights(),
    thresholds: {
        breakout: 80
    },
    minimumObservations: 2,
    historyRetention: 72 // Retain 72h of 1/hr downsampled snapshots
};

module.exports = FORECAST_CONFIG;
module.exports.loadCalibratedWeights = loadCalibratedWeights;
module.exports.CALIBRATED_PATH = CALIBRATED_PATH;

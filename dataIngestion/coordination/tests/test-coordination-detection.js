const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeScriptCopy,
  normalizeScriptFingerprint,
  computeScriptClusters,
  computeBurstScore,
  computeAccountAnomalies,
  scoreTrendCoordination,
} = require("../coordinationDetector");

describe("Coordination Detection Engine", () => {
  it("normalizes RT prefixes, URLs, mentions while preserving Indic scripts and rejecting trivial noise", () => {
    const a = normalizeScriptFingerprint("RT @someone: @stufflistings A. 960FPS #winvivoX500 #BornToCreate https://t.co/abc123");
    const b = normalizeScriptFingerprint("@other_user A. 960FPS #winvivoX500 #BornToCreate https://t.co/xyz789");
    assert.ok(a, "Giveaway answer copy should yield fingerprint");
    assert.equal(a, b, "URL and mention variations of identical template should share fingerprint");

    const hiA = normalizeScriptFingerprint("'महंगाई मैन' मोदी का कहर जारी है और कार लोन भी आम आदमी की पहुंच से बाहर हो गया है।");
    const hiB = normalizeScriptFingerprint("RT @handle123: 'महंगाई मैन' मोदी का कहर जारी है और कार लोन भी आम आदमी की पहुंच से बाहर हो गया है। https://t.co/111");
    assert.ok(hiA);
    assert.equal(hiA, hiB);

    const shortReply = normalizeScriptFingerprint("Nice #Trend");
    assert.equal(shortReply, null, "Short trivial replies must not produce a script fingerprint");

    const cleaned = normalizeScriptCopy("RT @bob: Hello &amp; welcome!   https://example.com");
    assert.equal(cleaned, "hello & welcome");
  });

  it("identifies giveaway contest clusters and political/PR toolkit scripts", () => {
    const giveawayEvents = Array.from({ length: 12 }, (_, i) => ({
      id: `g-${i}`,
      platform: "x",
      author_id: `auth-${i}`,
      handle: `contestuser_${1000 + i}`,
      content_text: `@stufflistings A. 960FPS #winvivoX500 #BornToCreate #vivoX500Series https://t.co/u${i}`,
    }));
    const organicNoise = Array.from({ length: 8 }, (_, i) => ({
      id: `o-${i}`,
      platform: "x",
      author_id: `org-${i}`,
      handle: `normaluser${i}`,
      content_text: `Just saw the camera sample #${i} in the store today, low light looks solid for portraits.`,
    }));

    const res = computeScriptClusters([...giveawayEvents, ...organicNoise]);
    assert.equal(res.clusterCount, 1);
    assert.equal(res.maxClusterAuthors, 12);
    assert.equal(res.dominantType, "giveaway_contest");
    assert.ok(res.score >= 60, `Expected high script score, got ${res.score}`);

    const toolkitEvents = Array.from({ length: 7 }, (_, i) => ({
      id: `t-${i}`,
      platform: "x",
      author_id: `it-${i}`,
      handle: `worker_${9000 + i}`,
      content_text:
        "'महंगाई मैन' मोदी का कहर जारी है और मध्यम वर्ग पर लगातार आर्थिक बोझ बढ़ता जा रहा है, बैंक दरें भी आम परिवारों की कमर तोड़ रही हैं।",
    }));
    const toolkitRes = computeScriptClusters([...toolkitEvents, ...organicNoise]);
    assert.equal(toolkitRes.dominantType, "toolkit_script");
    assert.equal(toolkitRes.maxClusterAuthors, 7);
    assert.ok(toolkitRes.score >= 30);
  });

  it("scores concentrated 5m/15m bursts across longer spans without false-flagging short scrapes", () => {
    const baseMs = Date.UTC(2026, 11, 5, 10, 0, 0);
    // Short 8-minute scrape of 15 breaking posts should not false-flag a burst
    const shortBreaking = Array.from({ length: 15 }, (_, i) => ({
      author_id: `sb-${i}`,
      published_at: new Date(baseMs + i * 30_000).toISOString(),
    }));
    const shortBurst = computeBurstScore(shortBreaking);
    assert.ok(shortBurst.score < 45, `Short breaking scrape burst should stay bounded (${shortBurst.score})`);

    // Concentrated dump: 18 distinct accounts within 4 minutes inside a 3-hour window
    const campaignEvents = [
      ...Array.from({ length: 6 }, (_, i) => ({
        author_id: `pre-${i}`,
        published_at: new Date(baseMs + i * 20 * 60_000).toISOString(),
      })),
      ...Array.from({ length: 18 }, (_, i) => ({
        author_id: `burst-${i}`,
        published_at: new Date(baseMs + 130 * 60_000 + i * 10_000).toISOString(),
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        author_id: `post-${i}`,
        published_at: new Date(baseMs + 170 * 60_000 + i * 5 * 60_000).toISOString(),
      })),
    ];
    const campBurst = computeBurstScore(campaignEvents);
    assert.ok(campBurst.peak5MinUniqueAuthors >= 15);
    assert.ok(campBurst.score >= 60, `Expected high burst score for synchronized dump, got ${campBurst.score}`);
  });

  it("evaluates account anomalies while tolerating normal baseline handles", () => {
    const now = Date.now();
    const suspiciousAuthors = Array.from({ length: 10 }, (_, i) => ({
      id: `sa-${i}`,
      platform: "x",
      handle: `promo_bot_${10000 + i}`,
      bio: "",
      follower_count: 8,
      verified: false,
      account_created_at: new Date(now - 10 * 86400_000).toISOString(),
    }));
    const spamEvents = suspiciousAuthors.flatMap((a) => [
      { author_id: a.id },
      { author_id: a.id },
      { author_id: a.id },
    ]);

    const anom = computeAccountAnomalies(suspiciousAuthors, spamEvents);
    assert.ok(anom.score >= 70, `Suspicious burner army should score high, got ${anom.score}`);
    assert.equal(anom.youngAccountRatePct, 100);

    const normalAuthors = Array.from({ length: 10 }, (_, i) => ({
      id: `na-${i}`,
      platform: "x",
      handle: i === 0 ? "arjun_1998" : `journalist_${i}`,
      bio: "Reporter covering policy and urban transit.",
      follower_count: 1400 + i * 200,
      verified: i < 2,
      account_created_at: new Date(now - 900 * 86400_000).toISOString(),
    }));
    const normalEvents = normalAuthors.map((a) => ({ author_id: a.id }));
    const clean = computeAccountAnomalies(normalAuthors, normalEvents);
    assert.ok(clean.score <= 15, `Organic author set should score low, got ${clean.score}`);
  });

  it("computes composite Coordination Score & protects tiny samples", () => {
    const push = scoreTrendCoordination({
      scriptStats: { score: 88, scriptSharePct: 54, maxClusterAuthors: 38, dominantType: "giveaway_contest" },
      burstStats: { score: 52 },
      crossTrendStats: { score: 40 },
      accountStats: { score: 46 },
      totalEvents: 60,
      totalAuthors: 45,
    });
    assert.equal(push.authenticityLabel, "Coordinated Push");
    assert.equal(push.campaignType, "giveaway_contest");
    assert.ok(push.coordinationScore >= 60);

    const organic = scoreTrendCoordination({
      scriptStats: { score: 0, scriptSharePct: 0, maxClusterAuthors: 0, dominantType: null },
      burstStats: { score: 12 },
      crossTrendStats: { score: 0 },
      accountStats: { score: 8 },
      totalEvents: 55,
      totalAuthors: 49,
    });
    assert.equal(organic.authenticityLabel, "Organic");
    assert.equal(organic.campaignType, "organic");
    assert.ok(organic.coordinationScore < 28);

    const tiny = scoreTrendCoordination({
      scriptStats: { score: 50, scriptSharePct: 50, maxClusterAuthors: 3, dominantType: "slogan_amplification" },
      burstStats: { score: 80 },
      crossTrendStats: { score: 0 },
      accountStats: { score: 60 },
      totalEvents: 4,
      totalAuthors: 3,
    });
    assert.equal(tiny.authenticityLabel, "Organic", "Tiny sample should not falsely trigger Mixed/Push");
  });

  it("ignores known platform moderator and utility bots in account anomaly evaluations", () => {
    const sysBots = [
      { id: "bot-1", platform: "reddit", handle: "AutoModerator", bio: "", follower_count: 1, verified: false },
      { id: "bot-2", platform: "reddit", handle: "@welcome-bot-neo", bio: "", follower_count: 2, verified: false },
    ];
    const events = [
      { author_id: "bot-1" },
      { author_id: "bot-1" },
      { author_id: "bot-1" },
      { author_id: "bot-2" },
      { author_id: "bot-2" },
    ];
    const res = computeAccountAnomalies(sysBots, events);
    assert.equal(res.score, 0);
    assert.equal(res.authorEvaluations.length, 0);
  });
});

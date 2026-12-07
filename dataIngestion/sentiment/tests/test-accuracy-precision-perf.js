/**
 * ============================================================================
 * ACCURACY, PRECISION & PERFORMANCE EVALUATION SUITE (Aperture Multi-Narrative)
 * ============================================================================
 *
 * Evaluates:
 *   Part A: Live JEV Classification Accuracy, Per-Class Precision/Recall/Macro-F1,
 *           Latency (p50/p95), Input Tokens, and Credit Cost on tests/data.json
 *           (using production buildBatchState + selectCandidatePoolForBatch + buildJevQuestions),
 *           plus paired A/B token savings vs legacy 2*N per-candidate questions.
 *   Part B: End-to-End Multi-Narrative Discovery & Post-to-Narrative Association
 *           Purity / Precision / Recall / Macro-F1 using processSentimentJob.
 *   Part C: Steady-Cycle Content-Overlap Cache Performance & Delta Precision
 *           (cold 50-post vs 96% overlap cache hit vs 80% overlap cache miss).
 *
 * Usage:
 *   node tests/test-accuracy-precision-perf.js            # 24 stratified cases + Part B + Part C
 *   node tests/test-accuracy-precision-perf.js --all      # all 100 cases in data.json + Part B + Part C
 *   node tests/test-accuracy-precision-perf.js --sample 12
 *   node tests/test-accuracy-precision-perf.js --skip-live
 */

import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { TypeSafeClient, choice, noul } from '@typesafe-ai/sdk';
import { TAXONOMY } from '../src/taxonomy.js';
import {
  buildBatchState,
  buildJevQuestions,
  selectCandidatePoolForBatch,
  processSentimentJob,
} from '../src/sentimentWorker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const args = process.argv.slice(2);
const runAll = args.includes('--all');
const skipLive = args.includes('--skip-live');
const sampleIdx = args.indexOf('--sample');
const sampleCount = runAll
  ? Infinity
  : sampleIdx >= 0 && args[sampleIdx + 1]
    ? Math.max(1, parseInt(args[sampleIdx + 1], 10))
    : 24;

const COST_PER_MILLION_INPUT_TOKENS = 0.042;
const COST_PER_INPUT_TOKEN = COST_PER_MILLION_INPUT_TOKENS / 1_000_000;

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

function round(val, digits = 3) {
  return Number((val || 0).toFixed(digits));
}

function computeMulticlassMetrics(yTrue, yPred, labels) {
  const perClass = {};
  let correct = 0;
  for (let i = 0; i < yTrue.length; i++) {
    if (yTrue[i] === yPred[i]) correct++;
  }

  let precisionSum = 0;
  let recallSum = 0;
  let f1Sum = 0;
  let activeClasses = 0;

  for (const label of labels) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < yTrue.length; i++) {
      if (yTrue[i] === label && yPred[i] === label) tp++;
      else if (yTrue[i] !== label && yPred[i] === label) fp++;
      else if (yTrue[i] === label && yPred[i] !== label) fn++;
    }
    const support = tp + fn;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = support > 0 ? tp / support : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    perClass[label] = {
      support,
      precision: round(precision),
      recall: round(recall),
      f1: round(f1),
    };
    if (support > 0 || tp + fp > 0) {
      precisionSum += precision;
      recallSum += recall;
      f1Sum += f1;
      activeClasses++;
    }
  }

  return {
    total: yTrue.length,
    accuracy: yTrue.length ? round(correct / yTrue.length) : 0,
    macroPrecision: activeClasses ? round(precisionSum / activeClasses) : 0,
    macroRecall: activeClasses ? round(recallSum / activeClasses) : 0,
    macroF1: activeClasses ? round(f1Sum / activeClasses) : 0,
    perClass,
  };
}

function selectStratifiedSample(cases, limit) {
  if (!Number.isFinite(limit) || limit >= cases.length) return cases;
  const byCategory = new Map();
  for (const c of cases) {
    if (!byCategory.has(c.category)) byCategory.set(c.category, []);
    byCategory.get(c.category).push(c);
  }
  const selected = [];
  const buckets = [...byCategory.values()];
  while (selected.length < limit && buckets.some((b) => b.length > 0)) {
    for (const bucket of buckets) {
      if (bucket.length > 0 && selected.length < limit) {
        selected.push(bucket.shift());
      }
    }
  }
  return selected;
}

function buildLegacyQuestionsForComparison(pool) {
  const narrativeOptions = { none_of_these: 'None of the provided narratives fit' };
  for (const p of pool) {
    if (p?.narrative_text) narrativeOptions[p.narrative_text] = p.narrative_text;
  }
  const questions = {
    narrative: choice(
      'Which narrative statement or topic is the dominant discussion focusing on or reacting to?',
      narrativeOptions
    ),
    sentiment: choice('Overall tone:', TAXONOMY.sentiment),
  };
  for (const p of pool) {
    questions[`relevance_${p.id}`] = noul(
      `Does the discussion meaningfully participate in this narrative: "${p.narrative_text}"?`
    );
    questions[`stance_${p.id}`] = choice(
      `Public stance toward the underlying subject, policy, or outcome in "${p.narrative_text}" (use "oppose" for criticism/complaints, "support" for praise/backing, "neutral" for straight news, "discussing" for balanced debate):`,
      TAXONOMY.stance
    );
  }
  for (const a of TAXONOMY.affect) {
    questions[`affect_${a}`] = noul(`Is there a tone of ${a}?`);
  }
  return questions;
}

function createEphemeralStore(initialPool = []) {
  const kv = new Map();
  const poolRows = [...initialPool];
  return {
    kv,
    cacheRedis: {
      get: async (k) => kv.get(k) ?? null,
      set: async (k, v) => {
        kv.set(k, v);
        return 'OK';
      },
      del: async (k) => (kv.delete(k) ? 1 : 0),
    },
    db: {
      query: async (sql, params = []) => {
        if (sql.includes('SELECT narratives') && sql.includes('FROM trend_narratives')) {
          return { rows: [{ narratives: poolRows }] };
        }
        if (sql.includes('INSERT INTO narratives')) {
          return { rows: [{ id: params[0] }] };
        }
        if (sql.includes('INSERT INTO trend_narratives')) {
          const parsed = JSON.parse(params[1]);
          if (!poolRows.some((r) => r.id === parsed.id)) poolRows.push(parsed);
          return { rows: [] };
        }
        return { rows: [] };
      },
    },
  };
}

// ============================================================================
// PART A: LIVE JEV ACCURACY, PRECISION, RECALL, F1 & TOKEN COST ON DATA.JSON
// ============================================================================
async function runPartABenchmark(jevClient) {
  console.log('\n=== PART A: Live JEV Classification Accuracy, Precision & Economics ===');
  const raw = fs.readFileSync(path.resolve(__dirname, 'data.json'), 'utf8');
  const allCases = JSON.parse(raw);
  const cases = selectStratifiedSample(allCases, sampleCount);
  console.log(`Evaluating ${cases.length}/${allCases.length} stratified test cases using optimized buildJevQuestions()...`);

  const yTrueSent = [];
  const yPredSent = [];
  const yTrueNarMatched = [];
  const yPredNarMatched = [];
  const latencies = [];
  const tokenCounts = [];
  let narrativeExactHits = 0;
  let stanceHits = 0;
  let stanceTotal = 0;
  let fallbackHits = 0;
  let affectScoreSum = 0;
  let questionCountSum = 0;

  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    const pool = selectCandidatePoolForBatch(tc.pool || [], tc.posts || []);
    const state = buildBatchState(tc.trend_label, tc.posts || []);
    const questions = buildJevQuestions(pool);
    questionCountSum += Object.keys(questions).length;

    const t0 = performance.now();
    const res = await jevClient.systemOne({ state, questions });
    const ms = performance.now() - t0;

    latencies.push(ms);
    tokenCounts.push(res.usage?.input_tokens || 0);

    const predSent = res.answers.sentiment?.choice || 'unknown';
    const predNarText = res.answers.narrative?.choice || null;
    const narConf = res.answers.narrative?.confidence ?? 0;
    const predRel = res.answers.narrative_relevance?.noul ?? 0.65;

    const matchedPoolItem =
      predNarText && predNarText !== 'none_of_these'
        ? pool.find((p) => p.narrative_text === predNarText)
        : null;
    const predStance =
      (matchedPoolItem ? res.answers[`stance_${matchedPoolItem.id}`]?.choice : null) ||
      res.answers.stance?.choice ||
      null;
    const predNarId = predNarText === 'none_of_these'
      ? 'none_of_these'
      : matchedPoolItem
        ? matchedPoolItem.id
        : 'unknown';

    const gt = tc.ground_truth;
    const isNoneExpected =
      gt.expected_narrative_id === 'none_of_these' ||
      gt.expected_narrative_id === 'null' ||
      gt.expected_narrative_id === null ||
      (tc.pool || []).length === 0;

    yTrueSent.push(gt.expected_sentiment);
    yPredSent.push(predSent);

    yTrueNarMatched.push(isNoneExpected ? 'none' : 'match');
    yPredNarMatched.push(predNarId === 'none_of_these' || predNarId === 'unknown' ? 'none' : 'match');

    const exactNarHit = isNoneExpected
      ? predNarId === 'none_of_these'
      : predNarId === gt.expected_narrative_id;
    if (exactNarHit) narrativeExactHits++;

    if (!isNoneExpected) {
      stanceTotal++;
      if (predStance === gt.expected_stance) stanceHits++;
    }

    const fallbackTriggered = narConf < 0.72 || predNarId === 'none_of_these' || predRel < 0.4 || pool.length === 0;
    if (fallbackTriggered === Boolean(gt.expected_fallback_triggered)) fallbackHits++;

    const expectedAffects = gt.expected_primary_affects || [];
    if (expectedAffects.length > 0) {
      let hit = 0;
      for (const a of expectedAffects) {
        if ((res.answers[`affect_${a}`]?.noul || 0) >= 0.35) hit++;
      }
      affectScoreSum += hit / expectedAffects.length;
    } else {
      affectScoreSum += 1;
    }

    process.stdout.write(`  [${i + 1}/${cases.length}] ${tc.test_id} (${round(ms, 0)}ms, ${res.usage?.input_tokens || 0} tok)\n`);
  }

  const sentimentMetrics = computeMulticlassMetrics(
    yTrueSent,
    yPredSent,
    ['positive', 'negative', 'neutral', 'mixed']
  );
  const narrativeGateMetrics = computeMulticlassMetrics(yTrueNarMatched, yPredNarMatched, ['match', 'none']);

  // Paired A/B token measurement on a 15-candidate pool against legacy 2*N questions
  const syntheticPool15 = Array.from({ length: 15 }, (_, idx) => ({
    id: `n-${idx}`,
    narrative_text: `Distinct audience narrative perspective ${idx} examining policy, market impact, and accountability.`,
    keywords: ['policy', 'market', `angle${idx}`],
  }));
  const abState = buildBatchState('eval_ab_benchmark', cases[0].posts || []);
  const legacyRes = await jevClient.systemOne({
    state: abState,
    questions: buildLegacyQuestionsForComparison(syntheticPool15),
  });
  const optRes = await jevClient.systemOne({
    state: abState,
    questions: buildJevQuestions(selectCandidatePoolForBatch(syntheticPool15, cases[0].posts || [])),
  });
  const legacyTok = legacyRes.usage?.input_tokens || 1;
  const optTok = optRes.usage?.input_tokens || 1;
  const abTokenSavingsPct = round(((legacyTok - optTok) / legacyTok) * 100, 1);

  const avgTokens = round(tokenCounts.reduce((a, b) => a + b, 0) / tokenCounts.length, 1);
  const totalCost = tokenCounts.reduce((a, b) => a + b * COST_PER_INPUT_TOKEN, 0);

  const summary = {
    casesEvaluated: cases.length,
    questionsPerCall: round(questionCountSum / cases.length, 1),
    sentimentAccuracy: sentimentMetrics.accuracy,
    sentimentMacroPrecision: sentimentMetrics.macroPrecision,
    sentimentMacroRecall: sentimentMetrics.macroRecall,
    sentimentMacroF1: sentimentMetrics.macroF1,
    narrativeExactAccuracy: round(narrativeExactHits / cases.length),
    narrativeMatchPrecision: narrativeGateMetrics.perClass.match.precision,
    narrativeMatchRecall: narrativeGateMetrics.perClass.match.recall,
    narrativeMatchF1: narrativeGateMetrics.perClass.match.f1,
    fallbackTriggerAccuracy: round(fallbackHits / cases.length),
    stanceAccuracy: stanceTotal ? round(stanceHits / stanceTotal) : 1,
    affectAlignment: round(affectScoreSum / cases.length),
    latencyAvgMs: round(latencies.reduce((a, b) => a + b, 0) / latencies.length, 1),
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    avgInputTokens: avgTokens,
    totalCostUSD: round(totalCost, 6),
    ab15PoolLegacyTokens: legacyTok,
    ab15PoolOptimizedTokens: optTok,
    ab15PoolTokenSavingsPct: abTokenSavingsPct,
  };

  console.table([summary]);
  console.log('Per-class sentiment metrics:');
  console.table(sentimentMetrics.perClass);
  return { summary, perClassSentiment: sentimentMetrics.perClass };
}

// ============================================================================
// PART B: MULTI-NARRATIVE DISCOVERY & ASSOCIATION PRECISION/RECALL/F1
// ============================================================================
async function runPartBMultiNarrative(jevClient) {
  console.log('\n=== PART B: Multi-Narrative Decomposition & Post Association Precision/F1 ===');

  const labeledPosts = [
    // Cluster A: Excellence / Record Innovation
    { postId: 'b-a1', platform: 'x', text: 'VertexCloud just shattered latency benchmarks on distributed inference, huge engineering milestone!', interactions: 420, trueCluster: 'praise' },
    { postId: 'b-a2', platform: 'reddit', text: 'Developers migrating to VertexCloud report 3x throughput and much lower p99 latency in production.', interactions: 310, trueCluster: 'praise' },
    { postId: 'b-a3', platform: 'x', text: 'Honestly VertexCloud deserves massive credit for open-sourcing its compiler stack and benchmarks.', interactions: 260, trueCluster: 'praise' },
    { postId: 'b-a4', platform: 'telegram', text: 'Release notes confirm record performance and zero-downtime cluster upgrades on VertexCloud v4.', interactions: 190, trueCluster: 'praise' },
    { postId: 'b-a5', platform: 'x', text: 'Tested VertexCloud v4 today — rock solid engineering and the fastest API response times we have measured.', interactions: 170, trueCluster: 'praise' },
    { postId: 'b-a6', platform: 'reddit', text: 'VertexCloud benchmarks look impressive: half the memory footprint with 2x batch throughput.', interactions: 150, trueCluster: 'praise' },
    { postId: 'b-a7', platform: 'x', text: 'Shoutout to the VertexCloud core infra team for pushing distributed runtime performance forward.', interactions: 140, trueCluster: 'praise' },
    { postId: 'b-a8', platform: 'telegram', text: 'Engineering deep-dive highlights VertexCloud compiler optimizations and faster cold starts.', interactions: 120, trueCluster: 'praise' },

    // Cluster B: Outage / Billing / Reliability backlash
    { postId: 'b-b1', platform: 'x', text: 'VertexCloud went down for 4 hours again during peak checkout traffic and overbilled enterprise quotas.', interactions: 480, trueCluster: 'outage_billing' },
    { postId: 'b-b2', platform: 'reddit', text: 'Our invoice tripled overnight because VertexCloud billing bug double-counted retries during the outage.', interactions: 390, trueCluster: 'outage_billing' },
    { postId: 'b-b3', platform: 'x', text: 'Status page stayed green while us-east VertexCloud nodes dropped 40% of requests. Terrible incident response.', interactions: 290, trueCluster: 'outage_billing' },
    { postId: 'b-b4', platform: 'telegram', text: 'Alert: multiple teams reporting VertexCloud outage, failed billing webhooks, and support ticket delays.', interactions: 240, trueCluster: 'outage_billing' },
    { postId: 'b-b5', platform: 'x', text: 'Still waiting on refunds from the VertexCloud billing incident last week. Completely unacceptable downtime.', interactions: 210, trueCluster: 'outage_billing' },
    { postId: 'b-b6', platform: 'reddit', text: 'Postmortem from VertexCloud dodged why failover failed and why customers got charged for failed requests.', interactions: 185, trueCluster: 'outage_billing' },
    { postId: 'b-b7', platform: 'x', text: 'Yet another VertexCloud outage and surprise invoice spike. Looking for reliable alternatives now.', interactions: 165, trueCluster: 'outage_billing' },

    // Cluster C: Antitrust / Regulatory Scrutiny
    { postId: 'b-c1', platform: 'x', text: 'EU competition regulators opened a formal antitrust inquiry into VertexCloud exclusive lock-in contracts.', interactions: 450, trueCluster: 'antitrust' },
    { postId: 'b-c2', platform: 'reddit', text: 'Lawmakers are questioning VertexCloud monopoly pricing and bundling practices before the judiciary committee.', interactions: 330, trueCluster: 'antitrust' },
    { postId: 'b-c3', platform: 'x', text: 'FTC subpoena confirms federal antitrust scrutiny over VertexCloud data egress fees and exclusivity clauses.', interactions: 275, trueCluster: 'antitrust' },
    { postId: 'b-c4', platform: 'telegram', text: 'Regulatory brief: EU and DOJ reviewing VertexCloud acquisition for anti-competitive cloud lock-in.', interactions: 220, trueCluster: 'antitrust' },
    { postId: 'b-c5', platform: 'x', text: 'Antitrust experts say VertexCloud faces steep fines if egress barriers violate interoperability rules.', interactions: 180, trueCluster: 'antitrust' },
    { postId: 'b-c6', platform: 'reddit', text: 'Senate antitrust subcommittee hearing focuses squarely on VertexCloud contract lock-in and regulator warnings.', interactions: 155, trueCluster: 'antitrust' },
    { postId: 'b-c7', platform: 'x', text: 'Compliance lawyers expect forced licensing remedies after today VertexCloud regulatory filing.', interactions: 130, trueCluster: 'antitrust' },
  ];

  const store = createEphemeralStore([]);
  const t0 = performance.now();
  const res = await processSentimentJob(
    {
      id: 'eval-multi-narrative',
      data: {
        trend_label: 'eval_vertexcloud_launch',
        posts: labeledPosts.map(({ trueCluster, ...rest }) => rest),
      },
    },
    { cacheRedis: store.cacheRedis, db: store.db, jevClient, bypassCache: true }
  );
  const latencyMs = round(performance.now() - t0, 1);

  const groundTruthByPost = new Map(labeledPosts.map((p) => [p.postId, p.trueCluster]));
  const predAssoc = res.eventAssociations || [];

  // Map each discovered narrative ID to its majority ground-truth cluster (cluster purity evaluation)
  const countsByNar = new Map();
  for (const a of predAssoc) {
    const gtCluster = groundTruthByPost.get(a.postId);
    if (!gtCluster) continue;
    if (!countsByNar.has(a.narrativeId)) countsByNar.set(a.narrativeId, {});
    const bucket = countsByNar.get(a.narrativeId);
    bucket[gtCluster] = (bucket[gtCluster] || 0) + 1;
  }

  const narToCluster = new Map();
  let purityCorrect = 0;
  for (const [narId, counts] of countsByNar.entries()) {
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    narToCluster.set(narId, sorted[0][0]);
    purityCorrect += sorted[0][1];
  }

  const yTrue = [];
  const yPred = [];
  const assocMap = new Map(predAssoc.map((a) => [a.postId, narToCluster.get(a.narrativeId) || 'unassigned']));
  for (const p of labeledPosts) {
    yTrue.push(p.trueCluster);
    yPred.push(assocMap.get(p.postId) || 'unassigned');
  }

  const clusterMetrics = computeMulticlassMetrics(yTrue, yPred, ['praise', 'outage_billing', 'antitrust']);
  const purity = predAssoc.length ? round(purityCorrect / predAssoc.length) : 0;
  const distinctClustersRepresented = new Set(narToCluster.values()).size;

  const metrics = {
    narrativesDiscovered: res.narratives?.length || 0,
    distinctAnglesMatched: distinctClustersRepresented,
    eventsLinked: `${predAssoc.length}/${labeledPosts.length}`,
    clusterPurity: purity,
    associationAccuracy: clusterMetrics.accuracy,
    associationMacroPrecision: clusterMetrics.macroPrecision,
    associationMacroRecall: clusterMetrics.macroRecall,
    associationMacroF1: clusterMetrics.macroF1,
    jevCalls: res.meta?.jevCalls ?? null,
    llmCalls: res.meta?.llmCalls ?? null,
    latencyMs,
  };

  console.table([metrics]);
  for (const n of res.narratives || []) {
    console.log(`  - [${n.sentimentResult}] ${n.title} (events=${n.relevantEventCount}, dominant_cluster=${narToCluster.get(n.id) || 'none'})`);
  }
  return { metrics, perCluster: clusterMetrics.perClass };
}

// ============================================================================
// PART C: BATCH EFFICIENCY, CACHE HIT LATENCY & DELTA ASSOCIATION TEST
// ============================================================================
async function runPartCCachePerformance(mockOnly = false, liveJevClient = null) {
  console.log('\n=== PART C: Batching, Content-Overlap Cache & Delta Performance ===');

  const pool = Array.from({ length: 24 }, (_, i) => ({
    id: `nar-${i}`,
    title: `Perspective ${i}`,
    narrative_text: `Narrative ${i} covering domain_${i} performance, economics, and adoption.`,
    keywords: [`domain_${i}`, 'economics', 'adoption'],
  }));
  const store = createEphemeralStore(pool);

  let mockCalls = 0;
  let seenQuestionCounts = [];
  const instrumentedClient = {
    systemOne: async (req) => {
      mockCalls++;
      seenQuestionCounts.push(Object.keys(req.questions || {}).length);
      if (!mockOnly && liveJevClient && mockCalls <= 2) {
        return await liveJevClient.systemOne(req);
      }
      return {
        answers: {
          narrative: { choice: pool[0].narrative_text, confidence: 0.9 },
          narrative_relevance: { noul: 0.85 },
          stance: { choice: 'discussing', confidence: 0.86 },
          sentiment: {
            choice: 'mixed',
            confidence: 0.82,
            probabilities: { positive: 0.35, negative: 0.25, neutral: 0.1, mixed: 0.3 },
          },
          affect_anger: { noul: 0.15 },
          affect_fear: { noul: 0.1 },
          affect_joy: { noul: 0.45 },
          affect_sadness: { noul: 0.05 },
          affect_anxiety: { noul: 0.2 },
          affect_excitement: { noul: 0.5 },
          affect_outrage: { noul: 0.1 },
          affect_hope: { noul: 0.4 },
        },
      };
    },
  };

  const makePosts = (start, count) =>
    Array.from({ length: count }, (_, i) => ({
      postId: `perf-${start + i}`,
      platform: i % 3 === 0 ? 'x' : i % 3 === 1 ? 'reddit' : 'telegram',
      text: `Discussion post on domain_${i % 4} economics and adoption metric #${start + i}`,
      interactions: 200 - i,
    }));

  const t1 = performance.now();
  const cold = await processSentimentJob(
    { id: 'c1', data: { trend_label: 'perf_eval_trend', posts: makePosts(0, 50), pool, pool_is_full: false } },
    { cacheRedis: store.cacheRedis, db: store.db, jevClient: instrumentedClient }
  );
  const coldMs = round(performance.now() - t1, 2);

  const t2 = performance.now();
  const warm = await processSentimentJob(
    {
      id: 'c2',
      data: {
        trend_label: 'perf_eval_trend',
        posts: [...makePosts(0, 48), ...makePosts(50, 2)],
        pool,
        pool_is_full: false,
      },
    },
    { cacheRedis: store.cacheRedis, db: store.db, jevClient: instrumentedClient }
  );
  const warmMs = round(performance.now() - t2, 2);

  const t3 = performance.now();
  const shifted = await processSentimentJob(
    {
      id: 'c3',
      data: {
        trend_label: 'perf_eval_trend',
        posts: [...makePosts(0, 40), ...makePosts(100, 10)],
        pool,
        pool_is_full: false,
      },
    },
    { cacheRedis: store.cacheRedis, db: store.db, jevClient: instrumentedClient }
  );
  const shiftedMs = round(performance.now() - t3, 2);

  assert.equal(cold.meta.jevCalls, 2, '50 posts must split into exactly 2 JEV calls');
  assert.ok(seenQuestionCounts[0] <= 16, `buildJevQuestions must stay bounded <= 16 questions (got ${seenQuestionCounts[0]})`);
  assert.equal(warm.meta.cacheHit, true, '96% overlap must hit sentiment cache');
  assert.equal(warm.meta.jevCalls, 0, 'cache hit must issue 0 JEV calls');
  assert.equal(warm.eventAssociations.length, 50, 'cache hit must still associate both delta posts');
  assert.equal(shifted.meta.cacheHit, false, '80% overlap must bypass cache and re-score');
  assert.equal(shifted.meta.jevCalls, 2, 'shifted run must run 2 JEV calls');

  const perfSummary = {
    coldJevCalls: cold.meta.jevCalls,
    coldLatencyMs: coldMs,
    questionsPerCall: seenQuestionCounts[0],
    warmCacheHit: warm.meta.cacheHit,
    warmOverlap: warm.meta.cacheOverlap,
    warmJevCalls: warm.meta.jevCalls,
    warmLatencyMs: warmMs,
    warmDeltaAssocs: warm.eventAssociations.length,
    speedupFactor: warmMs > 0 ? `${round(coldMs / warmMs, 1)}x` : 'N/A',
    shiftedCacheHit: shifted.meta.cacheHit,
    shiftedJevCalls: shifted.meta.jevCalls,
    shiftedLatencyMs: shiftedMs,
  };
  console.table([perfSummary]);
  return perfSummary;
}

// ============================================================================
// PART D: HYBRID GEMINI DECISION OFFLOAD, SPAM FILTERING & JEV FAILOVER
// ============================================================================
async function runPartDHybridGeminiDecision() {
  console.log('\n=== PART D: Hybrid Gemini Decision Offload, Spam Filtering & JEV Failover ===');

  const store = createEphemeralStore([]);
  const postsWithSpam = [
    { postId: 'd-a1', platform: 'x', text: 'VertexCloud v4 shattered distributed inference latency benchmarks, huge engineering win!', interactions: 420 },
    { postId: 'd-a2', platform: 'reddit', text: 'Engineers report 3x throughput and half memory footprint after migrating to VertexCloud.', interactions: 310 },
    { postId: 'd-a3', platform: 'telegram', text: 'Benchmarks show VertexCloud compiler optimizations cutting p99 latency in half.', interactions: 190 },
    { postId: 'd-b1', platform: 'x', text: 'VertexCloud went down 4 hours during peak checkout and double-billed our invoice!', interactions: 480 },
    { postId: 'd-b2', platform: 'reddit', text: 'Our bill tripled because VertexCloud billing retries charged for failed outage requests.', interactions: 390 },
    { postId: 'd-b3', platform: 'telegram', text: 'Alert: major VertexCloud outage and broken billing webhooks hitting enterprise teams.', interactions: 240 },
    { postId: 'd-c1', platform: 'x', text: 'EU antitrust regulators launched a formal inquiry into VertexCloud exclusive lock-in contracts.', interactions: 450 },
    { postId: 'd-c2', platform: 'reddit', text: 'FTC subpoena probes VertexCloud monopoly egress fees and unfair bundling practices.', interactions: 330 },
    { postId: 'd-c3', platform: 'telegram', text: 'DOJ and EU reviewing VertexCloud acquisition for anti-competitive cloud lock-in.', interactions: 220 },
    { postId: 'd-spam1', platform: 'x', text: 'FREE 10000 CRYPTO FOLLOWERS CLICK LINK NOW bit.ly/xyz #VertexCloud', interactions: 2 },
    { postId: 'd-spam2', platform: 'reddit', text: 'Here is my grandmother creamy butter chicken masala recipe with garlic naan #VertexCloud', interactions: 5 },
  ];

  const t0 = performance.now();
  const hybridRes = await processSentimentJob(
    { id: 'eval-hybrid-gemini', data: { trend_label: 'VertexCloud', posts: postsWithSpam } },
    { cacheRedis: store.cacheRedis, db: store.db, bypassCache: true }
  );
  const hybridMs = round(performance.now() - t0, 1);

  const spamLeaked = (hybridRes.eventAssociations || []).filter((a) => String(a.postId).startsWith('d-spam')).length;
  assert.equal(hybridRes.meta.jevCalls, 0, 'Hybrid run must offload JEV calls to gemini-decision-1 (jevCalls=0)');
  assert.ok(hybridRes.meta.geminiDecisionCalls >= 2, 'Hybrid run must use gemini-decision-1 for batch + per-post pass');
  assert.equal(hybridRes.meta.postRefined, true, 'Hybrid run must enable per-post refinement');
  assert.ok(hybridRes.meta.spamFiltered >= 2, `Expected >= 2 spam posts filtered, got ${hybridRes.meta.spamFiltered}`);
  assert.equal(spamLeaked, 0, 'Spam posts must not enter narrative eventAssociations');

  // Verify automatic failover when Gemini Decision keys hit cooling/429
  store.kv.set('cooling:decision:0', '1');
  let failoverJevCalls = 0;
  const failoverJev = {
    systemOne: async () => {
      failoverJevCalls++;
      return {
        answers: {
          narrative: { choice: hybridRes.narratives?.[0]?.description || 'none_of_these', confidence: 0.9 },
          narrative_relevance: { noul: 0.85 },
          stance: { choice: 'discussing', confidence: 0.82 },
          sentiment: { choice: 'mixed', confidence: 0.8, probabilities: { positive: 0.3, negative: 0.3, neutral: 0.1, mixed: 0.3 } },
          affect_anger: { noul: 0.2 }, affect_fear: { noul: 0.1 }, affect_joy: { noul: 0.4 }, affect_sadness: { noul: 0.1 },
          affect_anxiety: { noul: 0.2 }, affect_excitement: { noul: 0.4 }, affect_outrage: { noul: 0.1 }, affect_hope: { noul: 0.3 },
        },
      };
    },
  };
  const failoverRes = await processSentimentJob(
    { id: 'eval-hybrid-failover', data: { trend_label: 'VertexCloud', posts: postsWithSpam.slice(0, 6) } },
    { cacheRedis: store.cacheRedis, db: store.db, jevClient: failoverJev, bypassCache: true }
  );
  assert.ok(failoverJevCalls >= 1 && failoverRes.meta.jevCalls >= 1, 'Cooling keys must fail over cleanly to JEV');

  const summary = {
    model: hybridRes.meta.model,
    jevCallsOffloaded: hybridRes.meta.jevCalls,
    geminiDecisionCalls: hybridRes.meta.geminiDecisionCalls,
    narrativesDiscovered: hybridRes.narratives?.length || 0,
    spamFiltered: hybridRes.meta.spamFiltered,
    spamLeaked,
    cleanEventsLinked: hybridRes.eventAssociations?.length || 0,
    hybridLatencyMs: hybridMs,
    failoverToJevCalls: failoverRes.meta.jevCalls,
  };
  console.table([summary]);
  return summary;
}

async function main() {
  const liveClient = skipLive ? null : new TypeSafeClient({ timeout: 30000, maxRetries: 1 });
  const report = {
    timestamp: new Date().toISOString(),
    mode: skipLive ? 'offline-perf-only' : 'live-jev-and-llm',
  };

  if (!skipLive) {
    report.partA = await runPartABenchmark(liveClient);
    report.partB = await runPartBMultiNarrative(liveClient);
    report.partD = await runPartDHybridGeminiDecision();

    // Enforce minimum accuracy & quality assertions on live pipeline
    assert.ok(
      report.partA.summary.sentimentAccuracy >= 0.75,
      `Expected sentimentAccuracy >= 0.75, got ${report.partA.summary.sentimentAccuracy}`
    );
    assert.ok(
      report.partB.metrics.narrativesDiscovered >= 2,
      `Expected >= 2 discovered narratives, got ${report.partB.metrics.narrativesDiscovered}`
    );
    assert.ok(
      report.partB.metrics.clusterPurity >= 0.7,
      `Expected multi-narrative cluster purity >= 0.70, got ${report.partB.metrics.clusterPurity}`
    );
  } else {
    console.log('\n[Skip-Live] Running Part C offline cache/batching performance verification only.');
  }

  report.partC = await runPartCCachePerformance(skipLive, null);

  const outDir = path.resolve(__dirname, '../testresults');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'eval-summary.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved evaluation report to ${outPath}`);
  console.log('✅ ALL ACCURACY, PRECISION & PERFORMANCE GATES PASSED!');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Evaluation suite failed:', err);
  process.exit(1);
});

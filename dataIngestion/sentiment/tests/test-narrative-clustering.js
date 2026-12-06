import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNarrativeEmbeddingText,
  computeContentHash,
  toPgVectorLiteral,
  parsePgVectorLiteral,
  cosineSimilarity,
  computeCentroidFromSum,
  mergeKeywordLists,
  computeKeywordOverlap,
  normalizeNarrativeStemTokens,
  computeStemSimilarity,
} from '../src/narrativeClusterer.js';

test('buildNarrativeEmbeddingText formats title, description, and keywords cleanly', () => {
  const txt = buildNarrativeEmbeddingText({
    title: 'Dense Fog Disrupts Rail and Flight Schedules',
    description: 'Zero visibility in North India caused train delays and IndiGo cancellations.',
    keywords: ['fog', 'IndiGo', 'trains', ''],
  });
  assert.match(txt, /Title: Dense Fog Disrupts Rail and Flight Schedules/);
  assert.match(txt, /Narrative: Zero visibility in North India/);
  assert.match(txt, /Keywords: fog, IndiGo, trains/);
});

test('contentHash is deterministic for identical narrative inputs', () => {
  const a = computeContentHash('Title: A\nNarrative: B');
  const b = computeContentHash('Title: A\nNarrative: B');
  const c = computeContentHash('Title: A\nNarrative: C');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 32);
});

test('vector round-trip and cosine similarity behave accurately', () => {
  const v1 = [1, 0, 0];
  const v2 = [0, 1, 0];
  const v3 = [0.6, 0.8, 0];

  assert.equal(Math.round(cosineSimilarity(v1, v1) * 1000) / 1000, 1);
  assert.equal(cosineSimilarity(v1, v2), 0);
  assert.equal(Math.round(cosineSimilarity(v1, v3) * 1000) / 1000, 0.6);

  const lit = toPgVectorLiteral(v3);
  const parsed = parsePgVectorLiteral(lit);
  assert.equal(parsed.length, 3);
  assert.ok(Math.abs(parsed[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(parsed[1] - 0.8) < 1e-6);
});

test('computeCentroidFromSum produces unit-length normalized centroid', () => {
  const sum = [3, 4, 0];
  const centroid = computeCentroidFromSum(sum);
  assert.ok(Math.abs(centroid[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(centroid[1] - 0.8) < 1e-6);
  const norm = Math.sqrt(centroid.reduce((acc, x) => acc + x * x, 0));
  assert.ok(Math.abs(norm - 1) < 1e-6);
});

test('mergeKeywordLists deduplicates case-insensitively and preserves cap', () => {
  const merged = mergeKeywordLists(
    ['Fog', 'Delhi', 'Aviation'],
    ['fog', 'IndiGo', 'Flights', 'Airport', 'Delay', 'Weather', 'Winter', 'Runway', 'Rail', 'Metro', 'Extra'],
  );
  assert.equal(merged.length, 12);
  assert.equal(merged.filter((k) => k.toLowerCase() === 'fog').length, 1);
});

test('computeKeywordOverlap scores shared fraction symmetrically', () => {
  assert.equal(computeKeywordOverlap(['Fog', 'Delhi'], ['fog', 'Amritsar']), 0.5);
  assert.equal(computeKeywordOverlap([], ['fog']), 0);
  assert.equal(computeKeywordOverlap(['A', 'B'], ['b', 'a']), 1);
});

test('computeStemSimilarity groups near-identical filler/qualifier variants cleanly', () => {
  assert.deepEqual(normalizeNarrativeStemTokens('Concentrated bot spam'), ['bot', 'spam']);
  assert.ok(computeStemSimilarity('Bot spam', 'Concentrated bot spam') >= 0.99);
  assert.ok(computeStemSimilarity('Hashtag Spam and Trends', 'Hashtag Spam and Tagging') >= 0.65);
  assert.ok(computeStemSimilarity('Delimitation Bill Debates', 'UEFA Champions League Final') < 0.2);
});

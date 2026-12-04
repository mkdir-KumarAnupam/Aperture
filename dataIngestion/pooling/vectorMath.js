"use strict";

const crypto = require("node:crypto");

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "have", "has", "had", "been", "will", "would", "could", "should", "into",
  "over", "under", "about", "their", "there", "these", "those", "which",
  "while", "where", "when", "what", "who", "whom", "whose", "how", "why",
  "also", "more", "most", "some", "many", "such", "other", "than", "then",
  "only", "very", "just", "after", "before", "during", "between", "across",
  "through", "against", "among", "around", "being", "amid", "following",
  "users", "social", "media", "posts", "post", "discussion", "discussions",
  "discussing", "react", "reacting", "reactions", "sharing", "shared",
  "express", "expressing", "highlight", "highlighting", "topic", "narrative",
  "narratives", "general", "various", "people", "netizens", "online",
]);

/**
 * Normalizes text safely across Latin, Devanagari, Hangul, Tamil, etc.
 */
function normalizeTextUnicode(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Builds canonical text used for embedding & hashing from a narrative row.
 */
function buildNarrativeEmbeddingText(narrative) {
  const title = normalizeTextUnicode(narrative?.title);
  const description = normalizeTextUnicode(
    narrative?.description ?? narrative?.narrative_text ?? ""
  );
  const rawKeywords = Array.isArray(narrative?.keywords) ? narrative.keywords : [];
  const keywords = rawKeywords
    .map((k) => normalizeTextUnicode(k))
    .filter(Boolean)
    .slice(0, 12);

  const parts = [];
  if (title && title.toLowerCase() !== description.toLowerCase()) {
    parts.push(title);
  }
  if (description) {
    parts.push(description);
  }
  if (keywords.length > 0) {
    parts.push(`Keywords: ${keywords.join(", ")}`);
  }
  return parts.join("\n").trim();
}

function computeContentHash(text) {
  return crypto
    .createHash("sha256")
    .update(normalizeTextUnicode(text), "utf8")
    .digest("hex");
}

function l2Normalize(vec) {
  if (!Array.isArray(vec) || vec.length === 0) {
    throw new Error("Embedding vector must be a non-empty array.");
  }
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const val = Number(vec[i]);
    if (!Number.isFinite(val)) {
      throw new Error(`Embedding contains non-finite value at index ${i}.`);
    }
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (!(norm > 1e-12)) {
    throw new Error("Embedding vector has zero norm and cannot be normalized.");
  }
  const out = new Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = Number(vec[i]) / norm;
  }
  return out;
}

function cosineSimilarity(a, b, assumeNormalized = true) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    throw new Error(
      `Vector dimension mismatch in cosineSimilarity (${a?.length} vs ${b?.length}).`
    );
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Number(a[i]);
    const vb = Number(b[i]);
    dot += va * vb;
    if (!assumeNormalized) {
      normA += va * va;
      normB += vb * vb;
    }
  }
  const denom = assumeNormalized ? 1 : Math.sqrt(normA) * Math.sqrt(normB);
  if (!(denom > 1e-12)) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

function addVectors(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    throw new Error(`Vector dimension mismatch in addVectors (${a?.length} vs ${b?.length}).`);
  }
  const out = new Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = Number(a[i]) + Number(b[i]);
  }
  return out;
}

function sumVectors(vectors) {
  if (!Array.isArray(vectors) || vectors.length === 0) {
    throw new Error("Cannot sum an empty vector list.");
  }
  const dim = vectors[0].length;
  const acc = new Array(dim).fill(0);
  for (const vec of vectors) {
    if (!Array.isArray(vec) || vec.length !== dim) {
      throw new Error(`Inconsistent vector dimensions in sumVectors (${vec?.length} vs ${dim}).`);
    }
    for (let i = 0; i < dim; i++) {
      acc[i] += Number(vec[i]);
    }
  }
  return acc;
}

function toPgVector(vec) {
  if (!Array.isArray(vec) || vec.length === 0) {
    throw new Error("Cannot serialize empty vector for pgvector.");
  }
  return `[${vec.map((v) => Number(v).toFixed(8)).join(",")}]`;
}

function parsePgVector(raw) {
  if (Array.isArray(raw)) {
    return raw.map(Number);
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((part) => Number(part));
}

/**
 * Unicode-aware tokenizer across scripts (Latin, Devanagari, Hangul, etc.).
 */
function tokenizeUnicode(text) {
  const normalized = normalizeTextUnicode(text).toLowerCase();
  const matches = normalized.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return matches.filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

function computeTokenJaccard(tokensA, tokensB) {
  const setA = tokensA instanceof Set ? tokensA : new Set(tokensA || []);
  const setB = tokensB instanceof Set ? tokensB : new Set(tokensB || []);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

module.exports = {
  STOP_WORDS,
  normalizeTextUnicode,
  buildNarrativeEmbeddingText,
  computeContentHash,
  l2Normalize,
  cosineSimilarity,
  addVectors,
  sumVectors,
  toPgVector,
  parsePgVector,
  tokenizeUnicode,
  computeTokenJaccard,
};

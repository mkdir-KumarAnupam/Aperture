"use strict";

const { GoogleGenAI } = require("@google/genai");
const { getGeminiTextKeys } = require("../geminiClient");
const { POOLING_CONFIG } = require("./config");
const {
  buildNarrativeEmbeddingText,
  computeContentHash,
  l2Normalize,
} = require("./vectorMath");

const clientPool = new Map();
let keyCursor = 0;

function getGenAIClient(apiKey) {
  if (!clientPool.has(apiKey)) {
    clientPool.set(apiKey, new GoogleGenAI({ vertexai: false, apiKey }));
  }
  return clientPool.get(apiKey);
}

function parseErrorStatus(err) {
  const explicit = Number(err?.status || err?.code || err?.response?.status || 0);
  if (explicit >= 400 && explicit < 600) return explicit;
  const msg = String(err?.message || err || "");
  if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg)) return 429;
  if (/\b503\b|UNAVAILABLE/i.test(msg)) return 503;
  if (/\b403\b|PERMISSION_DENIED/i.test(msg)) return 403;
  if (/\b401\b|UNAUTHENTICATED|API_KEY_INVALID/i.test(msg)) return 401;
  return 0;
}

function parseCooldownSeconds(err, status) {
  if (status === 401 || status === 403) return 300;
  if (status === 503) return 20;
  const msg = String(err?.message || "");
  const match = msg.match(/retry(?:Delay| in)?["':\s]+(\d+(?:\.\d+)?)s/i);
  if (match) {
    return Math.min(300, Math.max(15, Math.ceil(Number(match[1])) + 2));
  }
  return 65;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class EmbeddingService {
  /**
   * @param {object} [opts]
   * @param {string} [opts.model]
   * @param {string} [opts.version]
   * @param {string} [opts.taskType]
   * @param {number} [opts.dimensions]
   * @param {number} [opts.batchSize]
   * @param {object|null} [opts.redis]
   * @param {function} [opts.embedBatchFn] - Optional override for deterministic unit tests: (texts, opts) => number[][]
   * @param {function} [opts.getKeysFn]
   */
  constructor(opts = {}) {
    this.model = opts.model || POOLING_CONFIG.embeddingModel;
    this.version = opts.version || POOLING_CONFIG.embeddingVersion;
    this.taskType = opts.taskType || POOLING_CONFIG.embeddingTaskType;
    this.dimensions = opts.dimensions || POOLING_CONFIG.embeddingDim;
    this.batchSize = opts.batchSize || POOLING_CONFIG.embeddingBatchSize;
    this.timeoutMs = opts.timeoutMs || POOLING_CONFIG.embeddingTimeoutMs;
    this.redis = opts.redis || null;
    this.embedBatchFn = opts.embedBatchFn || null;
    this.getKeysFn = opts.getKeysFn || getGeminiTextKeys;
  }

  getModelMetadata() {
    return {
      embeddingModel: this.model,
      embeddingVersion: this.version,
      dimensions: this.dimensions,
    };
  }

  async _isKeyCooling(model, idx) {
    if (!this.redis || this.redis.status !== "ready") return false;
    try {
      const coolKey = `cooling:gemini:embed:${String(model).replace(/[^a-z0-9._-]/gi, "_")}:${idx}`;
      return Boolean(await this.redis.get(coolKey));
    } catch {
      return false;
    }
  }

  async _setKeyCooling(model, idx, ttlSec) {
    if (!this.redis || this.redis.status !== "ready") return;
    try {
      const coolKey = `cooling:gemini:embed:${String(model).replace(/[^a-z0-9._-]/gi, "_")}:${idx}`;
      await this.redis.set(coolKey, "1", "EX", ttlSec);
    } catch {
      // non-fatal cooldown write
    }
  }

  async _embedTextsChunkGemini(texts) {
    const keys = this.getKeysFn();
    if (!Array.isArray(keys) || keys.length === 0) {
      throw new Error("No Gemini API keys configured in LLM_API_KEYS/GEMINI_API_KEYS.");
    }

    const startOffset = keyCursor++ % keys.length;
    let lastError = null;

    for (let step = 0; step < keys.length; step++) {
      const idx = (startOffset + step) % keys.length;
      if (await this._isKeyCooling(this.model, idx)) {
        continue;
      }

      const ai = getGenAIClient(keys[idx]);
      for (let attempt = 0; attempt < 3; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("gemini_embed_timeout")), this.timeoutMs);
        try {
          const response = await ai.models.embedContent({
            model: this.model,
            contents: texts,
            config: {
              taskType: this.taskType,
              outputDimensionality: this.dimensions,
              abortSignal: controller.signal,
            },
          });

          const rawEmbeddings = response?.embeddings;
          if (!Array.isArray(rawEmbeddings) || rawEmbeddings.length !== texts.length) {
            throw new Error(
              `Gemini embedContent returned ${rawEmbeddings?.length ?? 0} embeddings for ${texts.length} inputs.`
            );
          }

          return rawEmbeddings.map((entry, pos) => {
            const values = entry?.values;
            if (!Array.isArray(values) || values.length !== this.dimensions) {
              throw new Error(
                `Embedding dimension mismatch at index ${pos}: expected ${this.dimensions}, got ${values?.length ?? 0}.`
              );
            }
            return l2Normalize(values);
          });
        } catch (err) {
          lastError = err;
          const status = parseErrorStatus(err);
          if (status === 429 || status === 401 || status === 403) {
            await this._setKeyCooling(this.model, idx, parseCooldownSeconds(err, status));
            break; // Rotate to next API key immediately
          }
          const transient = status >= 500 || status === 0 || err?.name === "AbortError";
          if (!transient || attempt === 2) {
            if (status === 503) {
              await this._setKeyCooling(this.model, idx, 20);
            }
            break;
          }
          await sleep(400 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
        } finally {
          clearTimeout(timer);
        }
      }
    }

    throw lastError || new Error("All Gemini embedding keys failed or are cooling.");
  }

  /**
   * Generates L2-normalized embeddings for a batch of text strings.
   * @param {string[]} texts
   * @returns {Promise<number[][]>}
   */
  async embedTexts(texts) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    const results = [];

    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      const chunk = texts.slice(offset, offset + this.batchSize);
      let vectors;
      if (this.embedBatchFn) {
        const raw = await this.embedBatchFn(chunk, this.getModelMetadata());
        if (!Array.isArray(raw) || raw.length !== chunk.length) {
          throw new Error(`Injected embedBatchFn returned ${raw?.length} vectors for ${chunk.length} inputs.`);
        }
        vectors = raw.map((v, i) => {
          if (!Array.isArray(v) || v.length !== this.dimensions) {
            throw new Error(
              `Injected embedBatchFn dimension mismatch at ${i}: expected ${this.dimensions}, got ${v?.length}.`
            );
          }
          return l2Normalize(v);
        });
      } else {
        vectors = await this._embedTextsChunkGemini(chunk);
      }
      results.push(...vectors);
    }

    return results;
  }

  /**
   * Generates normalized embeddings and metadata for narrative records.
   * @param {Array<{id: string, title?: string, description?: string, keywords?: string[]}>} narratives
   */
  async embedNarratives(narratives) {
    if (!Array.isArray(narratives) || narratives.length === 0) return [];
    const prepared = narratives.map((nar) => {
      const text = buildNarrativeEmbeddingText(nar);
      if (!text) {
        throw new Error(`Narrative '${nar?.id}' has empty embedding text.`);
      }
      return {
        narrativeId: nar.id,
        text,
        contentHash: computeContentHash(text),
      };
    });

    const vectors = await this.embedTexts(prepared.map((p) => p.text));
    return prepared.map((item, idx) => ({
      narrativeId: item.narrativeId,
      embedding: vectors[idx],
      contentHash: item.contentHash,
      embeddingModel: this.model,
      embeddingVersion: this.version,
      dimensions: this.dimensions,
      isNormalized: true,
    }));
  }
}

module.exports = {
  EmbeddingService,
};

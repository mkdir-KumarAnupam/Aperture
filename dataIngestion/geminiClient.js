const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
require("dotenv").config({ path: path.resolve(__dirname, "sentiment/.env") });

const { GoogleGenAI, ThinkingLevel } = require("@google/genai");

const PRIMARY_TEXT_MODEL =
  process.env.GEMINI_TEXT_MODEL || "gemini-4-hydrogen";
const FALLBACK_TEXT_MODEL =
  process.env.GEMINI_TEXT_FALLBACK_MODEL || "gemini-3.5-flash-lite";
const EMBEDDING_MODEL =
  process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
const EMBEDDING_DIMENSIONS =
  parseInt(process.env.GEMINI_EMBEDDING_DIMENSIONS || "768", 10) || 768;
const KEY_COOLDOWN_S = Math.max(
  15,
  parseInt(process.env.GEMINI_COOLING_S || process.env.DECISION_COOLING_S || "65", 10) || 65
);

const TELEMETRY_GEMINI_TEXT_KEY = "aperture:telemetry:gemini_text";
const TELEMETRY_ALERTS_KEY = "aperture:telemetry:alerts";

const clientPool = new Map();
let rrCursor = 0;
let cachedRedis;

function getSharedRedis() {
  if (cachedRedis !== undefined) return cachedRedis;
  try {
    const cfg = require("./config");
    cachedRedis = cfg.localSharedRedis || null;
  } catch {
    cachedRedis = null;
  }
  return cachedRedis;
}

/**
 * Returns deduplicated Gemini API keys ordered for rotation.
 * Canonical single entry point is `LLM_API_KEYS` in `dataIngestion/.env`,
 * with optional overrides via `GEMINI_TEXT_API_KEYS` / `GEMINI_API_KEYS`.
 */
function getGeminiTextKeys() {
  const raw =
    process.env.GEMINI_TEXT_API_KEYS ||
    process.env.GEMINI_API_KEYS ||
    process.env.LLM_API_KEYS ||
    process.env.GEMINI_API_KEY ||
    "";
  const seen = new Set();
  const keys = [];
  for (const part of String(raw).split(",")) {
    const cleaned = part.trim().replace(/^["']|["']$/g, "");
    if (!cleaned || /^YOUR_|^REPLACE_/i.test(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    keys.push(cleaned);
  }
  return keys;
}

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
  if (/\b400\b|INVALID_ARGUMENT/i.test(msg)) return 400;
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
  return KEY_COOLDOWN_S;
}

function coolingRedisKey(model, idx) {
  return `cooling:gemini:${String(model).replace(/[^a-z0-9._-]/gi, "_")}:${idx}`;
}

async function recordGeminiTextTelemetry({
  model,
  keyCount,
  status,
  ok,
  usage,
  errorText,
  opLabel,
}) {
  const redis = getSharedRedis();
  if (!redis) return;
  try {
    const nowIso = new Date().toISOString();
    const pipe = redis.pipeline();
    pipe.hincrby(TELEMETRY_GEMINI_TEXT_KEY, "totalCalls", 1);
    if (ok) {
      pipe.hincrby(TELEMETRY_GEMINI_TEXT_KEY, "successCalls", 1);
    } else {
      pipe.hincrby(
        TELEMETRY_GEMINI_TEXT_KEY,
        status === 429 ? "errors429" : "errorsOther",
        1
      );
    }
    const inTok = Number(usage?.promptTokenCount || 0);
    const outTok = Number(
      (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0)
    );
    if (inTok > 0) pipe.hincrby(TELEMETRY_GEMINI_TEXT_KEY, "promptTokens", inTok);
    if (outTok > 0) pipe.hincrby(TELEMETRY_GEMINI_TEXT_KEY, "completionTokens", outTok);

    const fields = {
      model: String(model || PRIMARY_TEXT_MODEL),
      fallbackModel: FALLBACK_TEXT_MODEL,
      configuredKeys: String(keyCount),
      lastStatus: String(status || (ok ? 200 : 0)),
      lastOp: String(opLabel || "generate"),
      updatedAt: nowIso,
    };
    if (!ok && errorText) {
      fields.lastError = String(errorText).slice(0, 320);
    } else if (ok) {
      fields.lastError = "";
    }
    pipe.hset(TELEMETRY_GEMINI_TEXT_KEY, fields);
    pipe.expire(TELEMETRY_GEMINI_TEXT_KEY, 48 * 3600);

    if (!ok) {
      pipe.lpush(
        TELEMETRY_ALERTS_KEY,
        JSON.stringify({
          ts: nowIso,
          level: status === 429 ? "warning" : "error",
          source: "gemini-text",
          code: status === 429 ? "GEMINI_429_COOLDOWN" : `GEMINI_HTTP_${status || "ERR"}`,
          message: `[${model}] ${opLabel} failed (${status || "err"}): ${String(errorText || "").slice(0, 200)}`,
        })
      );
      pipe.ltrim(TELEMETRY_ALERTS_KEY, 0, 79);
      pipe.expire(TELEMETRY_ALERTS_KEY, 48 * 3600);
    }
    await pipe.exec();
  } catch {
    // Non-fatal telemetry
  }
}

function buildGenerateConfig({ systemInstruction, responseMimeType, maxOutputTokens, model }) {
  const cfg = {};
  if (systemInstruction) cfg.systemInstruction = systemInstruction;
  if (responseMimeType) cfg.responseMimeType = responseMimeType;
  if (Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) {
    cfg.maxOutputTokens = maxOutputTokens;
  }
  // Gemini 3.5+ and Gemini 4 omit legacy sampling controls (`temperature`, `topP`, `topK`),
  // use ThinkingLevel.LOW, and share maxOutputTokens with thinking tokens.
  if (/^gemini-(3\.[5678]|4)/i.test(String(model))) {
    cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    if (cfg.maxOutputTokens) {
      cfg.maxOutputTokens = Math.max(cfg.maxOutputTokens + 512, 600);
    }
  }
  return cfg;
}

/**
 * Runs text/JSON generation across rotated Gemini API keys with Redis cooldowns,
 * automatically stepping down from `gemini-4-hydrogen` to `gemini-3.5-flash-lite`
 * if every key on the primary model is exhausted or cooling.
 */
async function callGeminiText({
  prompt,
  systemInstruction = null,
  responseMimeType = null,
  maxOutputTokens = 300,
  opLabel = "generate",
}) {
  const keys = getGeminiTextKeys();
  if (keys.length === 0) {
    return { ok: false, reason: "no_gemini_keys", text: null, model: null };
  }

  const redis = getSharedRedis();
  const modelsToTry =
    FALLBACK_TEXT_MODEL && FALLBACK_TEXT_MODEL !== PRIMARY_TEXT_MODEL
      ? [PRIMARY_TEXT_MODEL, FALLBACK_TEXT_MODEL]
      : [PRIMARY_TEXT_MODEL];

  const startOffset = rrCursor++ % keys.length;
  let lastErrorText = null;
  let lastStatus = 0;

  for (const model of modelsToTry) {
    for (let step = 0; step < keys.length; step++) {
      const idx = (startOffset + step) % keys.length;
      const key = keys[idx];
      const coolKey = coolingRedisKey(model, idx);

      if (redis) {
        try {
          const isCooling = await redis.get(coolKey);
          if (isCooling) continue;
        } catch {
          // Continue without cooldown check if local Redis hiccups
        }
      }

      try {
        const ai = getGenAIClient(key);
        const config = buildGenerateConfig({
          systemInstruction,
          responseMimeType,
          maxOutputTokens,
          model,
        });

        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config,
        });

        const text = String(response?.text || "")
          .replace(/<think>[\s\S]*?<\/think>/gi, "")
          .trim();

        if (!text) {
          throw new Error("Empty response text from Gemini");
        }

        void recordGeminiTextTelemetry({
          model,
          keyCount: keys.length,
          status: 200,
          ok: true,
          usage: response?.usageMetadata,
          opLabel,
        });

        return { ok: true, text, model, keyIndex: idx };
      } catch (err) {
        const status = parseErrorStatus(err);
        lastStatus = status;
        lastErrorText = String(err?.message || err);

        void recordGeminiTextTelemetry({
          model,
          keyCount: keys.length,
          status,
          ok: false,
          errorText: lastErrorText,
          opLabel,
        });

        // Put failing key into per-model Redis cooldown on quota/auth/overload errors
        if (redis && (status === 429 || status === 503 || status === 401 || status === 403)) {
          const ttl = parseCooldownSeconds(err, status);
          try {
            await redis.set(coolKey, "1", "EX", ttl);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  return {
    ok: false,
    reason: lastErrorText || `gemini_exhausted_${lastStatus || "unknown"}`,
    text: null,
    model: null,
  };
}

function l2Normalize(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return [];
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]) || 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (!norm || !Number.isFinite(norm)) return vec.map(() => 0);
  return vec.map((v) => (Number(v) || 0) / norm);
}

/**
 * Generates L2-normalized embeddings via `gemini-embedding-001` (768-dim)
 * with round-robin key rotation and Redis cooldown protection on 429/503/401/403.
 */
async function embedTextsWithGemini({
  texts = [],
  taskType = "CLUSTERING",
  dimensions = EMBEDDING_DIMENSIONS,
  opLabel = "embed_narratives",
} = {}) {
  const inputList = Array.isArray(texts)
    ? texts.map((t) => String(t || "").trim()).filter(Boolean)
    : [];
  if (inputList.length === 0) {
    return { ok: true, embeddings: [], model: EMBEDDING_MODEL, dimensions };
  }

  const keys = getGeminiTextKeys();
  if (keys.length === 0) {
    return { ok: false, reason: "no_gemini_keys", embeddings: [], model: EMBEDDING_MODEL, dimensions };
  }

  const redis = getSharedRedis();
  const model = EMBEDDING_MODEL;
  const startOffset = rrCursor++ % keys.length;
  let lastErrorText = null;
  let lastStatus = 0;

  for (let step = 0; step < keys.length; step++) {
    const idx = (startOffset + step) % keys.length;
    const key = keys[idx];
    const coolKey = coolingRedisKey(model, idx);

    if (redis) {
      try {
        const isCooling = await redis.get(coolKey);
        if (isCooling) continue;
      } catch {
        // Ignore Redis hiccups
      }
    }

    try {
      const ai = getGenAIClient(key);
      const config = { outputDimensionality: dimensions };
      if (taskType) config.taskType = taskType;

      const response = await ai.models.embedContent({
        model,
        contents: inputList,
        config,
      });

      const rawEmbeddings = Array.isArray(response?.embeddings)
        ? response.embeddings
        : response?.embedding
        ? [response.embedding]
        : [];

      if (rawEmbeddings.length !== inputList.length) {
        throw new Error(`Expected ${inputList.length} embeddings, got ${rawEmbeddings.length}`);
      }

      const normalized = rawEmbeddings.map((e) => {
        const vals = Array.isArray(e?.values) ? e.values : [];
        if (vals.length !== dimensions) {
          throw new Error(`Unexpected embedding dim ${vals.length} !== ${dimensions}`);
        }
        return l2Normalize(vals);
      });

      return {
        ok: true,
        embeddings: normalized,
        model,
        keyIndex: idx,
        dimensions,
      };
    } catch (err) {
      const status = parseErrorStatus(err);
      lastStatus = status;
      lastErrorText = String(err?.message || err);

      void recordGeminiTextTelemetry({
        model,
        keyCount: keys.length,
        status,
        ok: false,
        errorText: lastErrorText,
        opLabel,
      });

      if (redis && (status === 429 || status === 503 || status === 401 || status === 403)) {
        const ttl = parseCooldownSeconds(err, status);
        try {
          await redis.set(coolKey, "1", "EX", ttl);
        } catch {
          // ignore
        }
      }
    }
  }

  return {
    ok: false,
    reason: lastErrorText || `gemini_embed_exhausted_${lastStatus || "cooling"}`,
    embeddings: [],
    model,
    dimensions,
  };
}

module.exports = {
  PRIMARY_TEXT_MODEL,
  FALLBACK_TEXT_MODEL,
  EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
  l2Normalize,
  getGeminiTextKeys,
  callGeminiText,
  embedTextsWithGemini,
};

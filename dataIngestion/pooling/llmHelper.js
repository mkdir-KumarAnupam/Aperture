"use strict";

const { GoogleGenAI, ThinkingLevel } = require("@google/genai");
const {
  PRIMARY_TEXT_MODEL,
  FALLBACK_TEXT_MODEL,
  getGeminiTextKeys,
} = require("../geminiClient");

const clientPool = new Map();
let rrCursor = 0;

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

function buildGenerateConfig({ systemInstruction, maxOutputTokens, model }) {
  const cfg = {
    responseMimeType: "application/json",
  };
  if (systemInstruction) cfg.systemInstruction = systemInstruction;
  if (Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) {
    cfg.maxOutputTokens = maxOutputTokens;
  }
  if (/^gemini-(3\.[5678]|4)/i.test(String(model))) {
    cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    if (cfg.maxOutputTokens) {
      cfg.maxOutputTokens = Math.max(cfg.maxOutputTokens + 512, 600);
    }
  }
  return cfg;
}

/**
 * Calls rotated Gemini keys first (`gemini-4-hydrogen` -> `gemini-3.5-flash-lite`)
 * with strict JSON MIME output (never blocking on offline Redis), falling back
 * to Groq (`qwen/qwen3.8-27b`) only when Gemini is exhausted or cooling.
 */
async function callLlmJsonWithFallback({
  systemInstruction,
  prompt,
  maxOutputTokens = 300,
  temperature = 0.15,
  opLabel = "pooling_llm",
  redis = null,
}) {
  const keys = getGeminiTextKeys();
  const modelsToTry =
    FALLBACK_TEXT_MODEL && FALLBACK_TEXT_MODEL !== PRIMARY_TEXT_MODEL
      ? [PRIMARY_TEXT_MODEL, FALLBACK_TEXT_MODEL]
      : [PRIMARY_TEXT_MODEL];

  if (keys.length > 0) {
    const startOffset = rrCursor++ % keys.length;
    for (const model of modelsToTry) {
      const safeModel = String(model).replace(/[^a-z0-9._-]/gi, "_");
      for (let step = 0; step < keys.length; step++) {
        const idx = (startOffset + step) % keys.length;
        const coolKey = `cooling:gemini:${safeModel}:${idx}`;

        if (redis && redis.status === "ready") {
          try {
            if (await redis.get(coolKey)) continue;
          } catch {
            // ignore Redis read glitch
          }
        }

        try {
          const ai = getGenAIClient(keys[idx]);
          const response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: buildGenerateConfig({ systemInstruction, maxOutputTokens, model }),
          });
          const text = String(response?.text || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .trim();
          if (text) {
            return { text, provider: model, opLabel };
          }
        } catch (err) {
          const status = parseErrorStatus(err);
          if (
            redis &&
            redis.status === "ready" &&
            (status === 429 || status === 503 || status === 401 || status === 403)
          ) {
            const ttl = parseCooldownSeconds(err, status);
            await redis.set(coolKey, "1", "EX", ttl).catch(() => {});
          }
        }
      }
    }
  }

  const groqKey = process.env.GROQ_API_KEY_DESC || process.env.GROQ_API_KEY;
  if (!groqKey) {
    return null;
  }

  const groqUrl = process.env.GROQ_URL || "https://api.groq.com/openai/v1/chat/completions";
  const groqModel = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("groq_timeout")), 25_000);
  try {
    const res = await fetch(groqUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${groqKey}`,
      },
      body: JSON.stringify({
        model: groqModel,
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: prompt },
        ],
        temperature,
        max_tokens: maxOutputTokens,
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content?.trim() || "";
    const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    return cleaned ? { text: cleaned, provider: groqModel, opLabel } : null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  callLlmJsonWithFallback,
};

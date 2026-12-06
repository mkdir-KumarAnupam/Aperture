const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
require("dotenv").config({ path: path.resolve(__dirname, "sentiment/.env") });

const { callGeminiText } = require("./geminiClient");

const GROQ_API_KEY = process.env.GROQ_API_KEY_DESC || process.env.GROQ_API_KEY;
const GROQ_URL = process.env.GROQ_URL || "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

const TELEMETRY_GROQ_KEY = "aperture:telemetry:groq";
const TELEMETRY_ALERTS_KEY = "aperture:telemetry:alerts";

let cachedTelemetryRedis = null;
function getTelemetryRedis() {
  if (cachedTelemetryRedis !== undefined && cachedTelemetryRedis !== null) {
    return cachedTelemetryRedis;
  }
  try {
    const cfg = require("./config");
    cachedTelemetryRedis = cfg.localSharedRedis || null;
  } catch {
    cachedTelemetryRedis = null;
  }
  return cachedTelemetryRedis;
}

async function recordGroqTelemetry({ status, ok, headers, usage, errorText, opLabel }) {
  const redis = getTelemetryRedis();
  if (!redis) return;
  try {
    const nowIso = new Date().toISOString();
    const limitTokens = headers?.get?.("x-ratelimit-limit-tokens") || "";
    const remainingTokens = headers?.get?.("x-ratelimit-remaining-tokens") || "";
    const resetTokens = headers?.get?.("x-ratelimit-reset-tokens") || "";
    const limitReqs = headers?.get?.("x-ratelimit-limit-requests") || "";
    const remainingReqs = headers?.get?.("x-ratelimit-remaining-requests") || "";
    const retryAfter = headers?.get?.("retry-after") || "";

    const pipeline = redis.pipeline();
    pipeline.hincrby(TELEMETRY_GROQ_KEY, "totalCalls", 1);
    if (!ok) {
      pipeline.hincrby(TELEMETRY_GROQ_KEY, status === 429 ? "errors429" : "errorsOther", 1);
    } else {
      pipeline.hincrby(TELEMETRY_GROQ_KEY, "successCalls", 1);
    }
    const promptTok = Number(usage?.prompt_tokens || 0);
    const compTok = Number(usage?.completion_tokens || 0);
    if (promptTok > 0) pipeline.hincrby(TELEMETRY_GROQ_KEY, "promptTokens", promptTok);
    if (compTok > 0) pipeline.hincrby(TELEMETRY_GROQ_KEY, "completionTokens", compTok);

    const fields = {
      model: GROQ_MODEL,
      lastStatus: String(status || 0),
      lastOp: opLabel,
      updatedAt: nowIso,
    };
    if (limitTokens) fields.limitTokens = limitTokens;
    if (remainingTokens) fields.remainingTokens = remainingTokens;
    if (resetTokens) fields.resetTokens = resetTokens;
    if (limitReqs) fields.limitRequests = limitReqs;
    if (remainingReqs) fields.remainingRequests = remainingReqs;
    if (retryAfter) fields.retryAfter = retryAfter;
    if (!ok && errorText) fields.lastError = String(errorText).slice(0, 320);

    pipeline.hset(TELEMETRY_GROQ_KEY, fields);
    pipeline.expire(TELEMETRY_GROQ_KEY, 48 * 3600);

    if (!ok) {
      pipeline.lpush(
        TELEMETRY_ALERTS_KEY,
        JSON.stringify({
          ts: nowIso,
          level: status === 429 ? "warning" : "error",
          source: "groq",
          code: status === 429 ? "GROQ_RATE_LIMIT_429" : `GROQ_HTTP_${status || "ERR"}`,
          message: `${opLabel} failed (${status || "network"}): ${String(errorText || "").slice(0, 220)}`,
        })
      );
      pipeline.ltrim(TELEMETRY_ALERTS_KEY, 0, 79);
      pipeline.expire(TELEMETRY_ALERTS_KEY, 48 * 3600);
    }
    await pipeline.exec();
  } catch {
    // Telemetry must never interrupt worker execution
  }
}

async function callGroqChat(payload, opLabel) {
  const response = await fetch(GROQ_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorText = await response.text();
    void recordGroqTelemetry({
      status: response.status,
      ok: false,
      headers: response.headers,
      errorText,
      opLabel,
    });
    return { ok: false, status: response.status, errorText, data: null };
  }

  const data = await response.json();
  void recordGroqTelemetry({
    status: response.status,
    ok: true,
    headers: response.headers,
    usage: data?.usage,
    opLabel,
  });
  return { ok: true, status: response.status, errorText: null, data };
}

/**
 * Generates a concise description for a given trend label.
 * Primary: rotated Gemini keys (`gemini-4-hydrogen` -> `gemini-3.5-flash-lite`).
 * Fallback: Groq API when all Gemini keys/models fail or are cooling.
 *
 * @param {string} trendLabel - The name of the trend.
 * @param {string|string[]} [trendContext] - Optional text context (e.g., sample posts) to improve description accuracy.
 * @returns {Promise<string|null>} - The generated description, or null if all providers fail.
 */
async function generateTrendDescription(trendLabel, trendContext = null) {
  const contextText = Array.isArray(trendContext)
    ? trendContext.filter(Boolean).slice(0, 14).join("\n")
    : trendContext;
  const todayIso = new Date().toISOString().slice(0, 10);

  const systemPrompt =
    "You are a real-time newsroom editor explaining why a topic is trending RIGHT NOW. Write 1-2 crisp, direct factual sentences leading with the specific current event, remark, match, release, controversy, or viral trigger driving online discussion today—NEVER write a generic encyclopedia biography of a well-known person, party, or brand. Only mention background identity briefly if essential context. Do not include filler like 'This trend is about...' or meta-commentary.";
  const userPrompt = contextText
    ? `Today's date: ${todayIso}\nTrend: "${trendLabel}"\n\nExplain what is driving or popularizing "${trendLabel}" right now based on these recent posts:\n${contextText}`
    : `Today's date: ${todayIso}\nTrend: "${trendLabel}"\n\nBriefly state the likely current topic/context without writing a generic career biography.`;

  // 1. Primary: Rotated Gemini keys
  const geminiRes = await callGeminiText({
    prompt: userPrompt,
    systemInstruction: systemPrompt,
    maxOutputTokens: 200,
    opLabel: "describe_trend",
  });
  if (geminiRes.ok && geminiRes.text) {
    return geminiRes.text;
  }

  // 2. Worst-case fallback: Groq API
  if (!GROQ_API_KEY) {
    return null;
  }

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  try {
    const res = await callGroqChat(
      {
        model: GROQ_MODEL,
        messages,
        temperature: 0.3,
        max_tokens: 180,
      },
      "describe_trend"
    );

    if (!res.ok) {
      console.error(`Groq fallback error: ${res.status} - ${res.errorText}`);
      return null;
    }

    const raw = res.data?.choices?.[0]?.message?.content?.trim() || "";
    const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    return cleaned || null;
  } catch (error) {
    void recordGroqTelemetry({ status: 0, ok: false, errorText: error?.message || "fetch_failed", opLabel: "describe_trend" });
    console.error("Failed to generate trend description from Groq fallback:", error);
    return null;
  }
}

/**
 * Infers approximate audience age brackets, gender split, and key interest cohorts
 * from sampled post texts, author bios, and platform mix when verified user-reported
 * demographics are unavailable. Always tagged as inferred by caller.
 * Primary: rotated Gemini keys (`gemini-4-hydrogen` -> `gemini-3.5-flash-lite`).
 * Fallback: Groq API when all Gemini keys/models fail or are cooling.
 */
async function inferDemographicsFromContext(trendLabel, samples = [], platformCounts = {}) {
  const contextLines = Array.isArray(samples) ? samples.filter(Boolean).slice(0, 14) : [];
  if (contextLines.length === 0) {
    return null;
  }

  const platSummary = Object.entries(platformCounts)
    .filter(([, cnt]) => Number(cnt) > 0)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");

  const systemPrompt =
    "You infer approximate audience demographics for Indian social media trends from sample posts and author bios. " +
    "Return strict JSON only with exact keys:\n" +
    '{"ageDistribution":{"13–17":int,"18–24":int,"25–34":int,"35–44":int,"45+":int},' +
    '"genderDistribution":{"Male":int,"Female":int,"Unspecified":int},' +
    '"cohorts":["Cohort1","Cohort2","Cohort3","Cohort4"]}\n' +
    "Values inside ageDistribution must sum to 100. Values inside genderDistribution must sum to 100. " +
    "Pick 3 to 5 concise cohorts (1-2 words each, e.g. Creators, Gaming, Students, Entertainment, Tech, Politics, Finance, Sports).";
  const userPrompt = `Trend: "${trendLabel}"\nPlatform sample counts: ${platSummary || "mixed"}\nSamples:\n${contextLines.join("\n")}`;

  // 1. Primary: Rotated Gemini keys with JSON mode
  const geminiRes = await callGeminiText({
    prompt: userPrompt,
    systemInstruction: systemPrompt,
    responseMimeType: "application/json",
    maxOutputTokens: 280,
    opLabel: "infer_demographics",
  });
  if (geminiRes.ok && geminiRes.text) {
    try {
      const parsed = JSON.parse(geminiRes.text);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // Fall through to Groq fallback if JSON output failed to parse
    }
  }

  // 2. Worst-case fallback: Groq API
  if (!GROQ_API_KEY) {
    return null;
  }

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  try {
    const res = await callGroqChat(
      {
        model: GROQ_MODEL,
        messages,
        temperature: 0.15,
        max_tokens: 260,
        response_format: { type: "json_object" },
      },
      "infer_demographics"
    );

    if (!res.ok) {
      return null;
    }

    const raw = res.data?.choices?.[0]?.message?.content?.trim() || "";
    const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = { generateTrendDescription, inferDemographicsFromContext };

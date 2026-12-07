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
function sanitizePlainProse(text) {
  if (!text) return "";
  return String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*/g, "$1$2")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^\s*[-*•#]+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function nudgeAwayFromFiveMultiples(map, keys) {
  if (!map || !Array.isArray(keys) || keys.length < 2) return map;
  const allMultipleOfFive = keys.every((k) => Number(map[k] || 0) % 5 === 0);
  if (!allMultipleOfFive) return map;
  // Break synthetic 5%-multiple LLM priors slightly while preserving sum=100
  const sorted = [...keys].sort((a, b) => Number(map[b] || 0) - Number(map[a] || 0));
  const hi = sorted[0];
  const lo = sorted.find((k) => k !== hi && Number(map[k] || 0) >= 2);
  if (hi && lo) {
    return { ...map, [hi]: Number(map[hi]) + 1, [lo]: Number(map[lo]) - 1 };
  }
  return map;
}

async function generateTrendDescription(trendLabel, trendContext = null) {
  const contextText = Array.isArray(trendContext)
    ? trendContext.filter(Boolean).slice(0, 14).join("\n")
    : trendContext;
  const todayIso = new Date().toISOString().slice(0, 10);

  const systemPrompt =
    "You are a wire news editor explaining why a topic is trending right now. Write 1-2 direct, plain-text sentences leading with the concrete current event, remark, match result, announcement, policy debate, or public discussion driving chatter today. STRICT RULES: (1) Plain prose only—NEVER use Markdown formatting (*, **, _, #), bullet points, or quotation wrappers. (2) NEVER write dictionary definitions or encyclopedia openers (e.g., never write 'is an acronym for', 'refers to', or a person/organization's career bio). (3) NEVER use AI filler phrases like 'Discussions center on', 'highlighting...', 'underscoring...', 'sparking debate', or 'This trend is about'. (4) NEVER latch onto a single unrelated YouTube song, music video, film trailer, or real-estate/home tour clip just because its title contains a city or keyword; if posts span multiple local topics around a city or broad keyword, summarize the core mix of civic, lifestyle, news, or market themes honestly.";
  const userPrompt = contextText
    ? `Today's date: ${todayIso}\nTrend: "${trendLabel}"\n\nExplain what is driving or popularizing "${trendLabel}" right now in plain prose based on these recent posts:\n${contextText}`
    : `Today's date: ${todayIso}\nTrend: "${trendLabel}"\n\nWrite one brief plain-prose sentence summarizing the live newsroom topic without definitions, acronyms, or career bios.`;

  // 1. Primary: Rotated Gemini keys
  const geminiRes = await callGeminiText({
    prompt: userPrompt,
    systemInstruction: systemPrompt,
    maxOutputTokens: 200,
    opLabel: "describe_trend",
  });
  if (geminiRes.ok && geminiRes.text) {
    return sanitizePlainProse(geminiRes.text) || null;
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
    const cleaned = sanitizePlainProse(raw);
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
    "Use realistic, non-rounded integer percentages based on the evidence (do NOT round every bracket to a multiple of 5 like 5/15/25/45 or 75/20/5). " +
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
      if (parsed && typeof parsed === "object") {
        if (parsed.ageDistribution) parsed.ageDistribution = nudgeAwayFromFiveMultiples(parsed.ageDistribution, ["13–17", "18–24", "25–34", "35–44", "45+"]);
        if (parsed.genderDistribution) parsed.genderDistribution = nudgeAwayFromFiveMultiples(parsed.genderDistribution, ["Male", "Female", "Unspecified"]);
        return parsed;
      }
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
    if (parsed.ageDistribution) parsed.ageDistribution = nudgeAwayFromFiveMultiples(parsed.ageDistribution, ["13–17", "18–24", "25–34", "35–44", "45+"]);
    if (parsed.genderDistribution) parsed.genderDistribution = nudgeAwayFromFiveMultiples(parsed.genderDistribution, ["Male", "Female", "Unspecified"]);
    return parsed;
  } catch {
    return null;
  }
}

module.exports = { generateTrendDescription, inferDemographicsFromContext };

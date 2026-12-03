require('dotenv').config();
require('dotenv').config({ path: require('path').resolve(__dirname, 'sentiment/.env') });

const GROQ_API_KEY = process.env.GROQ_API_KEY_DESC || process.env.GROQ_API_KEY;
const GROQ_URL = process.env.GROQ_URL || "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";

/**
 * Generates a concise description for a given trend label using the Groq API.
 *
 * @param {string} trendLabel - The name of the trend.
 * @param {string|string[]} [trendContext] - Optional text context (e.g., sample posts) to improve description accuracy.
 * @returns {Promise<string|null>} - The generated description, or null if it fails.
 */
async function generateTrendDescription(trendLabel, trendContext = null) {
  if (!GROQ_API_KEY) {
    console.warn("GROQ_API_KEY is not configured. Skipping trend description generation.");
    return null;
  }

  const contextText = Array.isArray(trendContext)
    ? trendContext.filter(Boolean).slice(0, 10).join("\n")
    : trendContext;

  const messages = [
    {
      role: "system",
      content: "You are an AI assistant that briefly describes internet trends. Provide a concise 1-2 sentence description explaining what the given trend or topic is about. Do not add conversational fluff like 'This trend is about...' or 'Here is a description...'. Just provide the factual description."
    },
    {
      role: "user",
      content: contextText
        ? `Please describe this trend/topic: "${trendLabel}".\n\nHere are some recent posts about this trend for context:\n${contextText}`
        : `Please describe this trend/topic: "${trendLabel}"`
    }
  ];

  try {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        temperature: 0.3,
        max_tokens: 180
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`Groq API Error: ${response.status} - ${errorText}`);
      return null;
    }

    const data = await response.json();
    const raw = data?.choices?.[0]?.message?.content?.trim() || "";
    const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    return cleaned || null;
  } catch (error) {
    console.error("Failed to generate trend description from Groq API:", error);
    return null;
  }
}

/**
 * Infers approximate audience age brackets, gender split, and key interest cohorts
 * from sampled post texts, author bios, and platform mix when verified user-reported
 * demographics are unavailable. Always tagged as inferred by caller.
 */
async function inferDemographicsFromContext(trendLabel, samples = [], platformCounts = {}) {
  if (!GROQ_API_KEY) {
    return null;
  }

  const contextLines = Array.isArray(samples) ? samples.filter(Boolean).slice(0, 14) : [];
  if (contextLines.length === 0) {
    return null;
  }

  const platSummary = Object.entries(platformCounts)
    .filter(([, cnt]) => Number(cnt) > 0)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");

  const messages = [
    {
      role: "system",
      content:
        "You infer approximate audience demographics for Indian social media trends from sample posts and author bios. " +
        "Return strict JSON only with exact keys:\n" +
        '{"ageDistribution":{"13–17":int,"18–24":int,"25–34":int,"35–44":int,"45+":int},' +
        '"genderDistribution":{"Male":int,"Female":int,"Unspecified":int},' +
        '"cohorts":["Cohort1","Cohort2","Cohort3","Cohort4"]}\n' +
        "Values inside ageDistribution must sum to 100. Values inside genderDistribution must sum to 100. " +
        "Pick 3 to 5 concise cohorts (1-2 words each, e.g. Creators, Gaming, Students, Entertainment, Tech, Politics, Finance, Sports)."
    },
    {
      role: "user",
      content: `Trend: "${trendLabel}"\nPlatform sample counts: ${platSummary || "mixed"}\nSamples:\n${contextLines.join("\n")}`
    }
  ];

  try {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        temperature: 0.15,
        max_tokens: 260,
        response_format: { type: "json_object" }
      }),
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    const raw = data?.choices?.[0]?.message?.content?.trim() || "";
    const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = { generateTrendDescription, inferDemographicsFromContext };

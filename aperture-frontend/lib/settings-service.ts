import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  FIELD_MAP,
  SETTINGS_FIELDS,
  type ServiceUnit,
  type SettingFieldDef,
  type TargetEnvFile,
} from "./settings-schema";

export interface SecretMeta {
  isSet: boolean;
  preview: string | null;
  itemCount?: number;
}

export interface LiveXPoolSummary {
  reachable: boolean;
  providerMode?: string;
  activeProvider?: "twitterapi_io" | "twikit";
  total: number;
  healthy: number;
  cooling: number;
  suspended: number;
  minIntervalSec: number | null;
  slots: {
    label: string;
    state: string;
    cooldownSec: number;
    reason: string | null;
    ok: number;
    err: number;
  }[];
  twitterApiConfigured?: boolean;
  twitterApiTotal?: number;
  twitterApiHealthy?: number;
  twitterApiCooling?: number;
  twitterApiExhausted?: number;
  apiSlots?: {
    label: string;
    state: string;
    cooldownSec: number;
    reason: string | null;
    ok: number;
    err: number;
  }[];
  error?: string;
}

export interface SettingsPayload {
  isLocalWorkspace: boolean;
  writableTargets: Record<TargetEnvFile, boolean>;
  values: Record<string, string | number | boolean>;
  secrets: Record<string, SecretMeta>;
  configuredInEnv: Record<string, boolean>;
  xPool: LiveXPoolSummary;
  supervisorRunning: boolean;
}

function resolveRepoRoot(): string | null {
  const cwd = process.cwd();
  const candidates = [cwd, path.resolve(cwd, ".."), path.resolve(cwd, "../..")];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "scraper")) &&
      fs.existsSync(path.join(dir, "dataIngestion")) &&
      fs.existsSync(path.join(dir, "aperture-frontend"))
    ) {
      return dir;
    }
  }
  return null;
}

function getEnvPaths(repoRoot: string): Record<TargetEnvFile, string> {
  return {
    scraper: path.join(repoRoot, "scraper", ".env"),
    ingestion: path.join(repoRoot, "dataIngestion", ".env"),
    sentiment: path.join(repoRoot, "dataIngestion", "sentiment", ".env"),
    frontend: path.join(repoRoot, "aperture-frontend", ".env.local"),
  };
}

export function isLocalRequestHost(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.split(":")[0].trim().toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)
  );
}

export function isLocalSettingsAllowed(headers: Headers): boolean {
  // Block unconditionally on managed cloud / serverless platforms (Vercel, Render, Railway, Fly)
  if (
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.RENDER ||
    process.env.RAILWAY_ENVIRONMENT ||
    process.env.FLY_APP_NAME ||
    headers.get("x-vercel-id") ||
    headers.get("x-vercel-deployment-url")
  ) {
    return false;
  }

  // Block production builds unless explicitly opted into local self-hosted control
  if (process.env.NODE_ENV === "production" && process.env.APERTURE_ENABLE_LOCAL_SETTINGS !== "true") {
    return false;
  }

  const host = headers.get("host");
  const fwdHost = headers.get("x-forwarded-host");
  if (!isLocalRequestHost(host)) return false;
  if (fwdHost && !isLocalRequestHost(fwdHost)) return false;

  return Boolean(resolveRepoRoot());
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8");
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    let v = trimmed.slice(eqIdx + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
      (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
    ) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function serializeEnvValue(raw: string): string {
  const val = raw.replace(/\r?\n/g, " ").trim();
  if (!val) return "";
  if (/[\s#'"`$]/.test(val)) {
    return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return val;
}

function upsertEnvFile(filePath: string, updates: Record<string, string>) {
  const keysToWrite = Object.keys(updates);
  if (keysToWrite.length === 0) return;

  let lines: string[] = [];
  if (fs.existsSync(filePath)) {
    lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  }

  const remaining = new Map(Object.entries(updates));
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) return line;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!remaining.has(key)) return line;
    const nextVal = remaining.get(key) ?? "";
    remaining.delete(key);
    return `${key}=${serializeEnvValue(nextVal)}`;
  });

  if (remaining.size > 0) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() !== "") {
      nextLines.push("");
    }
    for (const [k, v] of remaining.entries()) {
      nextLines.push(`${k}=${serializeEnvValue(v)}`);
    }
  }

  const normalized = nextLines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, normalized, "utf8");
}

function maskSecretValue(key: string, val: string): SecretMeta {
  const clean = val.trim();
  if (!clean) return { isSet: false, preview: null };

  if (key === "LLM_API_KEYS" || key === "X_ACCOUNTS" || key === "TWITTERAPI_IO_KEY" || key === "YOUTUBE_API_KEY") {
    const parts = clean.split(",").map((s) => s.trim()).filter(Boolean);
    return {
      isSet: true,
      itemCount: parts.length,
      preview: parts.length > 1 ? `${parts.length} configured` : "Configured",
    };
  }

  return {
    isSet: true,
    preview: "Configured",
  };
}

function coerceFieldValue(def: SettingFieldDef, raw: string | undefined): string | number | boolean {
  if (raw === undefined || raw === "") return def.defaultValue;
  if (def.type === "boolean") {
    const norm = raw.trim().toLowerCase();
    return norm === "1" || norm === "true" || norm === "yes" || norm === "on";
  }
  if (def.type === "number") {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return def.defaultValue;
    return parsed;
  }
  return raw;
}

function readRawValueForField(
  def: SettingFieldDef,
  envMaps: Record<TargetEnvFile, Record<string, string>>
): { raw: string | undefined; fromEnv: boolean } {
  for (const target of def.targets) {
    const val = envMaps[target]?.[def.key];
    if (val !== undefined && val !== "") {
      return { raw: val, fromEnv: true };
    }
  }
  // Fall back to alternate key aliases when reading legacy setups
  if (def.key === "LLM_API_KEYS") {
    const alt =
      envMaps.ingestion.GEMINI_TEXT_API_KEYS ||
      envMaps.ingestion.GEMINI_API_KEYS ||
      envMaps.ingestion.GEMINI_API_KEY;
    if (alt) return { raw: alt, fromEnv: true };
  }
  if (def.key === "GROQ_API_KEY") {
    const alt = envMaps.ingestion.GROQ_API_KEY_DESC || envMaps.ingestion.GROQ_API_KEY_HASHTAG;
    if (alt) return { raw: alt, fromEnv: true };
  }
  return { raw: process.env[def.key], fromEnv: false };
}

async function fetchLiveXPool(): Promise<LiveXPoolSummary> {
  const baseUrl = (process.env.SCRAPER_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
  try {
    const res = await fetch(`${baseUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      return {
        reachable: false,
        total: 0,
        healthy: 0,
        cooling: 0,
        suspended: 0,
        minIntervalSec: null,
        slots: [],
        error: `HTTP ${res.status}`,
      };
    }
    const json = await res.json();
    const xPool = json?.xPool || {};
    return {
      reachable: true,
      providerMode: typeof xPool.providerMode === "string" ? xPool.providerMode : "auto",
      activeProvider: xPool.activeProvider === "twitterapi_io" ? "twitterapi_io" : "twikit",
      total: Number(xPool.total || 0),
      healthy: Number(xPool.healthy || 0),
      cooling: Number(xPool.cooling || 0),
      suspended: Number(xPool.suspended || 0),
      minIntervalSec: typeof xPool.minIntervalSec === "number" ? xPool.minIntervalSec : null,
      slots: Array.isArray(xPool.slots)
        ? xPool.slots.map((s: any) => ({
            label: String(s.label || "primary"),
            state: String(s.state || "unknown"),
            cooldownSec: Number(s.cooldownSec || 0),
            reason: s.reason ? String(s.reason) : null,
            ok: Number(s.ok || 0),
            err: Number(s.err || 0),
          }))
        : [],
      twitterApiConfigured: Boolean(xPool.twitterApiConfigured),
      twitterApiTotal: Number(xPool.twitterApiTotal || 0),
      twitterApiHealthy: Number(xPool.twitterApiHealthy || 0),
      twitterApiCooling: Number(xPool.twitterApiCooling || 0),
      twitterApiExhausted: Number(xPool.twitterApiExhausted || 0),
      apiSlots: Array.isArray(xPool.apiSlots)
        ? xPool.apiSlots.map((s: any) => ({
            label: String(s.label || "key-1"),
            state: String(s.state || "unknown"),
            cooldownSec: Number(s.cooldownSec || 0),
            reason: s.reason ? String(s.reason) : null,
            ok: Number(s.ok || 0),
            err: Number(s.err || 0),
          }))
        : [],
    };
  } catch (err: any) {
    return {
      reachable: false,
      total: 0,
      healthy: 0,
      cooling: 0,
      suspended: 0,
      minIntervalSec: null,
      slots: [],
      error: err?.message || "Scraper API offline",
    };
  }
}

export function isApertureSupervisorRunning(): boolean {
  try {
    const res = spawnSync("ps", ["-ax", "-o", "command="], { encoding: "utf8" });
    if (res.status !== 0 || !res.stdout) return false;
    return res.stdout
      .split(/\r?\n/)
      .some((line) => /\bnode\s+(?:\.\/|\S*\/)aperture(?:\s|$)/.test(line));
  } catch {
    return false;
  }
}

export async function getSettingsSnapshot(): Promise<SettingsPayload> {
  const repoRoot = resolveRepoRoot();
  const isLocalWorkspace = Boolean(repoRoot);
  const paths = repoRoot
    ? getEnvPaths(repoRoot)
    : {
        scraper: "scraper/.env",
        ingestion: "dataIngestion/.env",
        sentiment: "dataIngestion/sentiment/.env",
        frontend: "aperture-frontend/.env.local",
      };

  const writableTargets: Record<TargetEnvFile, boolean> = {
    scraper: isLocalWorkspace && fs.existsSync(path.dirname(paths.scraper)),
    ingestion: isLocalWorkspace && fs.existsSync(path.dirname(paths.ingestion)),
    sentiment: isLocalWorkspace && fs.existsSync(path.dirname(paths.sentiment)),
    frontend: isLocalWorkspace && fs.existsSync(path.dirname(paths.frontend)),
  };

  const envMaps: Record<TargetEnvFile, Record<string, string>> = isLocalWorkspace
    ? {
        scraper: parseEnvFile(paths.scraper),
        ingestion: parseEnvFile(paths.ingestion),
        sentiment: parseEnvFile(paths.sentiment),
        frontend: parseEnvFile(paths.frontend),
      }
    : { scraper: {}, ingestion: {}, sentiment: {}, frontend: {} };

  const values: Record<string, string | number | boolean> = {};
  const secrets: Record<string, SecretMeta> = {};
  const configuredInEnv: Record<string, boolean> = {};

  for (const field of SETTINGS_FIELDS) {
    const { raw, fromEnv } = readRawValueForField(field, envMaps);
    configuredInEnv[field.key] = fromEnv;
    const isSensitive = field.type === "secret" || field.key === "X_ACCOUNTS";
    if (isSensitive) {
      secrets[field.key] = maskSecretValue(field.key, raw || "");
      values[field.key] = ""; // Never ship raw secrets in initial payload
    } else {
      values[field.key] = coerceFieldValue(field, raw);
    }
  }

  const xPool = await fetchLiveXPool();

  return {
    isLocalWorkspace,
    writableTargets,
    values,
    secrets,
    configuredInEnv,
    xPool,
    supervisorRunning: isLocalWorkspace ? isApertureSupervisorRunning() : false,
  };
}

export function saveSettingsPatch(patch: {
  values?: Record<string, unknown>;
  secretUpdates?: Record<string, string | null>;
}): {
  ok: boolean;
  updatedKeys: string[];
  restartRequired: ServiceUnit[];
  error?: string;
} {
  const repoRoot = resolveRepoRoot();
  if (!repoRoot) {
    return {
      ok: false,
      updatedKeys: [],
      restartRequired: [],
      error: "Cannot write .env files outside a local Aperture workspace.",
    };
  }

  const paths = getEnvPaths(repoRoot);
  const filePatches: Record<TargetEnvFile, Record<string, string>> = {
    scraper: {},
    ingestion: {},
    sentiment: {},
    frontend: {},
  };

  const updatedKeys: string[] = [];
  const restartSet = new Set<ServiceUnit>();

  const applyField = (def: SettingFieldDef, strVal: string) => {
    for (const target of def.targets) {
      // Only write sentiment/.env if it already exists or key specifically belongs there
      if (target === "sentiment" && !fs.existsSync(paths.sentiment)) continue;
      filePatches[target][def.key] = strVal;
    }
    updatedKeys.push(def.key);
    for (const svc of def.restartServices) restartSet.add(svc);
  };

  if (patch.values && typeof patch.values === "object") {
    for (const [key, rawVal] of Object.entries(patch.values)) {
      const def = FIELD_MAP.get(key);
      if (!def || def.type === "secret" || def.key === "X_ACCOUNTS") continue;

      let serialized = "";
      if (def.type === "boolean") {
        serialized = rawVal === true || rawVal === "true" ? "true" : "false";
      } else if (def.type === "number") {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) {
          return { ok: false, updatedKeys: [], restartRequired: [], error: `Invalid number for ${def.label}.` };
        }
        const bounded = Math.min(def.max ?? num, Math.max(def.min ?? num, num));
        serialized = String(bounded);
      } else {
        serialized = String(rawVal ?? "").trim();
      }
      applyField(def, serialized);
    }
  }

  if (patch.secretUpdates && typeof patch.secretUpdates === "object") {
    for (const [key, rawSecret] of Object.entries(patch.secretUpdates)) {
      const def = FIELD_MAP.get(key);
      if (!def || (def.type !== "secret" && def.key !== "X_ACCOUNTS")) continue;
      if (rawSecret === undefined) continue;
      const valStr = rawSecret === null ? "" : String(rawSecret).trim();
      applyField(def, valStr);
    }
  }

  for (const target of Object.keys(filePatches) as TargetEnvFile[]) {
    if (Object.keys(filePatches[target]).length > 0) {
      upsertEnvFile(paths[target], filePatches[target]);
    }
  }

  return {
    ok: true,
    updatedKeys,
    restartRequired: Array.from(restartSet),
  };
}

export function restartSupervisedPipelineServices(): {
  ok: boolean;
  restarted: string[];
  supervisorActive: boolean;
  note: string;
} {
  const supervisorActive = isApertureSupervisorRunning();
  if (!supervisorActive) {
    return {
      ok: false,
      restarted: [],
      supervisorActive: false,
      note: "Aperture launcher supervisor (`node ./aperture`) is not active. Restart your stack with Start Aperture.command or `pnpm dev:docker` to load the updated .env files.",
    };
  }

  const psRes = spawnSync("ps", ["-ax", "-o", "pid=,command="], { encoding: "utf8" });
  const supervisorPids = (psRes.stdout || "")
    .split(/\r?\n/)
    .map((line) => {
      const m = line.trim().match(/^(\d+)\s+(.+)$/);
      return m ? { pid: Number(m[1]), cmd: m[2] } : null;
    })
    .filter((r): r is { pid: number; cmd: string } => Boolean(r))
    .filter(
      (r) =>
        r.pid !== process.pid &&
        /\bnode\s+(?:\.\/|\S*\/)aperture(?:\s|$)/.test(r.cmd)
    )
    .map((r) => r.pid);

  if (supervisorPids.length === 0) {
    return {
      ok: false,
      restarted: [],
      supervisorActive: false,
      note: "Aperture launcher supervisor (`node ./aperture`) was not found. Restart with Start Aperture.command or `pnpm dev:docker`.",
    };
  }

  const signaled: string[] = [];
  for (const pid of supervisorPids) {
    try {
      process.kill(pid, "SIGUSR2");
      signaled.push("Scraper API", "Scraper Daemon", "Producer", "Worker");
    } catch {
      // ignore exited pid
    }
  }

  return {
    ok: signaled.length > 0,
    restarted: Array.from(new Set(signaled)),
    supervisorActive: true,
    note:
      signaled.length > 0
        ? "Triggered clean supervisor reload (SIGUSR2) for Scraper API, Scraper Daemon, Producer, and Worker."
        : "Unable to signal supervisor process; restart with Start Aperture.command or `pnpm dev:docker`.",
  };
}

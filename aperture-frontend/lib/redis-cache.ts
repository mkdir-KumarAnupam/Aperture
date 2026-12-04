import Redis from "ioredis";
import zlib from "node:zlib";

const globalForRedis = globalThis as unknown as {
  __apertureFrontendRedis?: Redis | null;
  __apertureFrontendRedisLastWarnAt?: number;
};

export interface SwrEnvelope<T> {
  fetchedAt: number;
  data: T;
}

const GZIP_THRESHOLD_BYTES = 4096;

function resolveRedisUrl(): string {
  const configured =
    process.env.REDIS_CACHE_URL ||
    process.env.LOCAL_REDIS_URL ||
    process.env.REDIS_URL ||
    "";
  if (configured.trim()) return configured.trim();
  return process.env.NODE_ENV !== "production" ? "redis://127.0.0.1:6379" : "";
}

function logRedisWarning(msg: string) {
  const now = Date.now();
  const last = globalForRedis.__apertureFrontendRedisLastWarnAt || 0;
  if (now - last > 60_000) {
    globalForRedis.__apertureFrontendRedisLastWarnAt = now;
    console.warn(`[redis-cache] ${msg}`);
  }
}

export function getFrontendRedis(): Redis | null {
  if (globalForRedis.__apertureFrontendRedis !== undefined) {
    return globalForRedis.__apertureFrontendRedis;
  }

  const url = resolveRedisUrl();
  if (!url) {
    globalForRedis.__apertureFrontendRedis = null;
    return null;
  }

  try {
    const client = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 800,
      commandTimeout: 600,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 2000, 15_000),
      tls: url.startsWith("rediss://") ? { rejectUnauthorized: false } : undefined,
    });
    client.on("error", (err) => {
      logRedisWarning(`Redis unavailable (${err.message}); using memory fallback.`);
    });
    globalForRedis.__apertureFrontendRedis = client;
  } catch (err: any) {
    logRedisWarning(`Redis init skipped (${err?.message || "error"})`);
    globalForRedis.__apertureFrontendRedis = null;
  }

  return globalForRedis.__apertureFrontendRedis;
}

async function getReadyRedis(): Promise<Redis | null> {
  const client = getFrontendRedis();
  if (!client) return null;

  try {
    if (client.status === "wait") {
      await client.connect();
    }
    return client.status === "ready" ? client : null;
  } catch {
    return null;
  }
}

function encodePayload(value: unknown): Buffer {
  const raw = Buffer.from(JSON.stringify(value), "utf8");
  if (raw.length >= GZIP_THRESHOLD_BYTES) {
    return zlib.gzipSync(raw, { level: 6 });
  }
  return raw;
}

function decodePayload<T>(buf: Buffer): T | null {
  if (!buf || buf.length === 0) return null;
  const plain =
    buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
      ? zlib.gunzipSync(buf)
      : buf;
  return JSON.parse(plain.toString("utf8")) as T;
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  const client = await getReadyRedis();
  if (!client) return null;

  try {
    const buf = await client.getBuffer(key);
    if (!buf) return null;
    return decodePayload<T>(buf);
  } catch {
    return null;
  }
}

export async function setCachedJson(
  key: string,
  value: unknown,
  ttlSeconds: number
): Promise<void> {
  const client = await getReadyRedis();
  if (!client) return;

  try {
    const payload = encodePayload(value);
    await client.set(key, payload, "EX", Math.max(30, Math.floor(ttlSeconds)));
  } catch {
    // Non-fatal: cache write miss falls back safely to in-memory TTL
  }
}

export async function getSwrJson<T>(key: string): Promise<SwrEnvelope<T> | null> {
  const parsed = await getCachedJson<SwrEnvelope<T> | T>(key);
  if (!parsed) return null;
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "fetchedAt" in parsed &&
    "data" in parsed
  ) {
    return parsed as SwrEnvelope<T>;
  }
  return null;
}

export async function setSwrJson<T>(
  key: string,
  data: T,
  ttlSeconds: number,
  fetchedAt: number = Date.now()
): Promise<void> {
  await setCachedJson(key, { fetchedAt, data } satisfies SwrEnvelope<T>, ttlSeconds);
}

export async function getDirtyTimestamp(key: string): Promise<number> {
  const client = await getReadyRedis();
  if (!client) return 0;

  try {
    const raw = await client.get(key);
    const ts = Number(raw);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  } catch {
    return 0;
  }
}

export async function acquireRedisLock(
  lockKey: string,
  ttlSeconds: number = 30
): Promise<boolean> {
  const client = await getReadyRedis();
  if (!client) return true; // Without Redis, caller falls back to local in-flight dedupe

  try {
    const res = await client.set(lockKey, "1", "EX", Math.max(5, ttlSeconds), "NX");
    return res === "OK";
  } catch {
    return false;
  }
}

export async function releaseRedisLock(lockKey: string): Promise<void> {
  const client = await getReadyRedis();
  if (!client) return;

  try {
    await client.del(lockKey);
  } catch {
    // Lock self-expires
  }
}

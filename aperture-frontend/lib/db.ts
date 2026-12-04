import { Pool } from "pg";

const globalForPg = globalThis as unknown as {
  __aperturePgPool?: Pool;
};

export function getDbPool(): Pool | null {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;

  if (!globalForPg.__aperturePgPool) {
    const pool = new Pool({
      connectionString,
      max: 12,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 20_000,
      query_timeout: 20_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    pool.on("error", (err) => {
      console.error("[pg pool] Unexpected idle client error:", err.message);
    });
    globalForPg.__aperturePgPool = pool;
  }

  return globalForPg.__aperturePgPool;
}

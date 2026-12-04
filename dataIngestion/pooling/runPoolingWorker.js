"use strict";

const { applyPoolingMigration } = require("./migrate");
const {
  createPoolingServices,
  runPoolingCycle,
  startPoolingWorkers,
} = require("./poolingWorker");

async function main() {
  const args = process.argv.slice(2);
  const runOnce = args.includes("--once");
  const runBackfill = args.includes("--backfill");
  const consolidateOnly = args.includes("--consolidate-only");
  const skipMigrate = args.includes("--skip-migrate");

  if (runOnce || runBackfill || consolidateOnly) {
    const services = createPoolingServices();
    try {
      if (!skipMigrate) {
        await applyPoolingMigration(services.repo.pool);
      }

      if (consolidateOnly) {
        const consolidateStats = await services.consolidationService.consolidatePools({
          triggerReason: "manual_cli",
        });
        const labelStats = await services.labelingService.labelPendingPools();
        console.log(
          "[PoolingCLI] Consolidation + Labeling complete:",
          JSON.stringify({ consolidateStats, labelStats }, null, 2)
        );
      } else {
        const maxBatches = runBackfill ? 100 : 10;
        const summary = await runPoolingCycle(services, {
          maxBatches,
          consolidate: true,
          label: true,
        });
        console.log(
          "[PoolingCLI] Cycle complete:",
          JSON.stringify(summary, null, 2)
        );
      }
    } finally {
      await services.repo.close();
    }
    process.exit(0);
  }

  // Standalone BullMQ worker daemon mode (default)
  console.log("[PoolingWorker] Starting standalone Narrative Pooling worker...");
  const migrationServices = createPoolingServices();
  try {
    if (!skipMigrate) {
      await applyPoolingMigration(migrationServices.repo.pool);
    }
  } finally {
    await migrationServices.repo.close();
  }

  const runtime = await startPoolingWorkers();
  console.log(
    `[PoolingWorker] Online. Sync every ${runtime.services.config.syncIntervalMs / 1000}s | ` +
      `Consolidate every ${runtime.services.config.consolidateIntervalMs / 1000}s | ` +
      `Model=${runtime.services.config.embeddingModel} (${runtime.services.config.embeddingDim}d)`
  );

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[PoolingWorker] Received ${signal}. Shutting down cleanly...`);
    await runtime.stop();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[PoolingWorker] Fatal error:", err);
  process.exit(1);
});

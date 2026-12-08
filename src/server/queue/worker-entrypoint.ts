import { startIngestWorker } from "@/server/workers/ingest.worker";
import { startMigrationWorker } from "@/server/workers/migration.worker";
import { startInactivitySweeperWorker } from "@/server/workers/inactivity-sweeper.worker";

async function main() {
  console.log("[SubSplit Worker] Starting BullMQ workers...");

  const ingestWorker = startIngestWorker();
  const migrationWorker = startMigrationWorker();
  const sweeperWorker = await startInactivitySweeperWorker();

  console.log("[SubSplit Worker] All workers active (ingest, migration, 72h-sweeper).");

  const shutdown = async () => {
    console.log("[SubSplit Worker] Shutting down gracefully...");
    await Promise.all([
      ingestWorker.close(),
      migrationWorker.close(),
      sweeperWorker.close(),
    ]);
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[SubSplit Worker] Fatal startup error:", err);
  process.exit(1);
});

import { getBoss, stopBoss, QUEUES } from "@/server/queue/boss";
import { startIngestWorkers } from "@/server/workers/ingest.worker";
import { startMigrationWorker } from "@/server/workers/migration.worker";
import { startInactivitySweeper } from "@/server/workers/inactivity-sweeper.worker";
import { sendWorkspaceNotification } from "@/server/services/notify.service";
import { oauthService } from "@/server/services/oauth.service";
import { ensurePartialIndexes } from "@/server/db/schema-extras";
import type { NotifyPayload } from "@/server/queue/queues";

async function main() {
  console.log("[SubSplit Worker] Starting pg-boss workers...");
  await ensurePartialIndexes();
  const boss = await getBoss();

  await startIngestWorkers(boss);
  await startMigrationWorker(boss);
  await startInactivitySweeper(boss);

  await boss.work(QUEUES.notify, { localConcurrency: 2 }, async (jobs) => {
    for (const job of jobs) {
      await sendWorkspaceNotification(job.data as NotifyPayload);
    }
  });

  await boss.work(QUEUES.revoke, { localConcurrency: 2 }, async (jobs) => {
    for (const job of jobs) {
      const token = (job.data as { token?: string }).token;
      if (token) await oauthService.revokeGoogleToken(token);
    }
  });

  console.log("[SubSplit Worker] ingest, ai-categorize, migration, notify, sweeper active.");

  const shutdown = async () => {
    console.log("[SubSplit Worker] Shutting down...");
    await stopBoss();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("[SubSplit Worker] Fatal startup error:", err);
  process.exit(1);
});

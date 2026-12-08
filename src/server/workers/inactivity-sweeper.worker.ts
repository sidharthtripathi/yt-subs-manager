import { Worker } from "bullmq";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { createRedisConnection } from "@/server/queue/redis";
import { getSweeperQueue, type SweeperJobData } from "@/server/queue/queues";
import { cleanupService } from "@/server/services/cleanup.service";

export async function sweepExpiredWorkspaces(now = new Date()): Promise<number> {
  const hours = getEnv().INACTIVITY_REVOKE_HOURS;
  const cutoff = new Date(now.getTime() - hours * 60 * 60 * 1000);

  const expiredWorkspaces = await prisma.workspace.findMany({
    where: { lastActiveAt: { lt: cutoff } },
    select: { id: true },
    take: 200,
  });

  let wipedCount = 0;
  for (const ws of expiredWorkspaces) {
    try {
      await cleanupService.revokeAndWipeWorkspace(ws.id);
      wipedCount += 1;
    } catch (err) {
      console.error(`Failed to revoke & wipe expired workspace ${ws.id}:`, err);
    }
  }

  return wipedCount;
}

export async function startInactivitySweeperWorker(): Promise<Worker<SweeperJobData>> {
  const queue = getSweeperQueue();
  await queue.upsertJobScheduler(
    "inactivity-sweeper-cron",
    { pattern: "*/15 * * * *" },
    {
      name: "sweep-72h-inactive",
      data: { triggeredAt: new Date().toISOString() },
      opts: {
        removeOnComplete: 20,
        removeOnFail: 20,
      },
    }
  );

  return new Worker<SweeperJobData>(
    "subsplit-sweeper",
    async () => {
      const count = await sweepExpiredWorkspaces();
      if (count > 0) {
        console.log(`[InactivitySweeper] Revoked and wiped ${count} expired workspaces.`);
      }
      return { wipedCount: count };
    },
    {
      connection: createRedisConnection(),
      concurrency: 1,
    }
  );
}

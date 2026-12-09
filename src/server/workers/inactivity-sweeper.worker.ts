import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { cleanupService } from "@/server/services/cleanup.service";
import { QUEUES } from "@/server/queue/boss";

const ACTIVE = ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] as const;

export async function sweepExpiredWorkspaces(now = new Date()): Promise<number> {
  const hours = getEnv().INACTIVITY_REVOKE_HOURS;
  const cutoff = new Date(now.getTime() - hours * 60 * 60 * 1000);

  const expiredWorkspaces = await prisma.workspace.findMany({
    where: {
      OR: [
        { hardExpiresAt: { lt: now } },
        {
          lastActiveAt: { lt: cutoff },
          migrationJobs: { none: { status: { in: [...ACTIVE] } } },
        },
      ],
    },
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

export async function startInactivitySweeper(boss: {
  work: (name: string, handler: () => Promise<void>) => Promise<string>;
  schedule: (name: string, cron: string, data: object) => Promise<void>;
}): Promise<void> {
  await boss.schedule(QUEUES.sweeper, "0 * * * *", {});
  await boss.work(QUEUES.sweeper, async () => {
    const count = await sweepExpiredWorkspaces();
    if (count > 0) {
      console.log(`[InactivitySweeper] Revoked and wiped ${count} expired workspaces.`);
    }
  });
}

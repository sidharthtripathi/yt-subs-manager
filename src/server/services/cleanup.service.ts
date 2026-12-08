import { prisma } from "@/server/db/prisma";
import { cryptoService } from "@/server/services/crypto.service";
import { oauthService } from "@/server/services/oauth.service";
import { getIngestQueue, getMigrationQueue } from "@/server/queue/queues";
import type { Slot } from "@/lib/schemas";

export class CleanupService {
  async cancelWorkspaceJobs(workspaceId: string): Promise<void> {
    await prisma.migrationJob.updateMany({
      where: {
        workspaceId,
        status: { in: ["QUEUED", "RUNNING", "PAUSED_RATE_LIMIT", "PAUSED_QUOTA"] },
      },
      data: { status: "CANCELLED" },
    });

    // Best-effort removal of waiting/delayed BullMQ jobs for this workspace
    try {
      const migrationQueue = getMigrationQueue();
      const jobs = await migrationQueue.getJobs(["waiting", "delayed"]);
      for (const job of jobs) {
        if (job.data?.workspaceId === workspaceId) {
          await job.remove().catch(() => undefined);
        }
      }

      const ingestQueue = getIngestQueue();
      const ingestJobs = await ingestQueue.getJobs(["waiting", "delayed"]);
      for (const job of ingestJobs) {
        if (job.data?.workspaceId === workspaceId) {
          await job.remove().catch(() => undefined);
        }
      }
    } catch {
      // Queue may be unavailable in unit test contexts; DB cancellation already succeeded
    }
  }

  async revokeAndWipeWorkspace(workspaceId: string): Promise<void> {
    const accounts = await prisma.accountConnection.findMany({
      where: { workspaceId },
    });

    for (const acc of accounts) {
      const tokenToRevoke = acc.encryptedRefreshToken
        ? cryptoService.decrypt(acc.encryptedRefreshToken)
        : cryptoService.decrypt(acc.encryptedAccessToken);

      if (tokenToRevoke) {
        await oauthService.revokeGoogleToken(tokenToRevoke);
      }
    }

    await this.cancelWorkspaceJobs(workspaceId);
    await prisma.workspace.delete({ where: { id: workspaceId } });
  }

  async revokeSlot(workspaceId: string, slot: Slot): Promise<void> {
    const acc = await prisma.accountConnection.findUnique({
      where: { workspaceId_slot: { workspaceId, slot } },
    });

    if (acc) {
      const tokenToRevoke = acc.encryptedRefreshToken
        ? cryptoService.decrypt(acc.encryptedRefreshToken)
        : cryptoService.decrypt(acc.encryptedAccessToken);

      if (tokenToRevoke) {
        await oauthService.revokeGoogleToken(tokenToRevoke);
      }

      await prisma.accountConnection.delete({ where: { id: acc.id } });
    }

    await prisma.workspaceSubscription.deleteMany({
      where: { workspaceId, slot },
    });
  }
}

export const cleanupService = new CleanupService();

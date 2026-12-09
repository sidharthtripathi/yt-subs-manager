import { prisma } from "@/server/db/prisma";
import { cryptoService } from "@/server/services/crypto.service";
import { oauthService } from "@/server/services/oauth.service";
import type { Slot } from "@/lib/schemas";
import { ValidationError } from "@/lib/errors";

const ACTIVE = ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] as const;

async function bestEffortRevoke(tokens: string[]): Promise<void> {
  for (const token of tokens) {
    if (!token) continue;
    try {
      await oauthService.revokeGoogleToken(token);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (!message.includes("HTTP 5")) continue;
      try {
        const { enqueueTokenRevoke } = await import("@/server/queue/queues");
        await enqueueTokenRevoke(token);
      } catch {
        console.error("[cleanup] token revoke retry could not be queued");
      }
    }
  }
}

function readTokens(accounts: Array<{ encryptedRefreshToken: string | null; encryptedAccessToken: string }>): string[] {
  const tokens: string[] = [];
  for (const account of accounts) {
    if (account.encryptedRefreshToken) {
      try {
        tokens.push(cryptoService.decrypt(account.encryptedRefreshToken));
      } catch {
        // skip undecryptable ciphertext
      }
    }
    if (account.encryptedAccessToken) {
      try {
        tokens.push(cryptoService.decrypt(account.encryptedAccessToken));
      } catch {
        // skip
      }
    }
  }
  return tokens;
}

export class CleanupService {
  async cancelWorkspaceJobs(workspaceId: string): Promise<void> {
    const jobs = await prisma.migrationJob.findMany({
      where: { workspaceId, status: { in: [...ACTIVE] } },
      select: { id: true, bossJobId: true },
    });
    await prisma.migrationJob.updateMany({
      where: { workspaceId, status: { in: [...ACTIVE] } },
      data: { status: "CANCELLED" },
    });
    try {
      const { cancelBossJob, QUEUES } = await import("@/server/queue/queues");
      for (const job of jobs) {
        await cancelBossJob(QUEUES.migration, job.bossJobId);
      }
    } catch {
      // Queue may be unavailable in unit tests; the rows are already cancelled.
    }
  }

  async revokeAndWipeWorkspace(workspaceId: string): Promise<void> {
    await this.cancelWorkspaceJobs(workspaceId);
    const accounts = await prisma.accountConnection.findMany({ where: { workspaceId } });
    const tokens = readTokens(accounts);
    await prisma.workspace.delete({ where: { id: workspaceId } });
    await bestEffortRevoke(tokens);
  }

  async revokeSlot(workspaceId: string, slot: Slot): Promise<void> {
    const active = await prisma.migrationJob.findFirst({
      where: { workspaceId, status: { in: [...ACTIVE] } },
      select: { id: true, channelSnapshots: true },
    });
    if (active) {
      const snaps = active.channelSnapshots;
      const usesSlot =
        snaps &&
        typeof snaps === "object" &&
        !Array.isArray(snaps) &&
        slot in (snaps as Record<string, unknown>);
      if (usesSlot) {
        throw new ValidationError(
          "Cancel the active migration before disconnecting an account it still uses."
        );
      }
    }

    const acc = await prisma.accountConnection.findUnique({
      where: { workspaceId_slot: { workspaceId, slot } },
    });
    if (!acc) return;
    const tokens = readTokens([acc]);
    await prisma.accountConnection.delete({ where: { id: acc.id } });
    await bestEffortRevoke(tokens);
  }
}

export const cleanupService = new CleanupService();

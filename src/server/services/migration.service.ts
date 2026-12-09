import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import {
  ConflictError,
  EntitlementError,
  ReconsentRequiredError,
  ValidationError,
} from "@/lib/errors";
import type { Slot } from "@/lib/schemas";
import { ensurePartialIndexes } from "@/server/db/schema-extras";
import {
  canStartMigration,
  estimateMigration,
  requiresRefreshToken,
  type MigrationAction,
} from "@/server/services/entitlement";
import { cancelBossJob, enqueueMigration, migrationPriority, QUEUES } from "@/server/queue/queues";

export interface MigrationMoveInput {
  ytChannelId: string;
  fromSlot: Slot;
  toSlot: Slot;
  action: MigrationAction;
}

const ACTIVE = ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] as const;

export class MigrationService {
  async createMigrationJob(workspaceId: string, moves: MigrationMoveInput[]) {
    if (moves.length === 0) {
      throw new ValidationError("No moves provided.");
    }
    await ensurePartialIndexes();

    const env = getEnv();
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const gate = canStartMigration({
      authMode: env.AUTH_MODE,
      plan: workspace.plan,
      passExpiresAt: workspace.passExpiresAt,
      freeChannelsUsed: workspace.freeChannelsUsed,
      freeLimit: env.FREE_CHANNEL_LIMIT,
      requested: moves.length,
    });
    if (!gate.ok) {
      throw new EntitlementError(gate.message);
    }

    const accounts = await prisma.accountConnection.findMany({ where: { workspaceId } });
    const accMap = new Map(accounts.map((account) => [account.slot, account]));
    const needsTarget = moves.some((move) => move.action !== "UNSUBSCRIBE_ONLY");
    const accA = accMap.get("A");
    if (!accA || accA.status !== "CONNECTED" || !accA.ytChannelId) {
      throw new ValidationError("Account A must be connected before migrating.");
    }
    const accB = accMap.get("B");
    if (needsTarget && (!accB || accB.status !== "CONNECTED" || !accB.ytChannelId)) {
      throw new ValidationError(
        "Both Account A and Account B must be connected before a copy or move."
      );
    }

    const subs = await prisma.workspaceSubscription.findMany({ where: { workspaceId } });
    const subBySlotAndChannel = new Map(subs.map((sub) => [`${sub.slot}:${sub.ytChannelId}`, sub]));

    const validatedItems: Array<{
      ytChannelId: string;
      channelTitle: string;
      sourceSlot: Slot;
      targetSlot: Slot;
      sourceSubscriptionId: string;
      action: MigrationAction;
    }> = [];

    for (const move of moves) {
      if (move.action === "UNSUBSCRIBE_ONLY") {
        if (move.fromSlot !== "A" && move.fromSlot !== "B") {
          throw new ValidationError("Unsubscribe requires a source slot.");
        }
      } else if (move.fromSlot === move.toSlot) {
        throw new ValidationError("Source and target account slots must differ.");
      }

      const sourceSub = subBySlotAndChannel.get(`${move.fromSlot}:${move.ytChannelId}`);
      if (!sourceSub) {
        throw new ValidationError(
          `Channel ${move.ytChannelId} is not owned by Account ${move.fromSlot}.`
        );
      }
      validatedItems.push({
        ytChannelId: move.ytChannelId,
        channelTitle: sourceSub.channelTitle,
        sourceSlot: move.fromSlot,
        targetSlot: move.action === "UNSUBSCRIBE_ONLY" ? move.fromSlot : move.toSlot,
        sourceSubscriptionId: sourceSub.ytSubscriptionId,
        action: move.action,
      });
    }

    const estimate = estimateMigration(
      validatedItems.map((item) => item.action),
      env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP,
      env.YOUTUBE_DAILY_PROJECT_QUOTA
    );

    const slotsUsed = new Set<Slot>();
    for (const item of validatedItems) {
      slotsUsed.add(item.sourceSlot);
      if (item.action !== "UNSUBSCRIBE_ONLY") slotsUsed.add(item.targetSlot);
    }
    const missingRefresh = [...slotsUsed].filter((slot) => {
      const account = accMap.get(slot);
      return !account?.encryptedRefreshToken || account.tokenStatus === "MISSING_REFRESH";
    });
    if (requiresRefreshToken(estimate.estimatedDays) && missingRefresh.length > 0) {
      throw new ReconsentRequiredError(
        `Account ${missingRefresh.join(" and ")} has no refresh token, so a multi-day migration cannot continue after you close the tab. Reconnect and approve consent.`
      );
    }

    const primarySource = accMap.get(validatedItems[0]?.sourceSlot ?? "A")!;
    const primaryTargetSlot = validatedItems.find((item) => item.action !== "UNSUBSCRIBE_ONLY")?.targetSlot;
    const primaryTarget = primaryTargetSlot ? accMap.get(primaryTargetSlot) : undefined;

    const channelSnapshots: Record<string, { connectionId: string; youtubeChannelId: string }> = {};
    for (const slot of slotsUsed) {
      const account = accMap.get(slot);
      if (!account?.ytChannelId) {
        throw new ValidationError(`Account ${slot} is missing a YouTube channel id.`);
      }
      channelSnapshots[slot] = { connectionId: account.id, youtubeChannelId: account.ytChannelId };
    }
    if (primaryTarget?.ytChannelId) {
      channelSnapshots[primaryTarget.slot] = {
        connectionId: primaryTarget.id,
        youtubeChannelId: primaryTarget.ytChannelId,
      };
    }

    const snapshotFor = (slot: Slot) =>
      subs
        .filter((sub) => sub.slot === slot)
        .map((sub) => ({
          ytChannelId: sub.ytChannelId,
          ytSubscriptionId: sub.ytSubscriptionId,
          title: sub.channelTitle,
        }));

    try {
      const job = await prisma.migrationJob.create({
        data: {
          workspaceId,
          status: "QUEUED",
          sourceConnectionId: primarySource.id,
          targetConnectionId: primaryTarget?.id ?? null,
          sourceYoutubeChannelId: primarySource.ytChannelId,
          targetYoutubeChannelId: primaryTarget?.ytChannelId ?? null,
          totalItems: validatedItems.length,
          sourceSnapshot: snapshotFor(primarySource.slot),
          targetSnapshot: primaryTarget ? snapshotFor(primaryTarget.slot) : [],
          channelSnapshots,
          items: { create: validatedItems },
        },
        include: { items: true },
      });

      const priority = await migrationPriority(workspaceId);
      const bossJobId = await enqueueMigration(
        { jobId: job.id, workspaceId, manual: true },
        { singletonKey: `migration-${workspaceId}`, priority }
      );
      if (!bossJobId) {
        await prisma.migrationJob.delete({ where: { id: job.id } });
        throw new ConflictError();
      }
      const saved = await prisma.migrationJob.update({
        where: { id: job.id },
        data: { bossJobId },
        include: { items: true },
      });
      return {
        job: saved,
        estimatedDays: estimate.estimatedDays,
        quotaUnits: estimate.quotaUnits,
        warning:
          missingRefresh.length > 0
            ? `Account ${missingRefresh.join(" and ")} has no refresh token. This batch fits in one session, but reconnect before a longer run.`
            : null,
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictError();
      }
      throw err;
    }
  }

  async resumeJob(workspaceId: string, jobId: string) {
    const job = await prisma.migrationJob.findFirst({ where: { id: jobId, workspaceId } });
    if (!job) throw new ValidationError("Migration job not found.");
    if (job.status !== "PAUSED_QUOTA" && job.status !== "PAUSED_AUTH" && job.status !== "QUEUED") {
      throw new ValidationError("Only a paused migration can be resumed.");
    }
    if (job.resumeAfter && job.resumeAfter.getTime() > Date.now() && job.status === "PAUSED_QUOTA") {
      throw new ValidationError(
        `This migration resumes automatically at ${job.resumeAfter.toISOString()}.`
      );
    }
    await cancelBossJob(QUEUES.migration, job.bossJobId);
    const priority = await migrationPriority(workspaceId);
    const bossJobId = await enqueueMigration(
      { jobId, workspaceId, manual: true },
      { singletonKey: `migration-${workspaceId}-manual-${Date.now()}`, priority }
    );
    return prisma.migrationJob.update({
      where: { id: jobId },
      data: { status: "QUEUED", pauseReason: null, resumeAfter: null, bossJobId },
    });
  }

  async cancelJob(workspaceId: string, jobId: string) {
    const job = await prisma.migrationJob.findFirst({ where: { id: jobId, workspaceId } });
    if (!job) throw new ValidationError("Migration job not found.");
    await cancelBossJob(QUEUES.migration, job.bossJobId);
    const updated = await prisma.migrationJob.updateMany({
      where: { id: jobId, status: { in: [...ACTIVE] } },
      data: { status: "CANCELLED", pauseReason: null, resumeAfter: null },
    });
    if (updated.count > 0) {
      await prisma.workspace.update({
        where: { id: workspaceId },
        data: { lastActiveAt: new Date() },
      });
    }
    return prisma.migrationJob.findUniqueOrThrow({ where: { id: jobId } });
  }
}

export const migrationService = new MigrationService();

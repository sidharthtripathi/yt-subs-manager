import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { getRedis } from "@/server/queue/redis";
import { getMigrationQueue } from "@/server/queue/queues";
import { ValidationError } from "@/lib/errors";
import { nextMidnightPacificTime } from "@/server/services/youtube.service";
import type { Slot } from "@/lib/schemas";

export interface MigrationMoveInput {
  ytChannelId: string;
  fromSlot: Slot;
  toSlot: Slot;
  action: "MOVE" | "COPY_ONLY";
}

export function getPacificDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return parts; // YYYY-MM-DD
}

export class MigrationService {
  getQuotaRedisKey(date = new Date()): string {
    return `quota:yt:${getPacificDateKey(date)}`;
  }

  async reserveProjectQuota(units: number): Promise<{ ok: boolean; resumeAfter?: Date }> {
    const redis = getRedis();
    const key = this.getQuotaRedisKey();
    const limit = getEnv().YOUTUBE_DAILY_PROJECT_QUOTA;

    const currentStr = await redis.get(key);
    const current = currentStr ? Number(currentStr) : 0;

    if (current + units > limit) {
      return { ok: false, resumeAfter: nextMidnightPacificTime() };
    }

    const newVal = await redis.incrby(key, units);
    if (newVal === units) {
      // Expire after 26 hours to cover DST transitions cleanly
      await redis.expire(key, 26 * 60 * 60);
    }

    return { ok: true };
  }

  async createMigrationJob(workspaceId: string, moves: MigrationMoveInput[]) {
    if (moves.length === 0) {
      throw new ValidationError("No moves provided.");
    }

    const accounts = await prisma.accountConnection.findMany({
      where: { workspaceId },
    });
    const accMap = new Map(accounts.map((a) => [a.slot, a]));

    const accA = accMap.get("A");
    const accB = accMap.get("B");
    if (!accA || accA.status !== "CONNECTED" || !accB || accB.status !== "CONNECTED") {
      throw new ValidationError(
        "Both Account A and Account B must be connected with initialized YouTube channels before migrating."
      );
    }

    const subs = await prisma.workspaceSubscription.findMany({
      where: { workspaceId },
    });
    const subBySlotAndChannel = new Map(
      subs.map((s) => [`${s.slot}:${s.ytChannelId}`, s])
    );

    const validatedItems: Array<{
      ytChannelId: string;
      channelTitle: string;
      sourceSlot: Slot;
      targetSlot: Slot;
      sourceSubscriptionId: string | null;
      action: "MOVE" | "COPY_ONLY";
    }> = [];

    for (const move of moves) {
      if (move.fromSlot === move.toSlot) {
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
        targetSlot: move.toSlot,
        sourceSubscriptionId: sourceSub.ytSubscriptionId,
        action: move.action,
      });
    }

    const job = await prisma.migrationJob.create({
      data: {
        workspaceId,
        status: "QUEUED",
        totalItems: validatedItems.length,
        items: {
          create: validatedItems,
        },
      },
      include: { items: true },
    });

    await getMigrationQueue().add(
      "execute-migration",
      { jobId: job.id, workspaceId },
      { jobId: `migration:${job.id}`, removeOnComplete: 100, removeOnFail: 100 }
    );

    const cap = getEnv().YOUTUBE_ACCOUNT_DAILY_INSERT_CAP;
    const movesToA = validatedItems.filter((i) => i.targetSlot === "A").length;
    const movesToB = validatedItems.filter((i) => i.targetSlot === "B").length;
    const estimatedDays = Math.max(1, Math.ceil(Math.max(movesToA, movesToB) / cap));

    return { job, estimatedDays };
  }

  async resumeJob(workspaceId: string, jobId: string) {
    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId },
    });
    if (!job) {
      throw new ValidationError("Migration job not found.");
    }

    await prisma.migrationItem.updateMany({
      where: { jobId, status: "PAUSED_RATE_LIMIT" },
      data: { status: "PENDING", lastError: null },
    });

    const updated = await prisma.migrationJob.update({
      where: { id: jobId },
      data: { status: "QUEUED", pauseReason: null, resumeAfter: null },
    });

    await getMigrationQueue().add(
      "execute-migration",
      { jobId, workspaceId },
      { jobId: `migration:${jobId}:resume:${Date.now()}`, removeOnComplete: 100, removeOnFail: 100 }
    );

    return updated;
  }

  async cancelJob(workspaceId: string, jobId: string) {
    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId },
    });
    if (!job) {
      throw new ValidationError("Migration job not found.");
    }

    return prisma.migrationJob.update({
      where: { id: jobId },
      data: { status: "CANCELLED", pauseReason: "Cancelled by user" },
    });
  }
}

export const migrationService = new MigrationService();

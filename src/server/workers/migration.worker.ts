import { Worker, type Job } from "bullmq";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { createRedisConnection, getRedis } from "@/server/queue/redis";
import { migrationChannelKey, type MigrationJobData } from "@/server/queue/queues";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService } from "@/server/services/youtube.service";
import { migrationService } from "@/server/services/migration.service";
import {
  AccountRevokedError,
  DuplicateSubscriptionError,
  QuotaExceededError,
  SubscriptionNotFoundError,
  UnrecoverableYouTubeError,
} from "@/lib/errors";
import type { MigrationProgressEvent } from "@/lib/schemas";

const API_PACING_MS = 400;
const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000;

async function emitMigrationEvent(event: MigrationProgressEvent): Promise<void> {
  const redis = getRedis();
  await redis.publish(migrationChannelKey(event.jobId), JSON.stringify(event)).catch(() => undefined);
}

export async function processMigrationJob(
  jobId: string,
  options: { pacingMs?: number } = {}
): Promise<void> {
  const pacingMs = options.pacingMs ?? API_PACING_MS;
  const env = getEnv();

  const job = await prisma.migrationJob.findUnique({
    where: { id: jobId },
    include: {
      items: {
        where: { status: { in: ["PENDING", "TARGET_SUBSCRIBED"] } },
        orderBy: { id: "asc" },
      },
    },
  });

  if (!job || job.status === "CANCELLED" || job.status === "COMPLETED") {
    return;
  }

  await prisma.migrationJob.update({
    where: { id: jobId },
    data: { status: "RUNNING", pauseReason: null, resumeAfter: null },
  });

  // Touch workspace activity when migration executes
  await prisma.workspace.update({
    where: { id: job.workspaceId },
    data: { lastActiveAt: new Date() },
  });

  const accounts = await prisma.accountConnection.findMany({
    where: { workspaceId: job.workspaceId },
  });
  const accMap = new Map(accounts.map((a) => [a.slot, a]));

  for (const item of job.items) {
    // Re-check if cancelled externally
    const freshJob = await prisma.migrationJob.findUnique({
      where: { id: jobId },
      select: { status: true, completedItems: true, failedItems: true, totalItems: true },
    });
    if (!freshJob || freshJob.status === "CANCELLED") {
      return;
    }

    const sourceAcc = accMap.get(item.sourceSlot);
    const targetAcc = accMap.get(item.targetSlot);
    if (!sourceAcc || !targetAcc) {
      await prisma.migrationItem.update({
        where: { id: item.id },
        data: { status: "FAILED", lastError: "Account connection missing" },
      });
      await prisma.migrationJob.update({
        where: { id: jobId },
        data: { failedItems: { increment: 1 } },
      });
      continue;
    }

    // Check rolling 24h per-account insert cap (70/day safety buffer under YouTube's 75/day limit)
    if (item.status === "PENDING") {
      const freshTarget = await prisma.accountConnection.findUniqueOrThrow({
        where: { id: targetAcc.id },
      });
      const now = new Date();
      let currentInsertCount = freshTarget.dailyInsertCount;
      let windowStart = freshTarget.dailyInsertWindowAt;

      if (now.getTime() - windowStart.getTime() >= ROLLING_WINDOW_MS) {
        currentInsertCount = 0;
        windowStart = now;
        await prisma.accountConnection.update({
          where: { id: targetAcc.id },
          data: { dailyInsertCount: 0, dailyInsertWindowAt: now },
        });
      }

      if (currentInsertCount >= env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP) {
        const resumeAfter = new Date(windowStart.getTime() + ROLLING_WINDOW_MS);
        const pauseReason = `Daily ${env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP}-subscription safety cap reached for Account ${item.targetSlot}. Resume tomorrow.`;

        await prisma.migrationItem.updateMany({
          where: { jobId, status: "PENDING" },
          data: { status: "PAUSED_RATE_LIMIT" },
        });
        const pausedJob = await prisma.migrationJob.update({
          where: { id: jobId },
          data: { status: "PAUSED_RATE_LIMIT", pauseReason, resumeAfter },
        });
        await emitMigrationEvent({
          jobId,
          status: "PAUSED_RATE_LIMIT",
          totalItems: pausedJob.totalItems,
          completedItems: pausedJob.completedItems,
          failedItems: pausedJob.failedItems,
          pauseReason,
          resumeAfter: resumeAfter.toISOString(),
        });
        return;
      }

      // Check project-wide YouTube Data API quota ledger
      const quotaUnits = item.action === "MOVE" ? 100 : 50;
      const quotaCheck = await migrationService.reserveProjectQuota(quotaUnits);
      if (!quotaCheck.ok) {
        const pauseReason =
          "YouTube Data API daily project quota exhausted. Resets at Midnight Pacific Time.";
        await prisma.migrationItem.updateMany({
          where: { jobId, status: "PENDING" },
          data: { status: "PAUSED_RATE_LIMIT" },
        });
        const pausedJob = await prisma.migrationJob.update({
          where: { id: jobId },
          data: {
            status: "PAUSED_QUOTA",
            pauseReason,
            resumeAfter: quotaCheck.resumeAfter ?? null,
          },
        });
        await emitMigrationEvent({
          jobId,
          status: "PAUSED_QUOTA",
          totalItems: pausedJob.totalItems,
          completedItems: pausedJob.completedItems,
          failedItems: pausedJob.failedItems,
          pauseReason,
          resumeAfter: quotaCheck.resumeAfter?.toISOString() ?? null,
        });
        return;
      }
    }

    // PHASE 1: Subscribe on Target (MUST succeed before any source delete)
    let targetReached = item.status === "TARGET_SUBSCRIBED";
    let newTargetSubId: string | null = null;

    if (!targetReached) {
      await prisma.migrationItem.update({
        where: { id: item.id },
        data: { status: "SUBSCRIBING_TARGET", attempts: { increment: 1 } },
      });

      try {
        const existingTargetSub = await prisma.workspaceSubscription.findUnique({
          where: {
            workspaceId_slot_ytChannelId: {
              workspaceId: job.workspaceId,
              slot: item.targetSlot,
              ytChannelId: item.ytChannelId,
            },
          },
        });

        if (existingTargetSub) {
          newTargetSubId = existingTargetSub.ytSubscriptionId;
          targetReached = true;
        } else {
          const targetToken = await oauthService.getValidAccessToken(targetAcc.id);
          const inserted = await youtubeService.insertSubscription(targetToken, item.ytChannelId);
          newTargetSubId = inserted.ytSubscriptionId;
          targetReached = true;

          await prisma.accountConnection.update({
            where: { id: targetAcc.id },
            data: { dailyInsertCount: { increment: 1 } },
          });
        }

        await prisma.migrationItem.update({
          where: { id: item.id },
          data: { status: "TARGET_SUBSCRIBED" },
        });
      } catch (err) {
        if (err instanceof DuplicateSubscriptionError) {
          targetReached = true;
          await prisma.migrationItem.update({
            where: { id: item.id },
            data: { status: "TARGET_SUBSCRIBED" },
          });
        } else if (err instanceof QuotaExceededError) {
          const pauseReason = err.message;
          await prisma.migrationItem.update({
            where: { id: item.id },
            data: { status: "PAUSED_RATE_LIMIT", lastError: err.message },
          });
          await prisma.migrationItem.updateMany({
            where: { jobId, status: "PENDING" },
            data: { status: "PAUSED_RATE_LIMIT" },
          });
          const pausedJob = await prisma.migrationJob.update({
            where: { id: jobId },
            data: { status: "PAUSED_QUOTA", pauseReason, resumeAfter: err.resumeAfter },
          });
          await emitMigrationEvent({
            jobId,
            status: "PAUSED_QUOTA",
            totalItems: pausedJob.totalItems,
            completedItems: pausedJob.completedItems,
            failedItems: pausedJob.failedItems,
            pauseReason,
            resumeAfter: err.resumeAfter.toISOString(),
          });
          return;
        } else if (err instanceof AccountRevokedError) {
          await prisma.accountConnection.update({
            where: { id: targetAcc.id },
            data: { status: "REVOKED" },
          });
          await prisma.migrationItem.update({
            where: { id: item.id },
            data: { status: "PAUSED_RATE_LIMIT", lastError: err.message },
          });
          const pausedJob = await prisma.migrationJob.update({
            where: { id: jobId },
            data: {
              status: "PAUSED_RATE_LIMIT",
              pauseReason: `Account ${item.targetSlot} authorization was revoked. Reconnect to resume.`,
            },
          });
          await emitMigrationEvent({
            jobId,
            status: "PAUSED_RATE_LIMIT",
            totalItems: pausedJob.totalItems,
            completedItems: pausedJob.completedItems,
            failedItems: pausedJob.failedItems,
            pauseReason: pausedJob.pauseReason,
          });
          return;
        } else if (err instanceof UnrecoverableYouTubeError) {
          await prisma.migrationItem.update({
            where: { id: item.id },
            data: { status: "FAILED", lastError: err.message },
          });
          await prisma.migrationJob.update({
            where: { id: jobId },
            data: { failedItems: { increment: 1 } },
          });
          continue;
        } else {
          throw err;
        }
      }
    }

    // Ensure target WorkspaceSubscription row exists in local DB
    if (targetReached) {
      const sourceSub = await prisma.workspaceSubscription.findUnique({
        where: {
          workspaceId_slot_ytChannelId: {
            workspaceId: job.workspaceId,
            slot: item.sourceSlot,
            ytChannelId: item.ytChannelId,
          },
        },
      });

      if (sourceSub) {
        await prisma.workspaceSubscription.upsert({
          where: {
            workspaceId_slot_ytChannelId: {
              workspaceId: job.workspaceId,
              slot: item.targetSlot,
              ytChannelId: item.ytChannelId,
            },
          },
          create: {
            workspaceId: job.workspaceId,
            slot: item.targetSlot,
            ytChannelId: item.ytChannelId,
            ytSubscriptionId: newTargetSubId ?? `synced_${item.ytChannelId}`,
            channelTitle: sourceSub.channelTitle,
            channelAvatarUrl: sourceSub.channelAvatarUrl,
            folderName: sourceSub.folderName,
            aiRationale: sourceSub.aiRationale,
            aiConfidence: sourceSub.aiConfidence,
          },
          update: {
            ...(newTargetSubId ? { ytSubscriptionId: newTargetSubId } : {}),
          },
        });
      }
    }

    // PHASE 2: Unsubscribe from Source (ONLY if action === "MOVE" and Phase 1 succeeded)
    if (item.action === "MOVE" && targetReached) {
      await prisma.migrationItem.update({
        where: { id: item.id },
        data: { status: "UNSUBSCRIBING_SOURCE" },
      });

      if (item.sourceSubscriptionId) {
        try {
          const sourceToken = await oauthService.getValidAccessToken(sourceAcc.id);
          await youtubeService.deleteSubscription(sourceToken, item.sourceSubscriptionId);
        } catch (err) {
          if (err instanceof SubscriptionNotFoundError) {
            // Already unsubscribed on YouTube — safe to treat as completed
          } else if (err instanceof QuotaExceededError) {
            await prisma.migrationItem.update({
              where: { id: item.id },
              data: { status: "TARGET_SUBSCRIBED", lastError: err.message },
            });
            const pausedJob = await prisma.migrationJob.update({
              where: { id: jobId },
              data: {
                status: "PAUSED_QUOTA",
                pauseReason: err.message,
                resumeAfter: err.resumeAfter,
              },
            });
            await emitMigrationEvent({
              jobId,
              status: "PAUSED_QUOTA",
              totalItems: pausedJob.totalItems,
              completedItems: pausedJob.completedItems,
              failedItems: pausedJob.failedItems,
              pauseReason: err.message,
              resumeAfter: err.resumeAfter.toISOString(),
            });
            return;
          } else if (err instanceof AccountRevokedError) {
            await prisma.accountConnection.update({
              where: { id: sourceAcc.id },
              data: { status: "REVOKED" },
            });
            await prisma.migrationItem.update({
              where: { id: item.id },
              data: { status: "TARGET_SUBSCRIBED", lastError: err.message },
            });
            const pausedJob = await prisma.migrationJob.update({
              where: { id: jobId },
              data: {
                status: "PAUSED_RATE_LIMIT",
                pauseReason: `Account ${item.sourceSlot} authorization was revoked. Reconnect to finish unsubscribing.`,
              },
            });
            await emitMigrationEvent({
              jobId,
              status: "PAUSED_RATE_LIMIT",
              totalItems: pausedJob.totalItems,
              completedItems: pausedJob.completedItems,
              failedItems: pausedJob.failedItems,
              pauseReason: pausedJob.pauseReason,
            });
            return;
          } else {
            throw err;
          }
        }
      }

      await prisma.workspaceSubscription.deleteMany({
        where: {
          workspaceId: job.workspaceId,
          slot: item.sourceSlot,
          ytChannelId: item.ytChannelId,
        },
      });
    }

    await prisma.migrationItem.update({
      where: { id: item.id },
      data: { status: "COMPLETED", lastError: null },
    });

    const updatedJob = await prisma.migrationJob.update({
      where: { id: jobId },
      data: { completedItems: { increment: 1 } },
    });

    await emitMigrationEvent({
      jobId,
      status: "RUNNING",
      totalItems: updatedJob.totalItems,
      completedItems: updatedJob.completedItems,
      failedItems: updatedJob.failedItems,
      currentChannelTitle: item.channelTitle,
    });

    if (pacingMs > 0) {
      await new Promise((r) => setTimeout(r, pacingMs));
    }
  }

  const finalJob = await prisma.migrationJob.update({
    where: { id: jobId },
    data: { status: "COMPLETED" },
  });

  await emitMigrationEvent({
    jobId,
    status: "COMPLETED",
    totalItems: finalJob.totalItems,
    completedItems: finalJob.completedItems,
    failedItems: finalJob.failedItems,
  });
}

export function startMigrationWorker(): Worker<MigrationJobData> {
  return new Worker<MigrationJobData>(
    "subsplit-migration",
    async (job: Job<MigrationJobData>) => {
      await processMigrationJob(job.data.jobId);
    },
    {
      connection: createRedisConnection(),
      concurrency: 5,
    }
  );
}

import type { MigrationItem, MigrationJob, PauseReason } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import {
  AccountRevokedError,
  DuplicateSubscriptionError,
  QuotaExceededError,
  SubscriptionNotFoundError,
  UnrecoverableYouTubeError,
} from "@/lib/errors";
import type { MigrationProgressEvent } from "@/lib/schemas";
import { publishJobEvent } from "@/server/realtime/job-events";
import {
  markProjectQuotaExhausted,
  reserveAccountInsert,
  reserveProjectQuota,
  resolveQuotaScope,
} from "@/server/services/quota.service";
import { cryptoService } from "@/server/services/crypto.service";
import { getEnv } from "@/lib/env";
import { DELETE_UNITS, INSERT_UNITS, LIST_UNITS } from "@/server/services/entitlement";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService } from "@/server/services/youtube.service";

const NON_TERMINAL = [
  "PENDING",
  "SUBSCRIBING_TARGET",
  "TARGET_SUBSCRIBED",
  "UNSUBSCRIBING_SOURCE",
] as const;

const API_PACING_MS = 400;

export interface YouTubePorts {
  getAccessToken(connectionId: string): Promise<string>;
  insertSubscription(
    accessToken: string,
    ytChannelId: string
  ): Promise<{ ytSubscriptionId: string }>;
  deleteSubscription(accessToken: string, subscriptionId: string): Promise<void>;
  findSubscription(
    accessToken: string,
    ytChannelId: string
  ): Promise<{ ytSubscriptionId: string } | null>;
  getMyChannelId(accessToken: string): Promise<string | null>;
}

export interface MigrationRunOptions {
  pacingMs?: number;
  manual?: boolean;
  youtube?: YouTubePorts;
  publish?: (event: MigrationProgressEvent) => Promise<void>;
  scheduleResume?: (jobId: string, workspaceId: string, startAfter: Date) => Promise<void>;
  notify?: (workspaceId: string, kind: "COMPLETED" | "AUTH_EXPIRED") => Promise<void>;
}

type StepResult = "continue" | "paused" | "stopped" | "item-done";

export function defaultYouTubePorts(): YouTubePorts {
  return {
    getAccessToken: (id) => oauthService.getValidAccessToken(id),
    insertSubscription: async (token, channelId) => {
      const inserted = await youtubeService.insertSubscription(token, channelId);
      if (!inserted.ytSubscriptionId) {
        const found = await youtubeService.findSubscriptionForChannel(token, channelId);
        if (!found) {
          throw new UnrecoverableYouTubeError("YouTube did not return a subscription id.");
        }
        return found;
      }
      return { ytSubscriptionId: inserted.ytSubscriptionId };
    },
    deleteSubscription: (token, subscriptionId) =>
      youtubeService.deleteSubscription(token, subscriptionId),
    findSubscription: (token, channelId) =>
      youtubeService.findSubscriptionForChannel(token, channelId),
    getMyChannelId: async (token) => (await youtubeService.getMyChannel(token))?.ytChannelId ?? null,
  };
}

function pauseMessage(
  code: PauseReason,
  completed: number,
  total: number,
  resumeAfter: Date | null
): string {
  const when = resumeAfter ? new Date(resumeAfter).toLocaleString() : "later";
  if (code === "ACCOUNT_CAP") {
    return `Moved ${completed} of ${total} channels today. Next batch runs automatically at ${when}. Bookmark your resume link or drop an email to be notified when done—you can close this tab.`;
  }
  if (code === "AUTH_EXPIRED") {
    return "Google authorization expired or the connected channel changed. Reconnect the original channel to resume. Your place in line is saved.";
  }
  return `YouTube Data API daily quota is exhausted. Next batch runs automatically at ${when}.`;
}

function resolveSlot(
  job: MigrationJob,
  slot: string
): { connectionId: string; youtubeChannelId: string } | null {
  const raw = job.channelSnapshots;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const snap = (raw as Record<string, { connectionId?: string; youtubeChannelId?: string }>)[slot];
    if (snap?.connectionId && snap.youtubeChannelId) {
      return { connectionId: snap.connectionId, youtubeChannelId: snap.youtubeChannelId };
    }
  }
  return null;
}

async function quotaScopeForWorkspace(workspaceId: string): Promise<string> {
  const env = getEnv();
  if (env.AUTH_MODE !== "byok") return "GLOBAL";
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { byokClientIdEncrypted: true },
  });
  const clientId = workspace?.byokClientIdEncrypted
    ? cryptoService.decrypt(workspace.byokClientIdEncrypted)
    : env.GOOGLE_CLIENT_ID;
  return resolveQuotaScope(clientId);
}

export async function processMigrationJob(
  jobId: string,
  options: MigrationRunOptions = {}
): Promise<void> {
  const pacingMs = options.pacingMs ?? API_PACING_MS;
  const youtube = options.youtube ?? defaultYouTubePorts();
  const publish = options.publish ?? (async (event: MigrationProgressEvent) => publishJobEvent(event));
  const scheduleResume =
    options.scheduleResume ??
    (async (id: string, workspaceId: string, startAfter: Date) => {
      const { enqueueMigration, migrationPriority } = await import("@/server/queue/queues");
      const priority = await migrationPriority(workspaceId);
      const bossJobId = await enqueueMigration(
        { jobId: id, workspaceId },
        { singletonKey: `resume-${id}-${startAfter.getTime()}`, startAfter, priority }
      );
      if (bossJobId) {
        await prisma.migrationJob.update({ where: { id }, data: { bossJobId } });
      }
    });
  const notify =
    options.notify ??
    (async (workspaceId: string, kind: "COMPLETED" | "AUTH_EXPIRED") => {
      const { enqueueNotify } = await import("@/server/queue/queues");
      await enqueueNotify({ workspaceId, kind });
    });

  const job = await prisma.migrationJob.findUnique({ where: { id: jobId } });
  if (!job || job.status === "CANCELLED" || job.status === "COMPLETED" || job.status === "FAILED") {
    return;
  }

  if (
    !options.manual &&
    job.resumeAfter &&
    job.resumeAfter.getTime() > Date.now() + 1000 &&
    (job.status === "PAUSED_QUOTA" || job.status === "QUEUED")
  ) {
    await scheduleResume(job.id, job.workspaceId, job.resumeAfter);
    return;
  }

  const claimed = await prisma.migrationJob.updateMany({
    where: { id: jobId, status: { in: ["QUEUED", "PAUSED_QUOTA", "PAUSED_AUTH"] } },
    data: { status: "RUNNING", pauseReason: null, resumeAfter: null },
  });
  if (claimed.count === 0 && job.status !== "RUNNING") {
    return;
  }

  const quotaScope = await quotaScopeForWorkspace(job.workspaceId);
  const fresh = await prisma.migrationJob.findUniqueOrThrow({ where: { id: jobId } });

  const identityOk = await assertSnapshots(fresh, quotaScope, youtube, publish, scheduleResume, notify);
  if (!identityOk) return;

  const items = await prisma.migrationItem.findMany({
    where: { jobId, status: { in: [...NON_TERMINAL] } },
    orderBy: { id: "asc" },
  });

  for (const initial of items) {
    let item = initial;
    let guard = 0;
    while (guard < 8) {
      guard += 1;
      if (!(await isRunning(jobId))) return;
      const step = await advanceItem(fresh, item, quotaScope, youtube, publish, scheduleResume, notify);
      if (step === "paused" || step === "stopped") return;
      if (step === "item-done") break;
      item = await prisma.migrationItem.findUniqueOrThrow({ where: { id: item.id } });
    }
    if (pacingMs > 0) {
      await new Promise((r) => setTimeout(r, pacingMs));
    }
  }

  await syncCounts(jobId);
  const finalized = await prisma.$executeRaw`
    UPDATE "MigrationJob"
    SET status = 'COMPLETED', "updatedAt" = NOW(), "pauseReason" = NULL, "resumeAfter" = NULL
    WHERE id = ${jobId}
      AND status = 'RUNNING'
      AND NOT EXISTS (
        SELECT 1 FROM "MigrationItem"
        WHERE "jobId" = ${jobId}
          AND status IN ('PENDING', 'SUBSCRIBING_TARGET', 'TARGET_SUBSCRIBED', 'UNSUBSCRIBING_SOURCE')
      )
  `;
  if (Number(finalized) > 0) {
    await prisma.workspace.update({
      where: { id: job.workspaceId },
      data: { lastActiveAt: new Date() },
    });
    await emit(jobId, publish);
    await notify(job.workspaceId, "COMPLETED").catch(() => undefined);
  }
}

async function assertSnapshots(
  job: MigrationJob,
  quotaScope: string,
  youtube: YouTubePorts,
  publish: (event: MigrationProgressEvent) => Promise<void>,
  scheduleResume: MigrationRunOptions["scheduleResume"],
  notify: MigrationRunOptions["notify"]
): Promise<boolean> {
  const rawSnaps = job.channelSnapshots;
  const checks: Array<{ connectionId: string | null; expected: string | null }> =
    rawSnaps && typeof rawSnaps === "object" && !Array.isArray(rawSnaps)
      ? Object.values(rawSnaps as Record<string, { connectionId: string; youtubeChannelId: string }>).map(
          (snap) => ({ connectionId: snap.connectionId, expected: snap.youtubeChannelId })
        )
      : [
          { connectionId: job.sourceConnectionId, expected: job.sourceYoutubeChannelId },
          { connectionId: job.targetConnectionId, expected: job.targetYoutubeChannelId },
        ];
  for (const check of checks) {
    if (!check.connectionId || !check.expected) continue;
    try {
      const reserved = await reserveProjectQuota(quotaScope, LIST_UNITS);
      if (!reserved.ok) {
        await pause(job, "PROJECT_QUOTA", reserved.resumeAfter, publish, scheduleResume, notify);
        return false;
      }
      const token = await youtube.getAccessToken(check.connectionId);
      const actual = await youtube.getMyChannelId(token);
      if (actual !== check.expected) {
        await pause(job, "AUTH_EXPIRED", null, publish, scheduleResume, notify);
        return false;
      }
    } catch (err) {
      if (err instanceof AccountRevokedError) {
        await prisma.accountConnection.update({
          where: { id: check.connectionId },
          data: { status: "REVOKED", tokenStatus: "REVOKED" },
        });
        await pause(job, "AUTH_EXPIRED", null, publish, scheduleResume, notify);
        return false;
      }
      if (err instanceof QuotaExceededError) {
        const resumeAfter = await markProjectQuotaExhausted(quotaScope);
        await pause(job, "PROJECT_QUOTA", resumeAfter, publish, scheduleResume, notify);
        return false;
      }
      throw err;
    }
  }
  return true;
}

async function advanceItem(
  job: MigrationJob,
  item: MigrationItem,
  quotaScope: string,
  youtube: YouTubePorts,
  publish: (event: MigrationProgressEvent) => Promise<void>,
  scheduleResume: MigrationRunOptions["scheduleResume"],
  notify: MigrationRunOptions["notify"]
): Promise<StepResult> {
  const sourceRef = resolveSlot(job, item.sourceSlot);
  const targetRef = resolveSlot(job, item.targetSlot);
  if (item.status === "PENDING" && item.action !== "UNSUBSCRIBE_ONLY") {
    if (!targetRef) {
      await failItem(job.id, item.id, "Target account snapshot is missing.");
      return "item-done";
    }
    const cap = await reserveAccountInsert(targetRef.youtubeChannelId);
    if (!cap.ok) {
      await pause(job, "ACCOUNT_CAP", cap.resumeAfter, publish, scheduleResume, notify);
      return "paused";
    }
    const quota = await reserveProjectQuota(quotaScope, INSERT_UNITS);
    if (!quota.ok) {
      await pause(job, "PROJECT_QUOTA", quota.resumeAfter, publish, scheduleResume, notify);
      return "paused";
    }
    await touch(item.id, { status: "SUBSCRIBING_TARGET" });
    return "continue";
  }

  if (item.status === "SUBSCRIBING_TARGET") {
    if (!targetRef) {
      await failItem(job.id, item.id, "Target account is no longer connected.");
      return "item-done";
    }
    try {
      const listed = await reserveProjectQuota(quotaScope, LIST_UNITS);
      if (!listed.ok) {
        await pause(job, "PROJECT_QUOTA", listed.resumeAfter, publish, scheduleResume, notify);
        return "paused";
      }
      const token = await youtube.getAccessToken(targetRef.connectionId);
      if (!(await isRunning(job.id))) return "stopped";
      let targetSubscriptionId: string | null = null;
      let duplicate = false;
      const existing = await youtube.findSubscription(token, item.ytChannelId);
      if (existing) {
        targetSubscriptionId = existing.ytSubscriptionId;
        duplicate = true;
      } else {
        if (!(await isRunning(job.id))) return "stopped";
        const inserted = await youtube.insertSubscription(token, item.ytChannelId);
        targetSubscriptionId = inserted.ytSubscriptionId;
      }
      await mirrorTarget(job, item, targetRef.connectionId, targetSubscriptionId);
      if (item.action === "COPY_ONLY") {
        await finishItem(
          job,
          item.id,
          duplicate ? "SKIPPED_DUPLICATE" : "COMPLETED",
          targetSubscriptionId
        );
        await emit(job.id, publish, item.channelTitle);
        return "item-done";
      }
      await touch(item.id, {
        status: "TARGET_SUBSCRIBED",
        targetSubscriptionId,
        lastError: null,
      });
      return "continue";
    } catch (err) {
      return handleYouTubeError(
        err, job, item, quotaScope, youtube, publish, scheduleResume, notify, "target", sourceRef, targetRef
      );
    }
  }

  if (item.status === "PENDING" && item.action === "UNSUBSCRIBE_ONLY") {
    const quota = await reserveProjectQuota(quotaScope, DELETE_UNITS);
    if (!quota.ok) {
      await pause(job, "PROJECT_QUOTA", quota.resumeAfter, publish, scheduleResume, notify);
      return "paused";
    }
    await touch(item.id, { status: "UNSUBSCRIBING_SOURCE" });
    return "continue";
  }

  if (item.status === "TARGET_SUBSCRIBED") {
    if (item.action !== "MOVE") {
      await finishItem(job, item.id, "COMPLETED", item.targetSubscriptionId);
      await emit(job.id, publish, item.channelTitle);
      return "item-done";
    }
    if (!item.targetSubscriptionId) {
      if (!targetRef) {
        await failItem(job.id, item.id, "Target account is no longer connected.");
        return "item-done";
      }
      const listed = await reserveProjectQuota(quotaScope, LIST_UNITS);
      if (!listed.ok) {
        await pause(job, "PROJECT_QUOTA", listed.resumeAfter, publish, scheduleResume, notify);
        return "paused";
      }
      const token = await youtube.getAccessToken(targetRef.connectionId);
      const found = await youtube.findSubscription(token, item.ytChannelId);
      if (!found) {
        await failItem(
          job.id,
          item.id,
          "Refusing to unsubscribe the source because the target subscription is not live."
        );
        await emit(job.id, publish, item.channelTitle);
        return "item-done";
      }
      await touch(item.id, { targetSubscriptionId: found.ytSubscriptionId });
      await mirrorTarget(job, item, targetRef.connectionId, found.ytSubscriptionId);
    }
    if (!(await isRunning(job.id))) return "stopped";
    const quota = await reserveProjectQuota(quotaScope, DELETE_UNITS);
    if (!quota.ok) {
      await pause(job, "PROJECT_QUOTA", quota.resumeAfter, publish, scheduleResume, notify);
      return "paused";
    }
    await touch(item.id, { status: "UNSUBSCRIBING_SOURCE" });
    return "continue";
  }

  if (item.status === "UNSUBSCRIBING_SOURCE") {
    if (!sourceRef) {
      await failItem(job.id, item.id, "Source account is no longer connected.");
      return "item-done";
    }
    try {
      const token = await youtube.getAccessToken(sourceRef.connectionId);
      if (!(await isRunning(job.id))) return "stopped";
      let sourceId = item.sourceSubscriptionId;
      if (!sourceId) {
        const listed = await reserveProjectQuota(quotaScope, LIST_UNITS);
        if (!listed.ok) {
          await pause(job, "PROJECT_QUOTA", listed.resumeAfter, publish, scheduleResume, notify);
          return "paused";
        }
        const found = await youtube.findSubscription(token, item.ytChannelId);
        if (!found) {
          await dropSource(job, item);
          await finishItem(job, item.id, "COMPLETED", item.targetSubscriptionId);
          await emit(job.id, publish, item.channelTitle);
          return "item-done";
        }
        sourceId = found.ytSubscriptionId;
        await touch(item.id, { sourceSubscriptionId: sourceId });
      }
      if (!(await isRunning(job.id))) return "stopped";
      await youtube.deleteSubscription(token, sourceId);
      await dropSource(job, item);
      await finishItem(job, item.id, "COMPLETED", item.targetSubscriptionId);
      await emit(job.id, publish, item.channelTitle);
      return "item-done";
    } catch (err) {
      if (err instanceof SubscriptionNotFoundError) {
        const listed = await reserveProjectQuota(quotaScope, LIST_UNITS);
        if (!listed.ok) {
          await pause(job, "PROJECT_QUOTA", listed.resumeAfter, publish, scheduleResume, notify);
          return "paused";
        }
        const token = await youtube.getAccessToken(sourceRef.connectionId);
        const found = await youtube.findSubscription(token, item.ytChannelId);
        if (!found) {
          await dropSource(job, item);
          await finishItem(job, item.id, "COMPLETED", item.targetSubscriptionId);
          await emit(job.id, publish, item.channelTitle);
          return "item-done";
        }
        await touch(item.id, { sourceSubscriptionId: found.ytSubscriptionId });
        if (!(await isRunning(job.id))) return "stopped";
        const again = await reserveProjectQuota(quotaScope, DELETE_UNITS);
        if (!again.ok) {
          await pause(job, "PROJECT_QUOTA", again.resumeAfter, publish, scheduleResume, notify);
          return "paused";
        }
        await youtube.deleteSubscription(token, found.ytSubscriptionId);
        await dropSource(job, item);
        await finishItem(job, item.id, "COMPLETED", item.targetSubscriptionId);
        await emit(job.id, publish, item.channelTitle);
        return "item-done";
      }
      return handleYouTubeError(
        err, job, item, quotaScope, youtube, publish, scheduleResume, notify, "source", sourceRef, targetRef
      );
    }
  }

  return "item-done";
}

async function handleYouTubeError(
  err: unknown,
  job: MigrationJob,
  item: MigrationItem,
  quotaScope: string,
  youtube: YouTubePorts,
  publish: (event: MigrationProgressEvent) => Promise<void>,
  scheduleResume: MigrationRunOptions["scheduleResume"],
  notify: MigrationRunOptions["notify"],
  side: "target" | "source",
  sourceRef: { connectionId: string; youtubeChannelId: string } | null,
  targetRef: { connectionId: string; youtubeChannelId: string } | null
): Promise<StepResult> {
  if (err instanceof DuplicateSubscriptionError) {
    const connectionId = (side === "target" ? targetRef : sourceRef)?.connectionId ?? null;
    if (!connectionId) {
      await failItem(job.id, item.id, err.message);
      return "item-done";
    }
    const listed = await reserveProjectQuota(quotaScope, LIST_UNITS);
    if (!listed.ok) {
      await pause(job, "PROJECT_QUOTA", listed.resumeAfter, publish, scheduleResume, notify);
      return "paused";
    }
    const token = await youtube.getAccessToken(connectionId);
    const found = await youtube.findSubscription(token, item.ytChannelId);
    if (!found) {
      await failItem(job.id, item.id, "YouTube reported a duplicate subscription that could not be verified.");
      return "item-done";
    }
    if (targetRef) {
      await mirrorTarget(job, item, targetRef.connectionId, found.ytSubscriptionId);
    }
    if (item.action === "COPY_ONLY") {
      await finishItem(job, item.id, "SKIPPED_DUPLICATE", found.ytSubscriptionId);
    } else {
      await touch(item.id, {
        status: "TARGET_SUBSCRIBED",
        targetSubscriptionId: found.ytSubscriptionId,
        lastError: null,
      });
      return "continue";
    }
    await emit(job.id, publish, item.channelTitle);
    return "item-done";
  }
  if (err instanceof QuotaExceededError) {
    const resumeAfter = await markProjectQuotaExhausted(quotaScope);
    await pause(job, "PROJECT_QUOTA", resumeAfter, publish, scheduleResume, notify);
    return "paused";
  }
  if (err instanceof AccountRevokedError) {
    const connectionId = (side === "target" ? targetRef : sourceRef)?.connectionId;
    if (connectionId) {
      await prisma.accountConnection.update({
        where: { id: connectionId },
        data: { status: "REVOKED", tokenStatus: "REVOKED" },
      });
    }
    await touch(item.id, { lastError: err.message });
    await pause(job, "AUTH_EXPIRED", null, publish, scheduleResume, notify);
    return "paused";
  }
  if (err instanceof UnrecoverableYouTubeError) {
    await failItem(job.id, item.id, err.message);
    await emit(job.id, publish, item.channelTitle);
    return "item-done";
  }
  throw err;
}

async function pause(
  job: MigrationJob,
  code: PauseReason,
  resumeAfter: Date | null,
  publish: (event: MigrationProgressEvent) => Promise<void>,
  scheduleResume: MigrationRunOptions["scheduleResume"],
  notify: MigrationRunOptions["notify"]
): Promise<void> {
  const status = code === "AUTH_EXPIRED" ? "PAUSED_AUTH" : "PAUSED_QUOTA";
  await prisma.migrationJob.updateMany({
    where: { id: job.id, status: "RUNNING" },
    data: { status, pauseReason: code, resumeAfter },
  });
  await syncCounts(job.id);
  await emit(job.id, publish);
  if (code !== "AUTH_EXPIRED" && resumeAfter && scheduleResume) {
    await scheduleResume(job.id, job.workspaceId, resumeAfter);
  }
  if (code === "AUTH_EXPIRED" && notify) {
    await notify(job.workspaceId, "AUTH_EXPIRED").catch(() => undefined);
  }
}

async function finishItem(
  job: MigrationJob,
  itemId: string,
  status: "COMPLETED" | "SKIPPED_DUPLICATE",
  targetSubscriptionId: string | null
): Promise<void> {
  await prisma.migrationItem.update({
    where: { id: itemId },
    data: { status, targetSubscriptionId, lastError: null },
  });
  if (status === "COMPLETED" && getEnv().BILLING_ENABLED) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: job.workspaceId },
      select: { plan: true },
    });
    if (workspace?.plan === "FREE" && getEnv().AUTH_MODE !== "byok") {
      await prisma.workspace.update({
        where: { id: job.workspaceId },
        data: { freeChannelsUsed: { increment: 1 } },
      });
    }
  }
  await syncCounts(job.id);
}

async function failItem(jobId: string, itemId: string, message: string): Promise<void> {
  await prisma.migrationItem.update({
    where: { id: itemId },
    data: { status: "FAILED", lastError: message },
  });
  await syncCounts(jobId);
}

async function touch(
  itemId: string,
  data: {
    status?: MigrationItem["status"];
    targetSubscriptionId?: string | null;
    sourceSubscriptionId?: string | null;
    lastError?: string | null;
  }
): Promise<void> {
  await prisma.migrationItem.update({
    where: { id: itemId },
    data: { ...data, attempts: { increment: 1 } },
  });
}

async function isRunning(jobId: string): Promise<boolean> {
  const job = await prisma.migrationJob.findUnique({
    where: { id: jobId },
    select: { status: true },
  });
  return job?.status === "RUNNING";
}

async function syncCounts(jobId: string): Promise<void> {
  const items = await prisma.migrationItem.findMany({
    where: { jobId },
    select: { status: true },
  });
  const completedItems = items.filter(
    (item) => item.status === "COMPLETED" || item.status === "SKIPPED_DUPLICATE"
  ).length;
  const failedItems = items.filter((item) => item.status === "FAILED").length;
  await prisma.migrationJob.update({
    where: { id: jobId },
    data: { completedItems, failedItems },
  });
}

async function emit(
  jobId: string,
  publish: (event: MigrationProgressEvent) => Promise<void>,
  currentChannelTitle?: string
): Promise<void> {
  const job = await prisma.migrationJob.findUnique({ where: { id: jobId } });
  if (!job) return;
  const event: MigrationProgressEvent = {
    jobId: job.id,
    status: job.status,
    totalItems: job.totalItems,
    completedItems: job.completedItems,
    failedItems: job.failedItems,
    pauseCode: job.pauseReason,
    pauseReason: job.pauseReason
      ? pauseMessage(job.pauseReason, job.completedItems, job.totalItems, job.resumeAfter)
      : null,
    resumeAfter: job.resumeAfter?.toISOString() ?? null,
    currentChannelTitle,
  };
  await publish(event).catch(() => undefined);
}

async function mirrorTarget(
  job: MigrationJob,
  item: MigrationItem,
  targetConnectionId: string,
  targetSubscriptionId: string
) {
  const target = await prisma.accountConnection.findUnique({ where: { id: targetConnectionId } });
  if (!target) return;
  const source = await prisma.workspaceSubscription.findFirst({
    where: { workspaceId: job.workspaceId, slot: item.sourceSlot, ytChannelId: item.ytChannelId },
  });
  await prisma.workspaceSubscription.upsert({
    where: {
      accountConnectionId_ytChannelId: {
        accountConnectionId: target.id,
        ytChannelId: item.ytChannelId,
      },
    },
    create: {
      workspaceId: job.workspaceId,
      accountConnectionId: target.id,
      slot: target.slot,
      ytChannelId: item.ytChannelId,
      ytSubscriptionId: targetSubscriptionId,
      channelTitle: item.channelTitle,
      channelAvatarUrl: source?.channelAvatarUrl ?? null,
      aiCategory: source?.aiCategory ?? null,
      manualCategory: source?.manualCategory ?? null,
      folderName: source?.manualCategory ?? source?.aiCategory ?? source?.folderName ?? "Uncategorized",
      aiRationale: source?.aiRationale ?? null,
      aiConfidence: source?.aiConfidence ?? null,
    },
    update: { ytSubscriptionId: targetSubscriptionId },
  });
}

async function dropSource(job: MigrationJob, item: MigrationItem) {
  await prisma.workspaceSubscription.deleteMany({
    where: { workspaceId: job.workspaceId, slot: item.sourceSlot, ytChannelId: item.ytChannelId },
  });
}

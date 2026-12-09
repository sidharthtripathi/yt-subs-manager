import type { IngestJob } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { publishJobEvent } from "@/server/realtime/job-events";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService } from "@/server/services/youtube.service";
import { rssService } from "@/server/services/rss.service";
import { categorizerService } from "@/server/services/categorizer.service";
import { AccountRevokedError, AiProviderError } from "@/lib/errors";
import type { IngestProgressEvent } from "@/lib/schemas";
import { QUEUES } from "@/server/queue/boss";
import type { IngestQueuePayload } from "@/server/queue/queues";

function resolvedFolder(manual: string | null, ai: string | null): string {
  return manual ?? ai ?? "Uncategorized";
}

async function publishIngest(job: IngestJob, event: IngestProgressEvent): Promise<void> {
  await prisma.ingestJob.update({
    where: { id: job.id },
    data: {
      message: event.message,
      totalChannels: event.totalChannels ?? job.totalChannels,
      processedChannels: event.processedChannels ?? job.processedChannels,
      folderCount: event.folderCount ?? job.folderCount,
      degradedReasons: event.degradedReasons ?? job.degradedReasons ?? [],
      phase:
        event.phase === "COMPLETED"
          ? "DONE"
          : event.phase === "RSS"
            ? "RSS"
            : event.phase === "AI_PASS_1" || event.phase === "AI_PASS_2" || event.phase === "SAVING"
              ? "AI"
              : "SUBSCRIPTIONS",
      status: event.phase === "ERROR" ? "FAILED" : event.phase === "COMPLETED" ? "COMPLETED" : "RUNNING",
    },
  });
  await publishJobEvent({ stream: "ingest", ...event });
}

export async function processRawIngest(ingestJobId: string): Promise<void> {
  const job = await prisma.ingestJob.findUnique({ where: { id: ingestJobId } });
  if (!job) return;

  const accounts = await prisma.accountConnection.findMany({
    where: { workspaceId: job.workspaceId, status: "CONNECTED" },
  });
  if (accounts.length === 0) {
    await publishIngest(job, {
      jobId: job.id,
      phase: "ERROR",
      message: "No connected YouTube accounts with initialized channels found.",
    });
    return;
  }

  await publishIngest(job, {
    jobId: job.id,
    phase: "SUBSCRIPTIONS",
    message: "Fetching subscriptions from connected YouTube accounts...",
  });

  let total = 0;
  for (const account of accounts) {
    let items;
    try {
      const accessToken = await oauthService.getValidAccessToken(account.id);
      items = await youtubeService.listAllSubscriptions(accessToken);
    } catch (err) {
      if (err instanceof AccountRevokedError) {
        await prisma.accountConnection.update({
          where: { id: account.id },
          data: { status: "REVOKED", tokenStatus: "REVOKED" },
        });
      }
      throw err;
    }

    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.ytChannelId);
      const existing = await prisma.workspaceSubscription.findUnique({
        where: {
          accountConnectionId_ytChannelId: {
            accountConnectionId: account.id,
            ytChannelId: item.ytChannelId,
          },
        },
      });
      const folderName = resolvedFolder(existing?.manualCategory ?? null, existing?.aiCategory ?? null);
      await prisma.workspaceSubscription.upsert({
        where: {
          accountConnectionId_ytChannelId: {
            accountConnectionId: account.id,
            ytChannelId: item.ytChannelId,
          },
        },
        create: {
          workspaceId: job.workspaceId,
          accountConnectionId: account.id,
          slot: account.slot,
          ytChannelId: item.ytChannelId,
          ytSubscriptionId: item.ytSubscriptionId,
          channelTitle: item.title,
          channelAvatarUrl: item.avatarUrl,
          folderName,
        },
        update: {
          ytSubscriptionId: item.ytSubscriptionId,
          channelTitle: item.title,
          channelAvatarUrl: item.avatarUrl,
          folderName,
        },
      });
    }

    await prisma.workspaceSubscription.deleteMany({
      where: {
        accountConnectionId: account.id,
        ytChannelId: { notIn: Array.from(seen) },
      },
    });
    total += items.length;
  }

  await publishIngest(job, {
    jobId: job.id,
    phase: "COMPLETED",
    message: `Imported ${total} subscriptions. Search and stage them now, or run Auto-Organize.`,
    totalChannels: total,
    processedChannels: total,
  });
}

export async function processAiCategorize(ingestJobId: string): Promise<void> {
  const job = await prisma.ingestJob.findUnique({ where: { id: ingestJobId } });
  if (!job) return;
  const degraded = new Set<string>(
    Array.isArray(job.degradedReasons) ? (job.degradedReasons as string[]) : []
  );

  const subs = await prisma.workspaceSubscription.findMany({ where: { workspaceId: job.workspaceId } });
  const unique = new Map<string, { ytChannelId: string; title: string; avatarUrl: string | null; description: string }>();
  for (const sub of subs) {
    if (!unique.has(sub.ytChannelId)) {
      unique.set(sub.ytChannelId, {
        ytChannelId: sub.ytChannelId,
        title: sub.channelTitle,
        avatarUrl: sub.channelAvatarUrl,
        description: "",
      });
    }
  }

  await publishIngest(job, {
    jobId: job.id,
    phase: "RSS",
    message: `Reading public RSS feeds for ${unique.size} channels...`,
    totalChannels: unique.size,
    processedChannels: 0,
  });

  const cacheStatus = await rssService.ensureChannelsCached(Array.from(unique.values()), {
    forceRefresh: job.forceRefresh,
    onProgress: (processed, total) => {
      void publishIngest(job, {
        jobId: job.id,
        phase: "RSS",
        message: `Reading recent uploads (${processed}/${total} channels)...`,
        totalChannels: total,
        processedChannels: processed,
      }).catch(() => undefined);
    },
  });

  const failedRss = await prisma.channelCache.count({
    where: { ytChannelId: { in: Array.from(unique.keys()) }, rssStatus: "FAILED" },
  });
  if (failedRss > 0) {
    degraded.add("RSS_PARTIAL_FAILURE");
  }

  const caches = await prisma.channelCache.findMany({
    where: { ytChannelId: { in: Array.from(unique.keys()) } },
  });
  const cacheById = new Map(caches.map((row) => [row.ytChannelId, row]));

  const needsAi = Array.from(unique.values())
    .filter((ch) => cacheStatus.get(ch.ytChannelId)?.needsPass1)
    .map((ch) => ({
      ytChannelId: ch.ytChannelId,
      title: ch.title,
      description: cacheById.get(ch.ytChannelId)?.description ?? "",
      recentVideos: cacheStatus.get(ch.ytChannelId)?.videos ?? [],
    }));

  try {
    if (needsAi.length > 0) {
      await publishIngest(job, {
        jobId: job.id,
        phase: "AI_PASS_1",
        message: `Grouping ${needsAi.length} channels...`,
        totalChannels: needsAi.length,
        degradedReasons: Array.from(degraded),
      });
      await categorizerService.classifyPass1Uncached(needsAi);
    }

    const refreshed = await prisma.channelCache.findMany({
      where: { ytChannelId: { in: Array.from(unique.keys()) } },
    });
    const refreshedMap = new Map(refreshed.map((row) => [row.ytChannelId, row]));
    const rawCounts = new Map<string, number>();
    for (const id of unique.keys()) {
      const raw = refreshedMap.get(id)?.rawCategory || "Uncategorized";
      rawCounts.set(raw, (rawCounts.get(raw) ?? 0) + 1);
    }

    await publishIngest(job, {
      jobId: job.id,
      phase: "AI_PASS_2",
      message: "Consolidating folder names...",
      totalChannels: unique.size,
      degradedReasons: Array.from(degraded),
    });
    const folderMap = await categorizerService.normalizeFoldersPass2(
      Array.from(rawCounts.entries()).map(([rawCategory, channelCount]) => ({ rawCategory, channelCount }))
    );

    await publishIngest(job, {
      jobId: job.id,
      phase: "SAVING",
      message: "Saving folders...",
      totalChannels: unique.size,
      degradedReasons: Array.from(degraded),
    });

    for (const sub of subs) {
      const cached = refreshedMap.get(sub.ytChannelId);
      const raw = cached?.rawCategory || "Uncategorized";
      const aiCategory = folderMap.get(raw) ?? raw;
      await prisma.workspaceSubscription.update({
        where: { id: sub.id },
        data: {
          aiCategory,
          aiRationale: cached?.aiRationale ?? null,
          aiConfidence: cached?.aiConfidence ?? null,
          folderName: resolvedFolder(sub.manualCategory, aiCategory),
        },
      });
    }

    await publishIngest(job, {
      jobId: job.id,
      phase: "COMPLETED",
      message:
        failedRss > 0
          ? `Organized ${unique.size} channels. Previews unavailable for ${failedRss} channels — Retry.`
          : `Organized ${unique.size} channels into ${new Set(folderMap.values()).size} folders.`,
      totalChannels: unique.size,
      processedChannels: unique.size,
      folderCount: new Set(folderMap.values()).size,
      degradedReasons: Array.from(degraded),
    });
  } catch (err) {
    const code = err instanceof AiProviderError ? err.message : err instanceof Error ? err.message : "AI_PROVIDER_ERROR";
    degraded.add(code);
    await publishIngest(job, {
      jobId: job.id,
      phase: "COMPLETED",
      message: "Auto-Organize could not finish. Channels stay usable in Raw Mode.",
      totalChannels: unique.size,
      degradedReasons: Array.from(degraded),
    });
  }
}

export async function startIngestWorkers(boss: {
  work: (name: string, options: { localConcurrency: number }, handler: (jobs: Array<{ data: IngestQueuePayload }>) => Promise<void>) => Promise<string>;
}): Promise<void> {
  await boss.work(QUEUES.ingest, { localConcurrency: 5 }, async (jobs) => {
    for (const job of jobs) {
      try {
        await processRawIngest(job.data.ingestJobId);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Ingest failed unexpectedly";
        await publishJobEvent({
          stream: "ingest",
          jobId: job.data.ingestJobId,
          phase: "ERROR",
          message,
        }).catch(() => undefined);
        throw err;
      }
    }
  });
  await boss.work(QUEUES.aiCategorize, { localConcurrency: 2 }, async (jobs) => {
    for (const job of jobs) {
      await processAiCategorize(job.data.ingestJobId);
    }
  });
}

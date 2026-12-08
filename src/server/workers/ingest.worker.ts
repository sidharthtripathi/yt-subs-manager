import { Worker, type Job } from "bullmq";
import { prisma } from "@/server/db/prisma";
import { createRedisConnection, getRedis } from "@/server/queue/redis";
import { ingestChannelKey, type IngestJobData } from "@/server/queue/queues";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService, type YouTubeSubscriptionItem } from "@/server/services/youtube.service";
import { rssService } from "@/server/services/rss.service";
import { categorizerService } from "@/server/services/categorizer.service";
import { AccountRevokedError } from "@/lib/errors";
import type { IngestProgressEvent, Slot } from "@/lib/schemas";

async function publishProgress(jobId: string, event: IngestProgressEvent): Promise<void> {
  const redis = getRedis();
  const payload = JSON.stringify(event);
  await redis.set(`ingest_state:${jobId}`, payload, "EX", 3600);
  await redis.publish(ingestChannelKey(jobId), payload);
}

export async function processIngestJob(
  jobId: string,
  data: IngestJobData
): Promise<{ totalChannels: number; folderCount: number }> {
  const { workspaceId, forceRefresh } = data;

  const accounts = await prisma.accountConnection.findMany({
    where: { workspaceId, status: "CONNECTED" },
  });

  if (accounts.length === 0) {
    await publishProgress(jobId, {
      jobId,
      phase: "ERROR",
      message: "No connected YouTube accounts with initialized channels found.",
    });
    return { totalChannels: 0, folderCount: 0 };
  }

  await publishProgress(jobId, {
    jobId,
    phase: "SUBSCRIPTIONS",
    message: "Fetching subscriptions from connected YouTube accounts...",
  });

  const subsBySlot = new Map<Slot, YouTubeSubscriptionItem[]>();

  for (const acc of accounts) {
    try {
      const accessToken = await oauthService.getValidAccessToken(acc.id);
      const items = await youtubeService.listAllSubscriptions(accessToken);
      subsBySlot.set(acc.slot, items);
    } catch (err) {
      if (err instanceof AccountRevokedError) {
        await prisma.accountConnection.update({
          where: { id: acc.id },
          data: { status: "REVOKED" },
        });
      }
      throw err;
    }
  }

  const allSubItems: Array<{ slot: Slot; item: YouTubeSubscriptionItem }> = [];
  for (const [slot, items] of subsBySlot.entries()) {
    for (const item of items) {
      allSubItems.push({ slot, item });
    }
  }

  const uniqueChannels = new Map<
    string,
    { ytChannelId: string; title: string; avatarUrl: string | null; description: string }
  >();
  for (const { item } of allSubItems) {
    if (!uniqueChannels.has(item.ytChannelId)) {
      uniqueChannels.set(item.ytChannelId, {
        ytChannelId: item.ytChannelId,
        title: item.title,
        avatarUrl: item.avatarUrl,
        description: item.description,
      });
    }
  }

  const totalUnique = uniqueChannels.size;
  await publishProgress(jobId, {
    jobId,
    phase: "RSS",
    message: `Fetched ${totalUnique} unique channels. Reading recent uploads via RSS (0 API quota)...`,
    totalChannels: totalUnique,
    processedChannels: 0,
  });

  const cacheStatusMap = await rssService.ensureChannelsCached(
    Array.from(uniqueChannels.values()),
    {
      forceRefresh,
      onProgress: (processed, total) => {
        void publishProgress(jobId, {
          jobId,
          phase: "RSS",
          message: `Reading recent uploads (${processed}/${total} channels)...`,
          totalChannels: total,
          processedChannels: processed,
        }).catch(() => undefined);
      },
    }
  );

  const uncachedForAi = Array.from(uniqueChannels.values())
    .filter((ch) => cacheStatusMap.get(ch.ytChannelId)?.needsPass1)
    .map((ch) => ({
      ytChannelId: ch.ytChannelId,
      title: ch.title,
      description: ch.description,
      recentVideos: cacheStatusMap.get(ch.ytChannelId)?.videos ?? [],
    }));

  if (uncachedForAi.length > 0) {
    await publishProgress(jobId, {
      jobId,
      phase: "AI_PASS_1",
      message: `Analyzing recent uploads for ${uncachedForAi.length} channels with Gemini...`,
      totalChannels: uncachedForAi.length,
      processedChannels: 0,
    });

    await categorizerService.classifyPass1Uncached(uncachedForAi, (completed, total) => {
      void publishProgress(jobId, {
        jobId,
        phase: "AI_PASS_1",
        message: `Analyzed ${completed}/${total} channels...`,
        totalChannels: total,
        processedChannels: completed,
      }).catch(() => undefined);
    });
  }

  const channelCaches = await prisma.channelCache.findMany({
    where: { ytChannelId: { in: Array.from(uniqueChannels.keys()) } },
  });
  const cacheById = new Map(channelCaches.map((c) => [c.ytChannelId, c]));

  const rawCounts = new Map<string, number>();
  for (const chId of uniqueChannels.keys()) {
    const rawCat = cacheById.get(chId)?.rawCategory || "Uncategorized / Inactive";
    rawCounts.set(rawCat, (rawCounts.get(rawCat) ?? 0) + 1);
  }

  await publishProgress(jobId, {
    jobId,
    phase: "AI_PASS_2",
    message: "Organizing channels into clean, non-overlapping folders...",
    totalChannels: totalUnique,
  });

  const folderMap = await categorizerService.normalizeFoldersPass2(
    Array.from(rawCounts.entries()).map(([rawCategory, channelCount]) => ({
      rawCategory,
      channelCount,
    }))
  );

  await publishProgress(jobId, {
    jobId,
    phase: "SAVING",
    message: "Saving workspace folder tree...",
    totalChannels: totalUnique,
  });

  await prisma.$transaction(async (tx) => {
    await tx.workspaceSubscription.deleteMany({
      where: { workspaceId },
    });

    if (allSubItems.length > 0) {
      await tx.workspaceSubscription.createMany({
        data: allSubItems.map(({ slot, item }) => {
          const cached = cacheById.get(item.ytChannelId);
          const rawCat = cached?.rawCategory || "Uncategorized / Inactive";
          const folderName = folderMap.get(rawCat) ?? rawCat;
          return {
            workspaceId,
            slot,
            ytChannelId: item.ytChannelId,
            ytSubscriptionId: item.ytSubscriptionId,
            channelTitle: item.title,
            channelAvatarUrl: item.avatarUrl,
            folderName,
            aiRationale: cached?.aiRationale ?? null,
            aiConfidence: cached?.aiConfidence ?? "low",
          };
        }),
      });
    }
  });

  const distinctFolders = new Set(folderMap.values());
  await publishProgress(jobId, {
    jobId,
    phase: "COMPLETED",
    message: `Fetched ${totalUnique} channels → Grouped into ${distinctFolders.size} folders`,
    totalChannels: totalUnique,
    processedChannels: totalUnique,
    folderCount: distinctFolders.size,
  });

  return { totalChannels: totalUnique, folderCount: distinctFolders.size };
}

export function startIngestWorker(): Worker<IngestJobData> {
  return new Worker<IngestJobData>(
    "subsplit-ingest",
    async (job: Job<IngestJobData>) => {
      try {
        return await processIngestJob(String(job.id), job.data);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Ingest failed unexpectedly";
        await publishProgress(String(job.id), {
          jobId: String(job.id),
          phase: "ERROR",
          message,
        }).catch(() => undefined);
        throw err;
      }
    },
    {
      connection: createRedisConnection(),
      concurrency: 5,
    }
  );
}

import { NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { handleApiError } from "@/server/middleware/apiError";
import type { ChannelNodeDTO, VideoPreview } from "@/lib/schemas";

export async function GET() {
  try {
    const workspace = await requireWorkspaceSession();
    const subs = await prisma.workspaceSubscription.findMany({
      where: { workspaceId: workspace.id },
      orderBy: [{ folderName: "asc" }, { channelTitle: "asc" }],
    });

    const channelIds = Array.from(new Set(subs.map((sub) => sub.ytChannelId)));
    const caches = await prisma.channelCache.findMany({
      where: { ytChannelId: { in: channelIds } },
    });
    const cacheById = new Map(caches.map((cache) => [cache.ytChannelId, cache]));
    const channelMap = new Map<string, ChannelNodeDTO>();

    for (const sub of subs) {
      const existing = channelMap.get(sub.ytChannelId);
      const cached = cacheById.get(sub.ytChannelId);
      const recentVideos = Array.isArray(cached?.recentVideosJson)
        ? (cached.recentVideosJson as unknown as VideoPreview[]).slice(0, 15)
        : [];
      const folderName = sub.manualCategory ?? sub.aiCategory ?? sub.folderName ?? "Uncategorized";
      const rssFailed = cached?.rssStatus === "FAILED";

      if (!existing) {
        channelMap.set(sub.ytChannelId, {
          ytChannelId: sub.ytChannelId,
          title: sub.channelTitle,
          avatarUrl: sub.channelAvatarUrl,
          folderName,
          aiRationale: sub.aiRationale,
          aiConfidence: sub.aiConfidence,
          recentVideos,
          rssFailed,
          ownedByA: sub.slot === "A",
          ownedByB: sub.slot === "B",
          ...(sub.slot === "A" ? { subIdA: sub.ytSubscriptionId } : {}),
          ...(sub.slot === "B" ? { subIdB: sub.ytSubscriptionId } : {}),
        });
      } else {
        if (sub.slot === "A") {
          existing.ownedByA = true;
          existing.subIdA = sub.ytSubscriptionId;
        } else {
          existing.ownedByB = true;
          existing.subIdB = sub.ytSubscriptionId;
        }
        existing.rssFailed = existing.rssFailed || rssFailed;
      }
    }

    const rssFailedCount = Array.from(channelMap.values()).filter((channel) => channel.rssFailed).length;
    return NextResponse.json({
      channels: Array.from(channelMap.values()),
      rssFailedCount,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

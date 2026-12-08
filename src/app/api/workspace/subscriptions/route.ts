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

    const channelIds = Array.from(new Set(subs.map((s) => s.ytChannelId)));
    const caches = await prisma.channelCache.findMany({
      where: { ytChannelId: { in: channelIds } },
    });
    const cacheById = new Map(caches.map((c) => [c.ytChannelId, c]));

    const channelMap = new Map<string, ChannelNodeDTO>();

    for (const sub of subs) {
      const existing = channelMap.get(sub.ytChannelId);
      const cached = cacheById.get(sub.ytChannelId);
      const recentVideos = Array.isArray(cached?.recentVideosJson)
        ? (cached.recentVideosJson as unknown as VideoPreview[]).slice(0, 15)
        : [];

      if (!existing) {
        channelMap.set(sub.ytChannelId, {
          ytChannelId: sub.ytChannelId,
          title: sub.channelTitle,
          avatarUrl: sub.channelAvatarUrl,
          folderName: sub.folderName,
          aiRationale: sub.aiRationale,
          aiConfidence: sub.aiConfidence,
          recentVideos,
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
      }
    }

    return NextResponse.json({
      channels: Array.from(channelMap.values()),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

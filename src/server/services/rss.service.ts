import { XMLParser } from "fast-xml-parser";
import pLimit from "p-limit";
import { prisma } from "@/server/db/prisma";
import type { VideoPreview } from "@/lib/schemas";

const RSS_CONCURRENCY = 15;
const RSS_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RSS_VIDEOS = 15;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: false,
});

interface RawRssEntry {
  "yt:videoId"?: string;
  id?: string;
  title?: string;
  published?: string;
  "media:group"?: {
    "media:description"?: string;
  };
}

export function parseYouTubeRssXml(xml: string): VideoPreview[] {
  const parsed = xmlParser.parse(xml) as {
    feed?: {
      entry?: RawRssEntry | RawRssEntry[];
    };
  };

  const rawEntries = parsed?.feed?.entry;
  if (!rawEntries) return [];

  const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries];
  const videos: VideoPreview[] = [];

  for (const entry of entries.slice(0, MAX_RSS_VIDEOS)) {
    const videoId =
      entry["yt:videoId"] ??
      (typeof entry.id === "string" ? entry.id.replace("yt:video:", "") : "");
    if (!videoId) continue;

    const rawDesc = entry["media:group"]?.["media:description"] ?? "";
    const description = typeof rawDesc === "string" ? rawDesc.slice(0, 400) : "";

    videos.push({
      videoId: String(videoId),
      title: String(entry.title ?? "Untitled Video"),
      description,
      publishedAt: String(entry.published ?? new Date().toISOString()),
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      url: `https://www.youtube.com/watch?v=${videoId}`,
    });
  }

  return videos;
}

export class RssService {
  async fetchChannelVideosFromRss(ytChannelId: string): Promise<VideoPreview[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RSS_TIMEOUT_MS);

    try {
      const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(
        ytChannelId
      )}`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { "User-Agent": "SubSplit/1.0 (RSS Reader)" },
      });

      if (!res.ok) {
        return [];
      }

      const xml = await res.text();
      return parseYouTubeRssXml(xml);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async ensureChannelsCached(
    channels: Array<{
      ytChannelId: string;
      title: string;
      avatarUrl: string | null;
      description: string;
    }>,
    options: { forceRefresh?: boolean; onProgress?: (processed: number, total: number) => void } = {}
  ): Promise<Map<string, { videos: VideoPreview[]; needsPass1: boolean }>> {
    const uniqueChannels = new Map<
      string,
      { ytChannelId: string; title: string; avatarUrl: string | null; description: string }
    >();
    for (const ch of channels) {
      if (!uniqueChannels.has(ch.ytChannelId)) {
        uniqueChannels.set(ch.ytChannelId, ch);
      }
    }

    const channelIds = Array.from(uniqueChannels.keys());
    const freshCutoff = new Date(Date.now() - CACHE_TTL_MS);

    const existingRows = options.forceRefresh
      ? []
      : await prisma.channelCache.findMany({
          where: {
            ytChannelId: { in: channelIds },
            rssFetchedAt: { gte: freshCutoff },
          },
        });

    const cachedMap = new Map(existingRows.map((row) => [row.ytChannelId, row]));
    const result = new Map<string, { videos: VideoPreview[]; needsPass1: boolean }>();

    const misses: Array<{
      ytChannelId: string;
      title: string;
      avatarUrl: string | null;
      description: string;
    }> = [];

    for (const ch of uniqueChannels.values()) {
      const cached = cachedMap.get(ch.ytChannelId);
      if (cached) {
        const videos = Array.isArray(cached.recentVideosJson)
          ? (cached.recentVideosJson as unknown as VideoPreview[])
          : [];
        const hasFreshAi = Boolean(
          cached.rawCategory && cached.aiClassifiedAt && cached.aiClassifiedAt >= freshCutoff
        );
        result.set(ch.ytChannelId, { videos, needsPass1: !hasFreshAi });
      } else {
        misses.push(ch);
      }
    }

    const limit = pLimit(RSS_CONCURRENCY);
    let processed = channelIds.length - misses.length;
    options.onProgress?.(processed, channelIds.length);

    await Promise.all(
      misses.map((ch) =>
        limit(async () => {
          const videos = await this.fetchChannelVideosFromRss(ch.ytChannelId);
          const now = new Date();

          await prisma.channelCache.upsert({
            where: { ytChannelId: ch.ytChannelId },
            create: {
              ytChannelId: ch.ytChannelId,
              title: ch.title,
              avatarUrl: ch.avatarUrl,
              description: ch.description.slice(0, 300),
              recentVideosJson: videos,
              rssFetchedAt: now,
            },
            update: {
              title: ch.title,
              avatarUrl: ch.avatarUrl,
              description: ch.description.slice(0, 300),
              recentVideosJson: videos,
              rssFetchedAt: now,
            },
          });

          result.set(ch.ytChannelId, { videos, needsPass1: true });
          processed += 1;
          options.onProgress?.(processed, channelIds.length);
        })
      )
    );

    return result;
  }
}

export const rssService = new RssService();

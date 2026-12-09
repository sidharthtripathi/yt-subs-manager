import {
  AccountRevokedError,
  DuplicateSubscriptionError,
  QuotaExceededError,
  SubscriptionNotFoundError,
  UnrecoverableYouTubeError,
} from "@/lib/errors";
import { nextPacificQuotaResume } from "@/server/services/pacific-time";

export interface YouTubeChannelProfile {
  ytChannelId: string;
  title: string;
  handle: string | null;
  avatarUrl: string | null;
}

export interface YouTubeSubscriptionItem {
  ytSubscriptionId: string;
  ytChannelId: string;
  title: string;
  description: string;
  avatarUrl: string | null;
}

interface GoogleApiErrorPayload {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

/** Next 00:05 America/Los_Angeles, when the YouTube daily quota window reopens. */
export function nextMidnightPacificTime(from = new Date()): Date {
  return nextPacificQuotaResume(from);
}

async function parseYouTubeError(res: Response): Promise<{
  status: number;
  reason: string;
  message: string;
}> {
  const payload = (await res.json().catch(() => ({}))) as GoogleApiErrorPayload;
  const reason = payload.error?.errors?.[0]?.reason ?? "";
  const message = payload.error?.message ?? `YouTube API error (${res.status})`;
  return { status: res.status, reason, message };
}

export class YouTubeService {
  private readonly baseUrl = "https://www.googleapis.com/youtube/v3";

  async getMyChannel(accessToken: string): Promise<YouTubeChannelProfile | null> {
    const url = `${this.baseUrl}/channels?part=snippet&mine=true`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (res.status === 401) {
      throw new AccountRevokedError();
    }
    if (!res.ok) {
      const { reason, message } = await parseYouTubeError(res);
      if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
        throw new QuotaExceededError(nextMidnightPacificTime(), message);
      }
      throw new UnrecoverableYouTubeError(message);
    }

    const data = (await res.json()) as {
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          customUrl?: string;
          thumbnails?: {
            default?: { url?: string };
            medium?: { url?: string };
          };
        };
      }>;
    };

    const first = data.items?.[0];
    if (!first) {
      return null;
    }

    return {
      ytChannelId: first.id,
      title: first.snippet?.title ?? "YouTube Channel",
      handle: first.snippet?.customUrl ?? null,
      avatarUrl:
        first.snippet?.thumbnails?.medium?.url ??
        first.snippet?.thumbnails?.default?.url ??
        null,
    };
  }

  async listAllSubscriptions(accessToken: string): Promise<YouTubeSubscriptionItem[]> {
    const results: YouTubeSubscriptionItem[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        part: "snippet",
        mine: "true",
        maxResults: "50",
        order: "alphabetical",
      });
      if (pageToken) {
        params.set("pageToken", pageToken);
      }

      const res = await fetch(`${this.baseUrl}/subscriptions?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (res.status === 401) {
        throw new AccountRevokedError();
      }
      if (!res.ok) {
        const { reason, message } = await parseYouTubeError(res);
        if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
          throw new QuotaExceededError(nextMidnightPacificTime(), message);
        }
        throw new UnrecoverableYouTubeError(message);
      }

      const data = (await res.json()) as {
        nextPageToken?: string;
        items?: Array<{
          id: string;
          snippet?: {
            title?: string;
            description?: string;
            resourceId?: { channelId?: string };
            thumbnails?: {
              default?: { url?: string };
              medium?: { url?: string };
            };
          };
        }>;
      };

      for (const item of data.items ?? []) {
        const channelId = item.snippet?.resourceId?.channelId;
        if (!channelId) continue;

        results.push({
          ytSubscriptionId: item.id,
          ytChannelId: channelId,
          title: item.snippet?.title ?? "Unknown Channel",
          description: (item.snippet?.description ?? "").slice(0, 300),
          avatarUrl:
            item.snippet?.thumbnails?.medium?.url ??
            item.snippet?.thumbnails?.default?.url ??
            null,
        });
      }

      pageToken = data.nextPageToken;
    } while (pageToken);

    return results;
  }

  async insertSubscription(
    accessToken: string,
    ytChannelId: string
  ): Promise<{ ytSubscriptionId: string | null }> {
    const res = await fetch(`${this.baseUrl}/subscriptions?part=snippet`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        snippet: {
          resourceId: {
            kind: "youtube#channel",
            channelId: ytChannelId,
          },
        },
      }),
    });

    if (res.status === 401) {
      throw new AccountRevokedError();
    }

    if (res.ok) {
      const data = (await res.json()) as { id?: string };
      return { ytSubscriptionId: data.id ?? null };
    }

    const { status, reason, message } = await parseYouTubeError(res);
    if (reason === "subscriptionDuplicate") {
      throw new DuplicateSubscriptionError(message);
    }
    if (
      status === 429 ||
      reason === "quotaExceeded" ||
      reason === "dailyLimitExceeded" ||
      reason === "rateLimitExceeded"
    ) {
      throw new QuotaExceededError(nextMidnightPacificTime(), message);
    }

    throw new UnrecoverableYouTubeError(message);
  }

  async findSubscriptionForChannel(
    accessToken: string,
    ytChannelId: string
  ): Promise<{ ytSubscriptionId: string } | null> {
    const params = new URLSearchParams({
      part: "id",
      mine: "true",
      forChannelId: ytChannelId,
      maxResults: "1",
    });
    const res = await fetch(`${this.baseUrl}/subscriptions?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) {
      throw new AccountRevokedError();
    }
    if (!res.ok) {
      const { reason, message } = await parseYouTubeError(res);
      if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
        throw new QuotaExceededError(nextMidnightPacificTime(), message);
      }
      throw new UnrecoverableYouTubeError(message);
    }
    const data = (await res.json()) as { items?: Array<{ id?: string }> };
    const id = data.items?.[0]?.id;
    return id ? { ytSubscriptionId: id } : null;
  }

  async deleteSubscription(accessToken: string, ytSubscriptionId: string): Promise<void> {
    const params = new URLSearchParams({ id: ytSubscriptionId });
    const res = await fetch(`${this.baseUrl}/subscriptions?${params.toString()}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (res.status === 204 || res.status === 200) {
      return;
    }
    if (res.status === 401) {
      throw new AccountRevokedError();
    }

    const { status, reason, message } = await parseYouTubeError(res);
    if (status === 404 || reason === "subscriptionNotFound") {
      throw new SubscriptionNotFoundError(message);
    }
    if (
      status === 429 ||
      reason === "quotaExceeded" ||
      reason === "dailyLimitExceeded" ||
      reason === "rateLimitExceeded"
    ) {
      throw new QuotaExceededError(nextMidnightPacificTime(), message);
    }

    throw new UnrecoverableYouTubeError(message);
  }
}

export const youtubeService = new YouTubeService();

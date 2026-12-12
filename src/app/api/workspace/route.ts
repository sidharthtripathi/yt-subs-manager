import { NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import {
  WORKSPACE_COOKIE_NAME,
  buildSessionCookieOptions,
  computeExpiresAt,
  getOrCreateWorkspaceSession,
} from "@/server/middleware/workspaceSession";
import { handleApiError } from "@/server/middleware/apiError";
import { countRecentInserts } from "@/server/services/quota.service";
import type { AccountSummaryDTO } from "@/lib/schemas";

const ACTIVE = ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] as const;

export async function GET() {
  try {
    const env = getEnv();
    const { workspace, cookieValue, rawToken, isNew } = await getOrCreateWorkspaceSession();

    const [accounts, activeJob, subscriptionCount, latestIngest] = await Promise.all([
      prisma.accountConnection.findMany({ where: { workspaceId: workspace.id } }),
      prisma.migrationJob.findFirst({
        where: { workspaceId: workspace.id, status: { in: [...ACTIVE] } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.workspaceSubscription.count({ where: { workspaceId: workspace.id } }),
      prisma.ingestJob.findFirst({
        where: { workspaceId: workspace.id },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const toDto = async (slot: "A" | "B"): Promise<AccountSummaryDTO | null> => {
      const acc = accounts.find((account) => account.slot === slot);
      if (!acc) return null;
      const dailyInsertCount = acc.ytChannelId ? await countRecentInserts(acc.ytChannelId) : 0;
      return {
        slot: acc.slot,
        status: acc.status,
        tokenStatus: acc.tokenStatus,
        ytChannelId: acc.ytChannelId,
        ytChannelTitle: acc.ytChannelTitle,
        ytChannelHandle: acc.ytChannelHandle,
        ytChannelAvatarUrl: acc.ytChannelAvatarUrl,
        dailyInsertCount,
        dailyInsertWindowAt: acc.dailyInsertWindowAt.toISOString(),
        connectedAt: acc.connectedAt.toISOString(),
      };
    };

    const response = NextResponse.json({
      workspaceId: workspace.id,
      lastActiveAt: workspace.lastActiveAt.toISOString(),
      expiresAt: computeExpiresAt(workspace.lastActiveAt).toISOString(),
      hardExpiresAt: workspace.hardExpiresAt.toISOString(),
      magicResumeUrl: `${env.APP_URL}/r/${rawToken}`,
      billingEnabled: env.BILLING_ENABLED,
      ...(env.BILLING_ENABLED ? {
        plan: env.AUTH_MODE === "byok" ? "BYOK" : workspace.plan,
        passExpiresAt: workspace.passExpiresAt?.toISOString() ?? null,
        freeChannelsUsed: workspace.freeChannelsUsed,
        freeChannelLimit: env.FREE_CHANNEL_LIMIT,
      } : {}),
      authMode: env.AUTH_MODE,
      hasNotificationEmail: Boolean(workspace.notificationEmailEncrypted),
      degradedReasons: Array.isArray(latestIngest?.degradedReasons)
        ? latestIngest.degradedReasons
        : [],
      accountA: await toDto("A"),
      accountB: await toDto("B"),
      hasSubscriptions: subscriptionCount > 0,
      activeJob: activeJob
        ? {
            id: activeJob.id,
            status: activeJob.status,
            totalItems: activeJob.totalItems,
            completedItems: activeJob.completedItems,
            failedItems: activeJob.failedItems,
            pauseReason: activeJob.pauseReason,
            resumeAfter: activeJob.resumeAfter?.toISOString() ?? null,
          }
        : null,
    });

    if (isNew) {
      response.cookies.set(WORKSPACE_COOKIE_NAME, cookieValue, buildSessionCookieOptions());
    }
    return response;
  } catch (err) {
    return handleApiError(err);
  }
}

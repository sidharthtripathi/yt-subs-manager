import { NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import {
  WORKSPACE_COOKIE_NAME,
  buildSessionCookieOptions,
  computeExpiresAt,
  getOrCreateWorkspaceSession,
} from "@/server/middleware/workspaceSession";
import { handleApiError } from "@/server/middleware/apiError";
import type { AccountSummaryDTO } from "@/lib/schemas";

export async function GET() {
  try {
    const { workspace, cookieValue, isNew } = await getOrCreateWorkspaceSession();

    const [accounts, activeJob, subscriptionCount] = await Promise.all([
      prisma.accountConnection.findMany({
        where: { workspaceId: workspace.id },
        select: {
          slot: true,
          status: true,
          ytChannelId: true,
          ytChannelTitle: true,
          ytChannelHandle: true,
          ytChannelAvatarUrl: true,
          dailyInsertCount: true,
          dailyInsertWindowAt: true,
          connectedAt: true,
        },
      }),
      prisma.migrationJob.findFirst({
        where: {
          workspaceId: workspace.id,
          status: { in: ["QUEUED", "RUNNING", "PAUSED_RATE_LIMIT", "PAUSED_QUOTA"] },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.workspaceSubscription.count({
        where: { workspaceId: workspace.id },
      }),
    ]);

    const toDto = (slot: "A" | "B"): AccountSummaryDTO | null => {
      const acc = accounts.find((a) => a.slot === slot);
      if (!acc) return null;
      return {
        slot: acc.slot,
        status: acc.status,
        ytChannelId: acc.ytChannelId,
        ytChannelTitle: acc.ytChannelTitle,
        ytChannelHandle: acc.ytChannelHandle,
        ytChannelAvatarUrl: acc.ytChannelAvatarUrl,
        dailyInsertCount: acc.dailyInsertCount,
        dailyInsertWindowAt: acc.dailyInsertWindowAt.toISOString(),
        connectedAt: acc.connectedAt.toISOString(),
      };
    };

    const response = NextResponse.json({
      workspaceId: workspace.id,
      lastActiveAt: workspace.lastActiveAt.toISOString(),
      expiresAt: computeExpiresAt(workspace.lastActiveAt).toISOString(),
      accountA: toDto("A"),
      accountB: toDto("B"),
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

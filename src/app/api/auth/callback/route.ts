import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import { cryptoService } from "@/server/services/crypto.service";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService } from "@/server/services/youtube.service";
import { migrationService } from "@/server/services/migration.service";
import type { Slot } from "@/lib/schemas";

const ACTIVE = ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] as const;

function redirectWorkbench(params: Record<string, string>) {
  const appUrl = getEnv().APP_URL;
  const search = new URLSearchParams(params);
  return NextResponse.redirect(`${appUrl}/workbench?${search.toString()}`);
}

export async function GET(req: NextRequest) {
  const errorParam = req.nextUrl.searchParams.get("error");
  if (errorParam) {
    return redirectWorkbench({ error: errorParam });
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state) {
    return redirectWorkbench({ error: "missing_oauth_params" });
  }

  try {
    const { workspaceId, slot, verifier } = await oauthService.consumeState(state);
    const tokenData = await oauthService.exchangeCodeForTokens(code, verifier, workspaceId);
    const channelProfile = await youtubeService.getMyChannel(tokenData.access_token);

    const encryptedAccessToken = cryptoService.encrypt(tokenData.access_token);
    const refreshToken = tokenData.refresh_token?.trim() ? tokenData.refresh_token : null;
    const encryptedRefreshToken = refreshToken ? cryptoService.encrypt(refreshToken) : null;
    const tokenStatus = refreshToken ? "VALID" : "MISSING_REFRESH";
    const tokenExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

    if (!channelProfile) {
      await prisma.accountConnection.upsert({
        where: { workspaceId_slot: { workspaceId, slot } },
        create: {
          workspaceId,
          slot,
          status: "CHANNEL_UNINITIALIZED",
          tokenStatus,
          encryptedAccessToken,
          encryptedRefreshToken,
          tokenExpiresAt,
        },
        update: {
          status: "CHANNEL_UNINITIALIZED",
          tokenStatus,
          ytChannelId: null,
          ytChannelTitle: null,
          ytChannelHandle: null,
          ytChannelAvatarUrl: null,
          encryptedAccessToken,
          encryptedRefreshToken,
          tokenExpiresAt,
        },
      });
      return redirectWorkbench({ error: "channel_uninitialized", slot });
    }

    const otherSlot: Slot = slot === "A" ? "B" : "A";
    const otherConnection = await prisma.accountConnection.findUnique({
      where: { workspaceId_slot: { workspaceId, slot: otherSlot } },
    });
    if (otherConnection?.ytChannelId && otherConnection.ytChannelId === channelProfile.ytChannelId) {
      await oauthService
        .revokeGoogleToken(refreshToken ?? tokenData.access_token)
        .catch(() => undefined);
      return redirectWorkbench({ error: "duplicate_account", slot });
    }

    const existing = await prisma.accountConnection.findUnique({
      where: { workspaceId_slot: { workspaceId, slot } },
    });

    if (existing?.ytChannelId && existing.ytChannelId !== channelProfile.ytChannelId) {
      const active = await prisma.migrationJob.findFirst({
        where: { workspaceId, status: { in: [...ACTIVE] } },
      });
      const snaps = active?.channelSnapshots;
      const blocks =
        active &&
        snaps &&
        typeof snaps === "object" &&
        !Array.isArray(snaps) &&
        slot in (snaps as Record<string, unknown>);
      if (blocks) {
        await oauthService
          .revokeGoogleToken(refreshToken ?? tokenData.access_token)
          .catch(() => undefined);
        return redirectWorkbench({ error: "channel_swap_blocked", slot });
      }
    }

    const keptRefresh = encryptedRefreshToken ?? existing?.encryptedRefreshToken ?? null;
    const keptStatus = encryptedRefreshToken
      ? "VALID"
      : keptRefresh
        ? existing?.tokenStatus ?? "VALID"
        : "MISSING_REFRESH";

    await prisma.$transaction(async (tx) => {
      if (existing && existing.ytChannelId !== channelProfile.ytChannelId) {
        await tx.workspaceSubscription.deleteMany({ where: { accountConnectionId: existing.id } });
      }
      await tx.accountConnection.upsert({
        where: { workspaceId_slot: { workspaceId, slot } },
        create: {
          workspaceId,
          slot,
          status: "CONNECTED",
          tokenStatus: keptStatus,
          ytChannelId: channelProfile.ytChannelId,
          ytChannelTitle: channelProfile.title,
          ytChannelHandle: channelProfile.handle,
          ytChannelAvatarUrl: channelProfile.avatarUrl,
          encryptedAccessToken,
          encryptedRefreshToken: keptRefresh,
          tokenExpiresAt,
        },
        update: {
          status: "CONNECTED",
          tokenStatus: keptStatus,
          ytChannelId: channelProfile.ytChannelId,
          ytChannelTitle: channelProfile.title,
          ytChannelHandle: channelProfile.handle,
          ytChannelAvatarUrl: channelProfile.avatarUrl,
          encryptedAccessToken,
          encryptedRefreshToken: keptRefresh,
          tokenExpiresAt,
        },
      });
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { lastActiveAt: new Date() },
      });
    });

    const pausedAuth = await prisma.migrationJob.findFirst({
      where: { workspaceId, status: "PAUSED_AUTH" },
    });
    if (pausedAuth) {
      await migrationService.resumeJob(workspaceId, pausedAuth.id).catch(() => undefined);
    }

    const params: Record<string, string> = { connected: slot };
    if (keptStatus === "MISSING_REFRESH") params.warning = "missing_refresh";
    return redirectWorkbench(params);
  } catch (err) {
    console.error("[OAuth Callback Error]", err instanceof Error ? err.message : err);
    return redirectWorkbench({ error: "oauth_callback_failed" });
  }
}

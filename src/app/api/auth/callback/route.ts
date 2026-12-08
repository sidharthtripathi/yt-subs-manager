import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import { cryptoService } from "@/server/services/crypto.service";
import { oauthService } from "@/server/services/oauth.service";
import { youtubeService } from "@/server/services/youtube.service";
import type { Slot } from "@/lib/schemas";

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
    const tokenData = await oauthService.exchangeCodeForTokens(code, verifier);
    const channelProfile = await youtubeService.getMyChannel(tokenData.access_token);

    const encryptedAccessToken = cryptoService.encrypt(tokenData.access_token);
    const encryptedRefreshToken = cryptoService.encrypt(tokenData.refresh_token ?? "");
    const tokenExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

    // Pre-flight channel check: Google account has no YouTube channel initialized yet
    if (!channelProfile) {
      await prisma.accountConnection.upsert({
        where: { workspaceId_slot: { workspaceId, slot } },
        create: {
          workspaceId,
          slot,
          status: "CHANNEL_UNINITIALIZED",
          encryptedAccessToken,
          encryptedRefreshToken,
          tokenExpiresAt,
        },
        update: {
          status: "CHANNEL_UNINITIALIZED",
          ytChannelId: null,
          ytChannelTitle: null,
          ytChannelHandle: null,
          ytChannelAvatarUrl: null,
          encryptedAccessToken,
          encryptedRefreshToken,
          tokenExpiresAt,
        },
      });

      await prisma.workspace.update({
        where: { id: workspaceId },
        data: { lastActiveAt: new Date() },
      });

      return redirectWorkbench({ error: "channel_uninitialized", slot });
    }

    // Duplicate account guard: block connecting the same YouTube Channel ID to both slots
    const otherSlot: Slot = slot === "A" ? "B" : "A";
    const otherConnection = await prisma.accountConnection.findUnique({
      where: { workspaceId_slot: { workspaceId, slot: otherSlot } },
    });

    if (otherConnection?.ytChannelId && otherConnection.ytChannelId === channelProfile.ytChannelId) {
      // Revoke the newly minted duplicate token immediately so we don't hold orphan grants
      if (tokenData.refresh_token || tokenData.access_token) {
        await oauthService
          .revokeGoogleToken(tokenData.refresh_token ?? tokenData.access_token)
          .catch(() => undefined);
      }
      return redirectWorkbench({ error: "duplicate_account", slot });
    }

    await prisma.accountConnection.upsert({
      where: { workspaceId_slot: { workspaceId, slot } },
      create: {
        workspaceId,
        slot,
        status: "CONNECTED",
        ytChannelId: channelProfile.ytChannelId,
        ytChannelTitle: channelProfile.title,
        ytChannelHandle: channelProfile.handle,
        ytChannelAvatarUrl: channelProfile.avatarUrl,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
      },
      update: {
        status: "CONNECTED",
        ytChannelId: channelProfile.ytChannelId,
        ytChannelTitle: channelProfile.title,
        ytChannelHandle: channelProfile.handle,
        ytChannelAvatarUrl: channelProfile.avatarUrl,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
      },
    });

    await prisma.workspace.update({
      where: { id: workspaceId },
      data: { lastActiveAt: new Date() },
    });

    return redirectWorkbench({ connected: slot });
  } catch (err) {
    console.error("[OAuth Callback Error]", err instanceof Error ? err.message : err);
    return redirectWorkbench({ error: "oauth_callback_failed" });
  }
}

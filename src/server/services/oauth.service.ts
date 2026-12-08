import crypto from "node:crypto";
import { getEnv } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import { getRedis } from "@/server/queue/redis";
import { cryptoService } from "@/server/services/crypto.service";
import { AccountRevokedError, ValidationError } from "@/lib/errors";
import type { Slot } from "@/lib/schemas";

export const YOUTUBE_FORCE_SSL_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes
const REFRESH_LOCK_TTL_SECONDS = 10;

interface OAuthStatePayload {
  workspaceId: string;
  slot: Slot;
  verifier: string;
}

interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
}

export class OAuthService {
  generatePkcePair(): { verifier: string; challenge: string } {
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    return { verifier, challenge };
  }

  async createAuthorizationUrl(workspaceId: string, slot: Slot): Promise<string> {
    const env = getEnv();
    const state = crypto.randomBytes(24).toString("base64url");
    const { verifier, challenge } = this.generatePkcePair();

    const payload: OAuthStatePayload = { workspaceId, slot, verifier };
    await getRedis().set(
      `oauth_state:${state}`,
      JSON.stringify(payload),
      "EX",
      OAUTH_STATE_TTL_SECONDS
    );

    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      response_type: "code",
      scope: YOUTUBE_FORCE_SSL_SCOPE,
      access_type: "offline",
      prompt: "select_account consent",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async consumeState(state: string): Promise<OAuthStatePayload> {
    const key = `oauth_state:${state}`;
    const redis = getRedis();
    const raw = await redis.get(key);
    if (!raw) {
      throw new ValidationError("OAuth state is invalid or expired. Please try connecting again.");
    }
    await redis.del(key);
    return JSON.parse(raw) as OAuthStatePayload;
  }

  async exchangeCodeForTokens(code: string, verifier: string): Promise<GoogleTokenResponse> {
    const env = getEnv();
    const body = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: env.GOOGLE_REDIRECT_URI,
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ValidationError(`Google token exchange failed (${res.status}): ${errText}`);
    }

    return (await res.json()) as GoogleTokenResponse;
  }

  async getValidAccessToken(connectionId: string): Promise<string> {
    const conn = await prisma.accountConnection.findUnique({
      where: { id: connectionId },
    });

    if (!conn) {
      throw new AccountRevokedError("Account connection not found.");
    }
    if (conn.status === "REVOKED") {
      throw new AccountRevokedError();
    }

    const nowPlusBuffer = new Date(Date.now() + 120_000);
    if (conn.tokenExpiresAt > nowPlusBuffer) {
      return cryptoService.decrypt(conn.encryptedAccessToken);
    }

    const redis = getRedis();
    const lockKey = `lock:refresh:${connectionId}`;
    const lockAcquired = await redis.set(lockKey, "1", "EX", REFRESH_LOCK_TTL_SECONDS, "NX");

    if (!lockAcquired) {
      // Another worker is refreshing; wait briefly and re-read from DB
      await new Promise((r) => setTimeout(r, 600));
      const refreshed = await prisma.accountConnection.findUnique({ where: { id: connectionId } });
      if (!refreshed || refreshed.status === "REVOKED") {
        throw new AccountRevokedError();
      }
      return cryptoService.decrypt(refreshed.encryptedAccessToken);
    }

    try {
      const refreshToken = cryptoService.decrypt(conn.encryptedRefreshToken);
      if (!refreshToken) {
        await prisma.accountConnection.update({
          where: { id: connectionId },
          data: { status: "REVOKED" },
        });
        throw new AccountRevokedError("Missing refresh token.");
      }

      const env = getEnv();
      const body = new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      });

      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 400 && errJson.error === "invalid_grant") {
          await prisma.accountConnection.update({
            where: { id: connectionId },
            data: { status: "REVOKED" },
          });
          throw new AccountRevokedError();
        }
        throw new Error(`Google token refresh failed with status ${res.status}`);
      }

      const tokenData = (await res.json()) as GoogleTokenResponse;
      const newExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

      await prisma.accountConnection.update({
        where: { id: connectionId },
        data: {
          encryptedAccessToken: cryptoService.encrypt(tokenData.access_token),
          ...(tokenData.refresh_token
            ? { encryptedRefreshToken: cryptoService.encrypt(tokenData.refresh_token) }
            : {}),
          tokenExpiresAt: newExpiresAt,
          status: "CONNECTED",
        },
      });

      return tokenData.access_token;
    } finally {
      await redis.del(lockKey).catch(() => undefined);
    }
  }

  async revokeGoogleToken(token: string): Promise<void> {
    if (!token) return;

    const res = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `token=${encodeURIComponent(token)}`,
    });

    if (res.status === 200) {
      return;
    }

    if (res.status === 400) {
      // Google returns 400 invalid_token when token is already revoked/expired
      return;
    }

    throw new Error(`Google OAuth revoke failed with HTTP ${res.status}`);
  }
}

export const oauthService = new OAuthService();

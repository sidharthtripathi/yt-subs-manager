import crypto from "node:crypto";
import { getEnv } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import { cryptoService } from "@/server/services/crypto.service";
import { AccountRevokedError, ValidationError } from "@/lib/errors";
import type { Slot } from "@/lib/schemas";

export const YOUTUBE_FORCE_SSL_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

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

  async resolveOAuthClient(workspaceId: string): Promise<{ clientId: string; clientSecret: string }> {
    const env = getEnv();
    if (env.AUTH_MODE === "byok") {
      const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { byokClientIdEncrypted: true, byokClientSecretEncrypted: true },
      });
      if (workspace?.byokClientIdEncrypted && workspace.byokClientSecretEncrypted) {
        return {
          clientId: cryptoService.decrypt(workspace.byokClientIdEncrypted),
          clientSecret: cryptoService.decrypt(workspace.byokClientSecretEncrypted),
        };
      }
    }
    return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
  }

  async createAuthorizationUrl(workspaceId: string, slot: Slot): Promise<string> {
    const env = getEnv();
    const client = await this.resolveOAuthClient(workspaceId);
    const state = crypto.randomBytes(24).toString("base64url");
    const { verifier, challenge } = this.generatePkcePair();

    await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.oAuthState.create({
      data: {
        state,
        workspaceId,
        slot,
        verifier,
        expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
      },
    });

    const params = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      response_type: "code",
      scope: YOUTUBE_FORCE_SSL_SCOPE,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async consumeState(state: string): Promise<OAuthStatePayload> {
    const row = await prisma.oAuthState.findUnique({ where: { state } });
    if (!row || row.expiresAt.getTime() < Date.now()) {
      if (row) await prisma.oAuthState.delete({ where: { state } }).catch(() => undefined);
      throw new ValidationError("OAuth state is invalid or expired. Please try connecting again.");
    }
    await prisma.oAuthState.delete({ where: { state } });
    return { workspaceId: row.workspaceId, slot: row.slot, verifier: row.verifier };
  }

  async exchangeCodeForTokens(
    code: string,
    verifier: string,
    workspaceId: string
  ): Promise<GoogleTokenResponse> {
    const env = getEnv();
    const client = await this.resolveOAuthClient(workspaceId);
    const body = new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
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
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${connectionId}))`;
        const conn = await tx.accountConnection.findUnique({ where: { id: connectionId } });
        if (!conn || conn.status === "REVOKED" || conn.tokenStatus === "REVOKED") {
          throw new AccountRevokedError("Account connection not found.");
        }

        const nowPlusBuffer = new Date(Date.now() + 120_000);
        if (conn.tokenExpiresAt > nowPlusBuffer) {
          return cryptoService.decrypt(conn.encryptedAccessToken);
        }

        if (!conn.encryptedRefreshToken) {
          await tx.accountConnection.update({
            where: { id: connectionId },
            data: { tokenStatus: "MISSING_REFRESH" },
          });
          throw new AccountRevokedError("Missing refresh token.");
        }

        const refreshToken = cryptoService.decrypt(conn.encryptedRefreshToken);
        const client = await this.resolveOAuthClient(conn.workspaceId);
        const body = new URLSearchParams({
          client_id: client.clientId,
          client_secret: client.clientSecret,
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
            await tx.accountConnection.update({
              where: { id: connectionId },
              data: { status: "REVOKED", tokenStatus: "REVOKED" },
            });
            throw new AccountRevokedError();
          }
          throw new Error(`Google token refresh failed with status ${res.status}`);
        }

        const tokenData = (await res.json()) as GoogleTokenResponse;
        const newExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);
        await tx.accountConnection.update({
          where: { id: connectionId },
          data: {
            encryptedAccessToken: cryptoService.encrypt(tokenData.access_token),
            ...(tokenData.refresh_token
              ? {
                  encryptedRefreshToken: cryptoService.encrypt(tokenData.refresh_token),
                  tokenStatus: "VALID",
                }
              : {}),
            tokenExpiresAt: newExpiresAt,
            status: "CONNECTED",
          },
        });
        return tokenData.access_token;
      },
      { timeout: 20_000 }
    );
  }

  async revokeGoogleToken(token: string): Promise<void> {
    if (!token) return;

    const res = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `token=${encodeURIComponent(token)}`,
    });

    if (res.status === 200 || res.status === 400) {
      return;
    }

    throw new Error(`Google OAuth revoke failed with HTTP ${res.status}`);
  }
}

export const oauthService = new OAuthService();

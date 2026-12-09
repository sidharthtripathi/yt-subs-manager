import crypto from "node:crypto";
import { cookies } from "next/headers";
import type { Workspace } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { UnauthorizedError } from "@/lib/errors";

export const WORKSPACE_COOKIE_NAME = "subsplit_sid";
const INACTIVITY_HOURS_DEFAULT = 72;

export function signSessionCookie(rawToken: string): string {
  return signToken(rawToken);
}

function signToken(rawToken: string): string {
  const secret = getEnv().SESSION_SIGNING_SECRET;
  const sig = crypto.createHmac("sha256", secret).update(rawToken).digest("base64url");
  return `${rawToken}.${sig}`;
}

function verifySignedToken(cookieValue: string): string | null {
  const dotIdx = cookieValue.lastIndexOf(".");
  if (dotIdx <= 0) return null;

  const rawToken = cookieValue.slice(0, dotIdx);
  const providedSig = cookieValue.slice(dotIdx + 1);
  if (!rawToken || !providedSig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getEnv().SESSION_SIGNING_SECRET)
    .update(rawToken)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length) return null;

  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  return rawToken;
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function computeExpiresAt(lastActiveAt: Date): Date {
  const hours = getEnv().INACTIVITY_REVOKE_HOURS || INACTIVITY_HOURS_DEFAULT;
  return new Date(lastActiveAt.getTime() + hours * 60 * 60 * 1000);
}

export async function getOrCreateWorkspaceSession(): Promise<{
  workspace: Workspace;
  cookieValue: string;
  rawToken: string;
  isNew: boolean;
}> {
  const cookieStore = await cookies();
  const existingCookie = cookieStore.get(WORKSPACE_COOKIE_NAME)?.value;

  if (existingCookie) {
    const rawToken = verifySignedToken(existingCookie);
    if (rawToken) {
      const sessionHash = hashSessionToken(rawToken);
      const workspace = await prisma.workspace.findUnique({ where: { sessionHash } });
      if (workspace) {
        const updated = await prisma.workspace.update({
          where: { id: workspace.id },
          data: { lastActiveAt: new Date() },
        });
        return { workspace: updated, cookieValue: existingCookie, rawToken, isNew: false };
      }
    }
  }

  const rawToken = crypto.randomBytes(32).toString("base64url");
  const sessionHash = hashSessionToken(rawToken);
  const hardExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const workspace = await prisma.workspace.create({
    data: {
      sessionHash,
      magicTokenHash: sessionHash,
      hardExpiresAt,
      plan: getEnv().AUTH_MODE === "byok" ? "BYOK" : "FREE",
    },
  });
  const cookieValue = signToken(rawToken);

  return { workspace, cookieValue, rawToken, isNew: true };
}

export async function requireWorkspaceSession(): Promise<Workspace> {
  const cookieStore = await cookies();
  const existingCookie = cookieStore.get(WORKSPACE_COOKIE_NAME)?.value;
  if (!existingCookie) {
    throw new UnauthorizedError("Missing workspace session cookie");
  }

  const rawToken = verifySignedToken(existingCookie);
  if (!rawToken) {
    throw new UnauthorizedError("Invalid workspace session signature");
  }

  const sessionHash = hashSessionToken(rawToken);
  const workspace = await prisma.workspace.findUnique({ where: { sessionHash } });
  if (!workspace) {
    throw new UnauthorizedError("Workspace session expired or revoked");
  }

  const updated = await prisma.workspace.update({
    where: { id: workspace.id },
    data: { lastActiveAt: new Date() },
  });

  return updated;
}

export function buildSessionCookieOptions(maxAgeSeconds = 30 * 24 * 60 * 60) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

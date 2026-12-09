import crypto from "node:crypto";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { getPacificDateKey, nextPacificQuotaResume } from "@/server/services/pacific-time";

export function quotaScopeForClientId(clientId: string): string {
  return crypto.createHash("sha256").update(clientId).digest("hex");
}

export function resolveQuotaScope(clientId: string): string {
  return getEnv().AUTH_MODE === "byok" ? quotaScopeForClientId(clientId) : "GLOBAL";
}

async function ensureLedger(quotaScope: string, pacificDate: string, dailyLimit: number) {
  await prisma.quotaLedger.upsert({
    where: { quotaScope_pacificDate: { quotaScope, pacificDate } },
    create: { quotaScope, pacificDate, usedUnits: 0, dailyLimit },
    update: {},
  });
}

export async function reserveProjectQuota(
  quotaScope: string,
  units: number
): Promise<{ ok: true; usedUnits: number } | { ok: false; resumeAfter: Date }> {
  const pacificDate = getPacificDateKey();
  const dailyLimit = getEnv().YOUTUBE_DAILY_PROJECT_QUOTA;
  await ensureLedger(quotaScope, pacificDate, dailyLimit);

  const rows = await prisma.$queryRaw<{ usedUnits: number }[]>`
    UPDATE "QuotaLedger"
    SET "usedUnits" = "usedUnits" + ${units}
    WHERE "quotaScope" = ${quotaScope}
      AND "pacificDate" = ${pacificDate}
      AND "exhaustedAt" IS NULL
      AND "usedUnits" + ${units} <= "dailyLimit"
    RETURNING "usedUnits"
  `;

  if (rows.length === 0) {
    return { ok: false, resumeAfter: nextPacificQuotaResume() };
  }
  return { ok: true, usedUnits: rows[0].usedUnits };
}

export async function markProjectQuotaExhausted(quotaScope: string): Promise<Date> {
  const pacificDate = getPacificDateKey();
  const dailyLimit = getEnv().YOUTUBE_DAILY_PROJECT_QUOTA;
  await ensureLedger(quotaScope, pacificDate, dailyLimit);
  const exhaustedAt = new Date();
  await prisma.quotaLedger.update({
    where: { quotaScope_pacificDate: { quotaScope, pacificDate } },
    data: { exhaustedAt },
  });
  return nextPacificQuotaResume(exhaustedAt);
}

export async function reserveAccountInsert(
  youtubeChannelId: string,
  cap = getEnv().YOUTUBE_ACCOUNT_DAILY_INSERT_CAP
): Promise<{ ok: true } | { ok: false; resumeAfter: Date }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${youtubeChannelId}))`;
    const rows = await tx.$queryRaw<{ count: bigint; oldest: Date | null }[]>`
      SELECT COUNT(*)::bigint AS count, MIN("insertedAt") AS oldest
      FROM "AccountInsertEvent"
      WHERE "youtubeChannelId" = ${youtubeChannelId}
        AND "insertedAt" > NOW() - INTERVAL '24 hours'
    `;
    const count = Number(rows[0]?.count ?? 0);
    if (count >= cap) {
      const oldest = rows[0]?.oldest ? new Date(rows[0].oldest) : new Date();
      return {
        ok: false as const,
        resumeAfter: new Date(oldest.getTime() + 24 * 60 * 60 * 1000 + 2 * 60 * 1000),
      };
    }
    await tx.accountInsertEvent.create({ data: { youtubeChannelId } });
    return { ok: true as const };
  });
}

export async function countRecentInserts(youtubeChannelId: string): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return prisma.accountInsertEvent.count({
    where: { youtubeChannelId, insertedAt: { gt: since } },
  });
}

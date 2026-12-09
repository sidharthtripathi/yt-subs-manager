export const INSERT_UNITS = 50;
export const DELETE_UNITS = 50;
export const LIST_UNITS = 1;

export type MigrationAction = "MOVE" | "COPY_ONLY" | "UNSUBSCRIBE_ONLY";
export type WorkspacePlan = "FREE" | "PASS" | "BYOK";

export function estimateMigration(
  actions: MigrationAction[],
  insertCap: number,
  dailyQuota: number
): {
  moveCount: number;
  copyCount: number;
  unsubscribeCount: number;
  insertCount: number;
  quotaUnits: number;
  estimatedDays: number;
} {
  const moveCount = actions.filter((a) => a === "MOVE").length;
  const copyCount = actions.filter((a) => a === "COPY_ONLY").length;
  const unsubscribeCount = actions.filter((a) => a === "UNSUBSCRIBE_ONLY").length;
  const insertCount = moveCount + copyCount;
  const quotaUnits = moveCount * (INSERT_UNITS + DELETE_UNITS) + copyCount * INSERT_UNITS + unsubscribeCount * DELETE_UNITS;
  const insertDays = Math.max(1, Math.ceil(insertCount / Math.max(1, insertCap)));
  const quotaDays = Math.max(1, Math.ceil(quotaUnits / Math.max(1, dailyQuota)));
  return {
    moveCount,
    copyCount,
    unsubscribeCount,
    insertCount,
    quotaUnits,
    estimatedDays: Math.max(insertDays, quotaDays),
  };
}

export function canStartMigration(input: {
  authMode: "hosted" | "byok";
  plan: WorkspacePlan;
  passExpiresAt: Date | null;
  freeChannelsUsed: number;
  freeLimit: number;
  requested: number;
  now?: Date;
}): { ok: true } | { ok: false; message: string } {
  if (input.authMode === "byok" || input.plan === "BYOK") {
    return { ok: true };
  }
  const now = input.now ?? new Date();
  if (input.plan === "PASS" && input.passExpiresAt && input.passExpiresAt.getTime() > now.getTime()) {
    return { ok: true };
  }
  const remaining = Math.max(0, input.freeLimit - input.freeChannelsUsed);
  if (input.requested <= remaining) {
    return { ok: true };
  }
  return {
    ok: false,
    message: `Free tier includes ${input.freeLimit} migrated channels (${input.freeChannelsUsed} used, ${remaining} left). This batch needs ${input.requested}. A Migration Pass removes the cap.`,
  };
}

export function requiresRefreshToken(estimatedDays: number): boolean {
  return estimatedDays > 1;
}

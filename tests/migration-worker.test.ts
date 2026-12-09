import { describe, it, expect, beforeEach } from "vitest";
import { canStartMigration, estimateMigration, requiresRefreshToken } from "@/server/services/entitlement";
import { getPacificDateKey, nextPacificQuotaResume } from "@/server/services/pacific-time";

describe("migration entitlements and quota calendar", () => {
  beforeEach(() => {
    process.env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP = "70";
  });

  it("estimates move, copy, and unsubscribe units and the 70/day calendar", () => {
    const estimate = estimateMigration(
      ["MOVE", "COPY_ONLY", "UNSUBSCRIBE_ONLY"],
      70,
      10000
    );
    expect(estimate.moveCount).toBe(1);
    expect(estimate.copyCount).toBe(1);
    expect(estimate.unsubscribeCount).toBe(1);
    expect(estimate.quotaUnits).toBe(200);
    expect(estimate.estimatedDays).toBe(1);

    const longRun = estimateMigration(Array.from({ length: 150 }, () => "MOVE" as const), 70, 10000);
    expect(longRun.insertCount).toBe(150);
    expect(longRun.estimatedDays).toBe(3);
    expect(requiresRefreshToken(longRun.estimatedDays)).toBe(true);
    expect(requiresRefreshToken(1)).toBe(false);
  });

  it("keeps the free tier at 50 channels and lets a pass or BYOK through", () => {
    const blocked = canStartMigration({
      authMode: "hosted",
      plan: "FREE",
      passExpiresAt: null,
      freeChannelsUsed: 40,
      freeLimit: 50,
      requested: 20,
    });
    expect(blocked.ok).toBe(false);

    const pass = canStartMigration({
      authMode: "hosted",
      plan: "PASS",
      passExpiresAt: new Date(Date.now() + 86_400_000),
      freeChannelsUsed: 50,
      freeLimit: 50,
      requested: 200,
    });
    expect(pass.ok).toBe(true);

    const byok = canStartMigration({
      authMode: "byok",
      plan: "FREE",
      passExpiresAt: null,
      freeChannelsUsed: 50,
      freeLimit: 50,
      requested: 500,
    });
    expect(byok.ok).toBe(true);
  });

  it("schedules the project quota resume at 00:05 Pacific", () => {
    const key = getPacificDateKey(new Date("2026-07-15T20:00:00Z"));
    expect(key).toBe("2026-07-15");
    const resume = nextPacificQuotaResume(new Date("2026-07-15T20:00:00Z"));
    const pacific = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(resume);
    expect(pacific).toBe("00:05");
    expect(resume.getTime()).toBeGreaterThan(new Date("2026-07-15T20:00:00Z").getTime());
  });
});

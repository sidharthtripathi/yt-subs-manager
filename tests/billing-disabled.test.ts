import { prisma } from "@/server/db/prisma";
import { expect, it, vi } from "vitest";
import { POST as organize } from "@/app/api/workspace/organize/route";
import { migrationService } from "@/server/services/migration.service";
import { POST as checkout } from "@/app/api/billing/checkout/route";

vi.mock("@/lib/env", () => ({ getEnv: () => ({ BILLING_ENABLED: false, AUTH_MODE: "hosted" }) }));
vi.mock("@/server/middleware/workspaceSession", () => ({
  requireWorkspaceSession: async () => ({ id: "local", plan: "FREE", aiOrganizeCountA: 5 }),
}));
vi.mock("@/server/db/schema-extras", () => ({ ensurePartialIndexes: async () => {} }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    accountConnection: { findMany: vi.fn().mockResolvedValue([]) },
    ingestJob: { create: async () => ({ id: "job" }), update: vi.fn() },
  },
}));
vi.mock("@/server/queue/queues", () => ({ enqueueAiCategorize: async () => "queued" }));

it("allows repeat organization without a paid pass", async () => {
  vi.mocked(prisma.accountConnection.findMany).mockResolvedValueOnce([{ slot: "A" } as Awaited<ReturnType<typeof prisma.accountConnection.findMany>>[number]]);
  expect((await organize()).ok).toBe(true);
});

it("checks account connectivity even above 50 channels without loading a plan", async () => {
  const moves = Array.from({ length: 51 }, (_, i) => ({
    ytChannelId: String(i), fromSlot: "A", toSlot: "B", action: "MOVE",
  } as const));
  await expect(migrationService.createMigrationJob("local", moves)).rejects.toThrow("Account A must be connected");
});

it("disables checkout", async () => {
  expect((await checkout()).status).toBe(404);
});

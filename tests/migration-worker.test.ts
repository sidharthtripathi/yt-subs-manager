import { describe, it, expect, vi, beforeEach } from "vitest";
import { resetEnvCacheForTests } from "@/lib/env";
import { DuplicateSubscriptionError, UnrecoverableYouTubeError } from "@/lib/errors";

// Mock dependencies before importing worker
const mockPrisma = vi.hoisted(() => ({
  migrationJob: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  migrationItem: {
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  workspace: {
    update: vi.fn(),
  },
  accountConnection: {
    findMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
  },
  workspaceSubscription: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

const mockYouTube = vi.hoisted(() => ({
  insertSubscription: vi.fn(),
  deleteSubscription: vi.fn(),
}));

const mockOAuth = vi.hoisted(() => ({
  getValidAccessToken: vi.fn(),
}));

const mockMigrationService = vi.hoisted(() => ({
  reserveProjectQuota: vi.fn(),
}));

const mockRedis = vi.hoisted(() => ({
  publish: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/server/db/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/server/services/youtube.service", () => ({ youtubeService: mockYouTube }));
vi.mock("@/server/services/oauth.service", () => ({ oauthService: mockOAuth }));
vi.mock("@/server/services/migration.service", () => ({
  migrationService: mockMigrationService,
}));
vi.mock("@/server/queue/redis", () => ({
  getRedis: () => mockRedis,
  createRedisConnection: () => mockRedis,
}));

import { processMigrationJob } from "@/server/workers/migration.worker";

describe("MigrationWorker (Insert-Before-Delete & 70/day Cap)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SIGNING_SECRET = "a".repeat(64);
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/subsplit";
    process.env.GOOGLE_CLIENT_ID = "id";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.GEMINI_API_KEY = "gem";
    process.env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP = "70";
    resetEnvCacheForTests();

    mockOAuth.getValidAccessToken.mockResolvedValue("valid-token");
    mockMigrationService.reserveProjectQuota.mockResolvedValue({ ok: true });
    mockPrisma.migrationJob.update.mockResolvedValue({
      id: "job_1",
      totalItems: 1,
      completedItems: 1,
      failedItems: 0,
    });
    mockPrisma.accountConnection.findMany.mockResolvedValue([
      { id: "acc_A", slot: "A", dailyInsertCount: 0, dailyInsertWindowAt: new Date() },
      { id: "acc_B", slot: "B", dailyInsertCount: 0, dailyInsertWindowAt: new Date() },
    ]);
    mockPrisma.accountConnection.findUniqueOrThrow.mockResolvedValue({
      id: "acc_B",
      slot: "B",
      dailyInsertCount: 0,
      dailyInsertWindowAt: new Date(),
    });
    mockPrisma.workspaceSubscription.findUnique.mockResolvedValue(null);
  });

  it("NEVER calls deleteSubscription if insertSubscription fails", async () => {
    mockPrisma.migrationJob.findUnique
      .mockResolvedValueOnce({
        id: "job_1",
        workspaceId: "ws_1",
        status: "QUEUED",
        items: [
          {
            id: "item_1",
            ytChannelId: "UC_123",
            channelTitle: "Test Channel",
            sourceSlot: "A",
            targetSlot: "B",
            sourceSubscriptionId: "sub_source_1",
            action: "MOVE",
            status: "PENDING",
          },
        ],
      })
      .mockResolvedValue({ status: "RUNNING", totalItems: 1, completedItems: 0, failedItems: 0 });

    mockYouTube.insertSubscription.mockRejectedValue(
      new UnrecoverableYouTubeError("Channel not found")
    );

    await processMigrationJob("job_1", { pacingMs: 0 });

    expect(mockYouTube.insertSubscription).toHaveBeenCalledTimes(1);
    expect(mockYouTube.deleteSubscription).not.toHaveBeenCalled();
    expect(mockPrisma.workspaceSubscription.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.migrationItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "item_1" },
        data: expect.objectContaining({ status: "FAILED" }),
      })
    );
  });

  it("pauses cleanly as PAUSED_RATE_LIMIT when 70-insert daily cap is reached", async () => {
    mockPrisma.migrationJob.findUnique
      .mockResolvedValueOnce({
        id: "job_1",
        workspaceId: "ws_1",
        status: "QUEUED",
        items: [
          {
            id: "item_71",
            ytChannelId: "UC_71",
            channelTitle: "Channel 71",
            sourceSlot: "A",
            targetSlot: "B",
            sourceSubscriptionId: "sub_71",
            action: "MOVE",
            status: "PENDING",
          },
        ],
      })
      .mockResolvedValue({ status: "RUNNING", totalItems: 71, completedItems: 70, failedItems: 0 });

    mockPrisma.accountConnection.findUniqueOrThrow.mockResolvedValue({
      id: "acc_B",
      slot: "B",
      dailyInsertCount: 70,
      dailyInsertWindowAt: new Date(),
    });

    await processMigrationJob("job_1", { pacingMs: 0 });

    expect(mockYouTube.insertSubscription).not.toHaveBeenCalled();
    expect(mockYouTube.deleteSubscription).not.toHaveBeenCalled();
    expect(mockPrisma.migrationJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job_1" },
        data: expect.objectContaining({ status: "PAUSED_RATE_LIMIT" }),
      })
    );
  });

  it("proceeds to delete source when target returns subscriptionDuplicate", async () => {
    mockPrisma.migrationJob.findUnique
      .mockResolvedValueOnce({
        id: "job_1",
        workspaceId: "ws_1",
        status: "QUEUED",
        items: [
          {
            id: "item_dup",
            ytChannelId: "UC_DUP",
            channelTitle: "Duplicate Channel",
            sourceSlot: "A",
            targetSlot: "B",
            sourceSubscriptionId: "sub_src_dup",
            action: "MOVE",
            status: "PENDING",
          },
        ],
      })
      .mockResolvedValue({ status: "RUNNING", totalItems: 1, completedItems: 0, failedItems: 0 });

    mockYouTube.insertSubscription.mockRejectedValue(new DuplicateSubscriptionError());
    mockYouTube.deleteSubscription.mockResolvedValue(undefined);

    await processMigrationJob("job_1", { pacingMs: 0 });

    expect(mockYouTube.insertSubscription).toHaveBeenCalledTimes(1);
    expect(mockYouTube.deleteSubscription).toHaveBeenCalledWith("valid-token", "sub_src_dup");
    expect(mockPrisma.migrationItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "item_dup" },
        data: expect.objectContaining({ status: "COMPLETED" }),
      })
    );
  });
});

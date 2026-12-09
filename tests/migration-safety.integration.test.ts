import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { ensurePartialIndexes } from "@/server/db/schema-extras";
import { processMigrationJob, type YouTubePorts } from "@/server/services/migration-runner";
import { getPacificDateKey } from "@/server/services/pacific-time";
import { SubscriptionNotFoundError } from "@/lib/errors";
import { resetEnvCacheForTests } from "@/lib/env";

const hasDb = Boolean(process.env.DATABASE_URL);
const suite = hasDb ? describe : describe.skip;

function ports(behavior: {
  subscribed?: Set<string>;
  failDeleteWith404?: boolean;
  sourceStillPresent?: string | null;
}): YouTubePorts & { inserts: string[]; deletes: string[] } {
  const subscribed = behavior.subscribed ?? new Set<string>();
  const inserts: string[] = [];
  const deletes: string[] = [];
  return {
    inserts,
    deletes,
    async getAccessToken() {
      return "token";
    },
    async getMyChannelId() {
      return "mine";
    },
    async findSubscription(_token, channelId) {
      if (behavior.sourceStillPresent && channelId === "UC_SRC_CHECK") {
        return { ytSubscriptionId: behavior.sourceStillPresent };
      }
      return subscribed.has(channelId) ? { ytSubscriptionId: `live-${channelId}` } : null;
    },
    async insertSubscription(_token, channelId) {
      inserts.push(channelId);
      subscribed.add(channelId);
      return { ytSubscriptionId: `new-${channelId}` };
    },
    async deleteSubscription(_token, subscriptionId) {
      if (behavior.failDeleteWith404) {
        behavior.failDeleteWith404 = false;
        throw new SubscriptionNotFoundError("gone");
      }
      deletes.push(subscriptionId);
    },
  };
}

suite("migration safety against PostgreSQL", () => {
  const workspaceIds: string[] = [];

  beforeAll(async () => {
    process.env.GEMINI_API_KEY ||= "test-gemini-key";
    process.env.GOOGLE_CLIENT_ID ||= "id";
    process.env.GOOGLE_CLIENT_SECRET ||= "secret";
    process.env.SESSION_SIGNING_SECRET ||= "a".repeat(64);
    process.env.TOKEN_ENCRYPTION_KEY ||= "0123456789abcdef".repeat(4);
    process.env.YOUTUBE_DAILY_PROJECT_QUOTA = "10000";
    process.env.YOUTUBE_ACCOUNT_DAILY_INSERT_CAP = "70";
    process.env.AUTH_MODE = "hosted";
    resetEnvCacheForTests();
    await ensurePartialIndexes();
    await prisma.quotaLedger.upsert({
      where: { quotaScope_pacificDate: { quotaScope: "GLOBAL", pacificDate: getPacificDateKey() } },
      create: { quotaScope: "GLOBAL", pacificDate: getPacificDateKey(), usedUnits: 0, dailyLimit: 10000 },
      update: { usedUnits: 0, dailyLimit: 10000, exhaustedAt: null },
    });
  });

  afterAll(async () => {
    if (workspaceIds.length) {
      await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    }
    await prisma.$disconnect();
  });

  async function seed(options: { channels?: number; itemStatus?: "PENDING" | "SUBSCRIBING_TARGET" | "TARGET_SUBSCRIBED" | "UNSUBSCRIBING_SOURCE" }) {
    const channels = options.channels ?? 1;
    const itemStatus = options.itemStatus ?? "PENDING";
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const workspace = await prisma.workspace.create({
      data: {
        sessionHash: `s-${stamp}`,
        magicTokenHash: `m-${stamp}`,
        hardExpiresAt: new Date(Date.now() + 86400000),
        plan: "BYOK",
      },
    });
    workspaceIds.push(workspace.id);
    const source = await prisma.accountConnection.create({
      data: {
        workspaceId: workspace.id,
        slot: "A",
        status: "CONNECTED",
        ytChannelId: `UC_SRC_${stamp}`,
        encryptedAccessToken: "access",
        encryptedRefreshToken: "refresh",
        tokenExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    const target = await prisma.accountConnection.create({
      data: {
        workspaceId: workspace.id,
        slot: "B",
        status: "CONNECTED",
        ytChannelId: `UC_DST_${stamp}`,
        encryptedAccessToken: "access",
        encryptedRefreshToken: "refresh",
        tokenExpiresAt: new Date(Date.now() + 3600_000),
      },
    });
    const subs = [];
    for (let i = 0; i < channels; i++) {
      subs.push(
        await prisma.workspaceSubscription.create({
          data: {
            workspaceId: workspace.id,
            accountConnectionId: source.id,
            slot: "A",
            ytChannelId: `UC_CH_${stamp}_${i}`,
            ytSubscriptionId: `src-sub-${i}`,
            channelTitle: `Channel ${i}`,
          },
        })
      );
    }
    const job = await prisma.migrationJob.create({
      data: {
        workspaceId: workspace.id,
        status: "QUEUED",
        totalItems: channels,
        sourceConnectionId: source.id,
        targetConnectionId: target.id,
        sourceYoutubeChannelId: source.ytChannelId,
        targetYoutubeChannelId: target.ytChannelId,
        channelSnapshots: {
          A: { connectionId: source.id, youtubeChannelId: source.ytChannelId },
          B: { connectionId: target.id, youtubeChannelId: target.ytChannelId },
        },
        items: {
          create: subs.map((sub) => ({
            ytChannelId: sub.ytChannelId,
            channelTitle: sub.channelTitle,
            sourceSlot: "A" as const,
            targetSlot: "B" as const,
            sourceSubscriptionId: sub.ytSubscriptionId,
            action: "MOVE" as const,
            status: itemStatus,
          })),
        },
      },
    });
    return { workspace, source, target, job };
  }

  it("rejects a second active migration for the same workspace", async () => {
    const { workspace, job } = await seed({});
    await expect(
      prisma.migrationJob.create({
        data: {
          workspaceId: workspace.id,
          status: "QUEUED",
          totalItems: 1,
          sourceYoutubeChannelId: "x",
        },
      })
    ).rejects.toMatchObject({ code: "P2002" });
    const rows = await prisma.migrationJob.count({
      where: { workspaceId: workspace.id, status: { in: ["QUEUED", "RUNNING", "PAUSED_QUOTA", "PAUSED_AUTH"] } },
    });
    expect(rows).toBe(1);
    expect(job.id).toBeTruthy();
  });

  it("recovers a crashed subscribe without a second insert and does not delete the source until the target is live", async () => {
    const { job } = await seed({ itemStatus: "SUBSCRIBING_TARGET" });
    const item = await prisma.migrationItem.findFirstOrThrow({ where: { jobId: job.id } });
    const youtube = ports({ subscribed: new Set([item.ytChannelId]) });
    youtube.getMyChannelId = async (token) => (token ? "mine" : null);
    const seen = new Map<string, string>();
    youtube.getMyChannelId = async () => {
      const jobRow = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
      return seen.get("side") ?? jobRow.sourceYoutubeChannelId;
    };
    let calls = 0;
    youtube.getMyChannelId = async () => {
      calls += 1;
      const jobRow = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
      return calls === 1 ? jobRow.sourceYoutubeChannelId! : jobRow.targetYoutubeChannelId!;
    };

    await processMigrationJob(job.id, {
      pacingMs: 0,
      manual: true,
      youtube,
      publish: async () => undefined,
      scheduleResume: async () => undefined,
      notify: async () => undefined,
    });

    expect(youtube.inserts).toEqual([]);
    expect(youtube.deletes).toEqual(["src-sub-0"]);
    const finished = await prisma.migrationItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(finished.status).toBe("COMPLETED");
    expect(finished.targetSubscriptionId).toBe(`live-${item.ytChannelId}`);
    const sourceLeft = await prisma.workspaceSubscription.count({ where: { ytChannelId: item.ytChannelId, slot: "A" } });
    expect(sourceLeft).toBe(0);
  });

  it("does not unsubscribe the source when the target subscription cannot be verified", async () => {
    const { job } = await seed({ itemStatus: "TARGET_SUBSCRIBED" });
    const youtube = ports({});
    let calls = 0;
    youtube.getMyChannelId = async () => {
      calls += 1;
      const jobRow = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
      return calls === 1 ? jobRow.sourceYoutubeChannelId! : jobRow.targetYoutubeChannelId!;
    };
    await processMigrationJob(job.id, {
      pacingMs: 0,
      manual: true,
      youtube,
      publish: async () => undefined,
      scheduleResume: async () => undefined,
      notify: async () => undefined,
    });
    const item = await prisma.migrationItem.findFirstOrThrow({ where: { jobId: job.id } });
    expect(item.status).toBe("FAILED");
    expect(youtube.deletes).toEqual([]);
    expect(await prisma.workspaceSubscription.count({ where: { ytChannelId: item.ytChannelId } })).toBe(1);
  });

  it("treats a 404 delete as complete only when the source list confirms it is gone", async () => {
    const { job } = await seed({ itemStatus: "UNSUBSCRIBING_SOURCE" });
    const item = await prisma.migrationItem.findFirstOrThrow({ where: { jobId: job.id } });
    const youtube = ports({ failDeleteWith404: true });
    let calls = 0;
    youtube.getMyChannelId = async () => {
      calls += 1;
      const jobRow = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
      return calls === 1 ? jobRow.sourceYoutubeChannelId! : jobRow.targetYoutubeChannelId!;
    };
    await processMigrationJob(job.id, {
      pacingMs: 0,
      manual: true,
      youtube,
      publish: async () => undefined,
      scheduleResume: async () => undefined,
      notify: async () => undefined,
    });
    const finished = await prisma.migrationItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(finished.status).toBe("COMPLETED");
    expect(youtube.deletes).toEqual([]);
  });

  it("pauses a 150-channel job when the project quota cannot pay for the next insert and schedules resume", async () => {
    await prisma.quotaLedger.update({
      where: { quotaScope_pacificDate: { quotaScope: "GLOBAL", pacificDate: getPacificDateKey() } },
      data: { usedUnits: 9980, dailyLimit: 10000, exhaustedAt: null },
    });
    const { job } = await seed({ channels: 150 });
    const resumes: Date[] = [];
    const youtube = ports({});
    let calls = 0;
    youtube.getMyChannelId = async () => {
      calls += 1;
      const jobRow = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
      return calls === 1 ? jobRow.sourceYoutubeChannelId! : jobRow.targetYoutubeChannelId!;
    };
    await processMigrationJob(job.id, {
      pacingMs: 0,
      manual: true,
      youtube,
      publish: async () => undefined,
      scheduleResume: async (_id, _ws, when) => {
        resumes.push(when);
      },
      notify: async () => undefined,
    });
    const paused = await prisma.migrationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(paused.status).toBe("PAUSED_QUOTA");
    expect(paused.pauseReason).toBe("PROJECT_QUOTA");
    expect(paused.resumeAfter).toBeTruthy();
    expect(resumes).toHaveLength(1);
    const pending = await prisma.migrationItem.count({ where: { jobId: job.id, status: "PENDING" } });
    expect(pending).toBe(150);
    expect(youtube.inserts).toEqual([]);
    await prisma.quotaLedger.update({
      where: { quotaScope_pacificDate: { quotaScope: "GLOBAL", pacificDate: getPacificDateKey() } },
      data: { usedUnits: 0, exhaustedAt: null },
    });
  });
});

void Prisma;

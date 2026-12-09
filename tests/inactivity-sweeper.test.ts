import { describe, it, expect, vi, beforeEach } from "vitest";
import { resetEnvCacheForTests } from "@/lib/env";

const mockPrisma = vi.hoisted(() => ({
  workspace: {
    findMany: vi.fn(),
    delete: vi.fn(),
  },
  accountConnection: {
    findMany: vi.fn(),
  },
  migrationJob: {
    updateMany: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
  },
}));

const mockOAuth = vi.hoisted(() => ({
  revokeGoogleToken: vi.fn().mockResolvedValue(undefined),
}));

const mockCrypto = vi.hoisted(() => ({
  decrypt: vi.fn((val: string) => `decrypted:${val}`),
}));

vi.mock("@/server/db/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/server/services/oauth.service", () => ({ oauthService: mockOAuth }));
vi.mock("@/server/services/crypto.service", () => ({ cryptoService: mockCrypto }));
vi.mock("@/server/queue/queues", () => ({
  cancelBossJob: vi.fn(),
  QUEUES: { migration: "migration" },
  enqueueTokenRevoke: vi.fn(),
}));

import { sweepExpiredWorkspaces } from "@/server/workers/inactivity-sweeper.worker";

describe("InactivitySweeperWorker (72-Hour Auto-Revocation)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SIGNING_SECRET = "a".repeat(64);
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/subsplit";
    process.env.GOOGLE_CLIENT_ID = "id";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.GEMINI_API_KEY = "gem";
    process.env.INACTIVITY_REVOKE_HOURS = "72";
    resetEnvCacheForTests();
  });

  it("revokes both accounts' tokens at Google and hard-deletes expired workspace", async () => {
    mockPrisma.workspace.findMany.mockResolvedValue([{ id: "ws_expired" }]);
    mockPrisma.accountConnection.findMany.mockResolvedValue([
      { id: "acc_a", encryptedRefreshToken: "enc_ref_a", encryptedAccessToken: "enc_acc_a" },
      { id: "acc_b", encryptedRefreshToken: "enc_ref_b", encryptedAccessToken: "enc_acc_b" },
    ]);

    const wiped = await sweepExpiredWorkspaces(new Date());

    expect(wiped).toBe(1);
    expect(mockOAuth.revokeGoogleToken).toHaveBeenCalledTimes(4);
    expect(mockOAuth.revokeGoogleToken).toHaveBeenCalledWith("decrypted:enc_ref_a");
    expect(mockOAuth.revokeGoogleToken).toHaveBeenCalledWith("decrypted:enc_acc_a");
    expect(mockOAuth.revokeGoogleToken).toHaveBeenCalledWith("decrypted:enc_ref_b");
    expect(mockOAuth.revokeGoogleToken).toHaveBeenCalledWith("decrypted:enc_acc_b");
    expect(mockPrisma.workspace.delete).toHaveBeenCalledWith({ where: { id: "ws_expired" } });
  });
});

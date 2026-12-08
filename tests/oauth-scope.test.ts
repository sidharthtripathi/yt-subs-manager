import { describe, it, expect, vi, beforeEach } from "vitest";
import { resetEnvCacheForTests } from "@/lib/env";

const mockRedis = vi.hoisted(() => ({
  set: vi.fn().mockResolvedValue("OK"),
}));

vi.mock("@/server/queue/redis", () => ({
  getRedis: () => mockRedis,
  createRedisConnection: () => mockRedis,
}));

import { oauthService, YOUTUBE_FORCE_SSL_SCOPE } from "@/server/services/oauth.service";

describe("OAuthService Least-Privilege Scope", () => {
  beforeEach(() => {
    process.env.SESSION_SIGNING_SECRET = "a".repeat(64);
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/subsplit";
    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
    process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/auth/callback";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    resetEnvCacheForTests();
  });

  it("requests strictly youtube.force-ssl scope with offline access and account selection", async () => {
    const authUrl = await oauthService.createAuthorizationUrl("ws_123", "A");
    const parsed = new URL(authUrl);

    expect(parsed.searchParams.get("scope")).toBe(YOUTUBE_FORCE_SSL_SCOPE);
    expect(parsed.searchParams.get("scope")).not.toContain("email");
    expect(parsed.searchParams.get("scope")).not.toContain("profile");
    expect(parsed.searchParams.get("scope")).not.toContain("openid");
    expect(parsed.searchParams.get("access_type")).toBe("offline");
    expect(parsed.searchParams.get("prompt")).toBe("select_account consent");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
  });
});

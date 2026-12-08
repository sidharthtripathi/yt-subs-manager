import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getEnv, resetEnvCacheForTests, resolveAiModel } from "@/lib/env";

const mockPrisma = vi.hoisted(() => ({
  channelCache: {
    update: vi.fn().mockResolvedValue({}),
  },
}));

const mockGeminiGenerateContent = vi.hoisted(() => vi.fn());
const mockGeminiDecisionsCreate = vi.hoisted(() => vi.fn());

vi.mock("@/server/db/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@google/genai", () => ({
  Type: {
    ARRAY: "ARRAY",
    OBJECT: "OBJECT",
    STRING: "STRING",
  },
  GoogleGenAI: class {
    models = { generateContent: mockGeminiGenerateContent };
    decisions = { create: mockGeminiDecisionsCreate };
  },
}));

import {
  CANONICAL_YOUTUBE_TOPICS,
  categorizerService,
  type ChannelClassificationInput,
} from "@/server/services/categorizer.service";

const sampleChannels: ChannelClassificationInput[] = [
  {
    ytChannelId: "UC_DEV",
    title: "Fireship",
    description: "High-intensity code tutorials",
    recentVideos: [
      {
        videoId: "v1",
        title: "TypeScript 6 in 100 Seconds",
        description: "Quick overview of TS features",
        publishedAt: "2026-12-01T00:00:00Z",
        thumbnailUrl: "https://i.ytimg.com/vi/v1/mqdefault.jpg",
        url: "https://www.youtube.com/watch?v=v1",
      },
    ],
  },
];

function setBaseEnv() {
  process.env.SESSION_SIGNING_SECRET = "a".repeat(64);
  process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
  process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/subsplit";
  process.env.GOOGLE_CLIENT_ID = "id";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  delete process.env.AI_PROVIDER;
  delete process.env.AI_MODEL;
  delete process.env.AI_BASE_URL;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODEL;
  delete process.env.OPENAI_API_KEY;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
}

describe("Pluggable AI Categorizer & Environment Validation", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    setBaseEnv();
    resetEnvCacheForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("defaults to gemini-2.5-flash-lite and requires only the active provider's key", () => {
    process.env.GEMINI_API_KEY = "gem_key";
    const gemEnv = getEnv();
    expect(gemEnv.AI_PROVIDER).toBe("gemini");
    expect(resolveAiModel(gemEnv)).toBe("gemini-2.5-flash-lite");

    // Switching to OpenAI works without GEMINI_API_KEY
    setBaseEnv();
    resetEnvCacheForTests();
    process.env.AI_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "sk-test";
    const oaiEnv = getEnv();
    expect(resolveAiModel(oaiEnv)).toBe("gpt-5-nano");

    // Switching to Cloudflare requires account id + token
    setBaseEnv();
    resetEnvCacheForTests();
    process.env.AI_PROVIDER = "cloudflare";
    expect(() => getEnv()).toThrow(/CLOUDFLARE_API_TOKEN/);

    process.env.CLOUDFLARE_ACCOUNT_ID = "cf_acc";
    process.env.CLOUDFLARE_API_TOKEN = "cf_tok";
    resetEnvCacheForTests();
    expect(resolveAiModel(getEnv())).toBe("@cf/meta/llama-3.1-8b-instruct-fp8-fast");
  });

  it("classifies via Gemini Flash-Lite (AI_PROVIDER=gemini)", async () => {
    process.env.AI_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "gem_key";

    mockGeminiGenerateContent.mockResolvedValue({
      text: JSON.stringify([
        {
          ytChannelId: "UC_DEV",
          rawCategory: "Software Engineering",
          subTags: ["TypeScript", "Web Dev"],
          rationale: "Short programming tutorials and language overviews",
          confidence: "high",
        },
      ]),
    });

    const out = await categorizerService.classifyPass1Uncached(sampleChannels);
    expect(out.get("UC_DEV")?.rawCategory).toBe("Software Engineering");
    expect(mockGeminiGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-2.5-flash-lite" })
    );
  });

  it("classifies via Gemini Decisions API (0 output tokens) and deterministically rolls up Pass 2", async () => {
    process.env.AI_PROVIDER = "gemini-decisions";
    process.env.GEMINI_API_KEY = "gem_key";

    mockGeminiDecisionsCreate.mockResolvedValue({
      answers: {
        UC_DEV: {
          type: "choice",
          choice: "Software & AI",
          confidence: 0.92,
          probabilities: { "Software & AI": 0.92 },
        },
      },
    });

    const out = await categorizerService.classifyPass1Uncached(sampleChannels);
    const res = out.get("UC_DEV");
    expect(res?.rawCategory).toBe("Software & AI");
    expect(res?.confidence).toBe("high");
    expect(res?.rationale).toContain("92% match");
    expect(mockGeminiDecisionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: "models/gemini-decision-1" })
    );

    // Deterministic Pass 2 rollup when > 15 topics exist (0 LLM calls)
    const manyTopics = Object.keys(CANONICAL_YOUTUBE_TOPICS)
      .slice(0, 18)
      .map((topic, i) => ({ rawCategory: topic, channelCount: 20 - i }));

    const normalized = await categorizerService.normalizeFoldersPass2(manyTopics);
    expect(new Set(normalized.values()).size).toBeLessThanOrEqual(15);
    expect(mockGeminiGenerateContent).not.toHaveBeenCalled();
  });

  it("classifies via OpenAI gpt-5-nano and Cloudflare Workers AI using json_schema", async () => {
    process.env.AI_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "sk-test";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                items: [
                  {
                    ytChannelId: "UC_DEV",
                    rawCategory: "Coding & AI",
                    subTags: ["TypeScript"],
                    rationale: "Developer tutorials and TypeScript guides",
                    confidence: "high",
                  },
                ],
              }),
            },
          },
        ],
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const oaiOut = await categorizerService.classifyPass1Uncached(sampleChannels);
    expect(oaiOut.get("UC_DEV")?.rawCategory).toBe("Coding & AI");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openai.com/v1/chat/completions",
      expect.objectContaining({ method: "POST" })
    );

    // Now test Cloudflare Workers AI
    setBaseEnv();
    resetEnvCacheForTests();
    process.env.AI_PROVIDER = "cloudflare";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc_123";
    process.env.CLOUDFLARE_API_TOKEN = "tok_123";

    const cfOut = await categorizerService.classifyPass1Uncached(sampleChannels);
    expect(cfOut.get("UC_DEV")?.rawCategory).toBe("Coding & AI");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.cloudflare.com/client/v4/accounts/acc_123/ai/v1/chat/completions",
      expect.objectContaining({ method: "POST" })
    );
  });
});

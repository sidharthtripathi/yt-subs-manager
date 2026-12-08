import { GoogleGenAI, Type } from "@google/genai";
import { getEnv, resolveAiModel, type AiProvider } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import {
  Pass1BatchOutputSchema,
  Pass2MappingOutputSchema,
  type Pass1ChannelOutput,
  type VideoPreview,
} from "@/lib/schemas";

const PASS1_BATCH_SIZE = 15;

export interface ChannelClassificationInput {
  ytChannelId: string;
  title: string;
  description: string;
  recentVideos: VideoPreview[];
}

/**
 * Curated closed-set YouTube taxonomy used by Gemini Decisions API (0 output tokens).
 * Each granular topic maps to a broader parent folder for deterministic Pass-2 consolidation.
 */
export const CANONICAL_YOUTUBE_TOPICS: Record<
  string,
  { description: string; parentFolder: string }
> = {
  "Software & AI": {
    description: "Programming, AI/ML, developer tools, system design, coding tutorials",
    parentFolder: "Tech & Engineering",
  },
  "Tech & Hardware": {
    description: "Consumer gadgets, PC builds, smartphones, product reviews, tech news",
    parentFolder: "Tech & Engineering",
  },
  "Science & Math": {
    description: "Physics, biology, space, math explainers, engineering concepts",
    parentFolder: "Science & Education",
  },
  "Education & Study": {
    description: "Courses, languages, academic lectures, study skills, productivity",
    parentFolder: "Science & Education",
  },
  "News & Geopolitics": {
    description: "World news, politics, current affairs, journalism, public policy",
    parentFolder: "News & Current Affairs",
  },
  "Finance & Business": {
    description: "Investing, economics, startups, personal finance, entrepreneurship",
    parentFolder: "Finance & Business",
  },
  "History & Documentaries": {
    description: "Historical deep-dives, video essays, true crime, investigative docs",
    parentFolder: "History & Documentaries",
  },
  "Gaming": {
    description: "Video games, esports, walkthroughs, game design, streaming",
    parentFolder: "Gaming",
  },
  "Music & Audio": {
    description: "Music releases, covers, music production, instrument tutorials, audio gear",
    parentFolder: "Music & Culture",
  },
  "Movies & TV": {
    description: "Film analysis, trailers, series reviews, animation, pop culture",
    parentFolder: "Entertainment & Media",
  },
  "Comedy & Entertainment": {
    description: "Sketches, stand-up, commentary, reaction videos, variety shows",
    parentFolder: "Entertainment & Media",
  },
  "Podcasts & Interviews": {
    description: "Long-form conversations, talk shows, creator interviews",
    parentFolder: "Entertainment & Media",
  },
  "Fitness & Health": {
    description: "Workouts, nutrition, medicine, mental health, wellness",
    parentFolder: "Health & Lifestyle",
  },
  "Cooking & Food": {
    description: "Recipes, restaurant reviews, baking, culinary techniques",
    parentFolder: "Health & Lifestyle",
  },
  "Lifestyle & Vlogs": {
    description: "Daily vlogs, travel, minimalism, fashion, home & family",
    parentFolder: "Health & Lifestyle",
  },
  "Sports": {
    description: "Football, basketball, F1, cricket, combat sports, highlights & analysis",
    parentFolder: "Sports",
  },
  "Art & Design": {
    description: "Illustration, UI/UX, 3D modeling, photography, filmmaking craft",
    parentFolder: "Art & Design",
  },
  "DIY & Maker": {
    description: "Woodworking, electronics, crafts, home improvement, 3D printing",
    parentFolder: "DIY & Automotive",
  },
  "Cars & Automotive": {
    description: "Car reviews, motorsports, restoration, EVs, mechanical repair",
    parentFolder: "DIY & Automotive",
  },
  "Uncategorized / Inactive": {
    description: "Ambiguous topic, sparse uploads, or inactive channel",
    parentFolder: "Uncategorized / Inactive",
  },
};

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  return trimmed;
}

function buildPass1PromptPayload(batch: ChannelClassificationInput[]) {
  return batch.map((ch) => ({
    ytChannelId: ch.ytChannelId,
    title: ch.title,
    channelBio: ch.description.slice(0, 250),
    recentVideos: ch.recentVideos.slice(0, 6).map((v) => ({
      title: v.title,
      description: (v.description ?? "").slice(0, 250),
    })),
  }));
}

export class CategorizerService {
  private getGeminiClient(): GoogleGenAI {
    return new GoogleGenAI({ apiKey: getEnv().GEMINI_API_KEY });
  }

  private async callGeminiPass1(
    batch: ChannelClassificationInput[],
    model: string
  ): Promise<Pass1ChannelOutput[]> {
    const ai = this.getGeminiClient();
    const promptPayload = buildPass1PromptPayload(batch);

    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: [
                "Classify each YouTube channel based primarily on its recent video titles and descriptions (fall back to channelBio only when recentVideos is empty).",
                "Return a JSON array with one entry per ytChannelId.",
                "If a channel has no recent videos and an ambiguous bio, set rawCategory to 'Uncategorized / Inactive' and confidence to 'low'.",
                "Keep rationale under 15 words.",
                JSON.stringify(promptPayload),
              ].join("\n\n"),
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              ytChannelId: { type: Type.STRING },
              rawCategory: { type: Type.STRING },
              subTags: { type: Type.ARRAY, items: { type: Type.STRING } },
              rationale: { type: Type.STRING },
              confidence: { type: Type.STRING, enum: ["high", "medium", "low"] },
            },
            required: ["ytChannelId", "rawCategory", "subTags", "rationale", "confidence"],
          },
        },
      },
    });

    return Pass1BatchOutputSchema.parse(JSON.parse(stripJsonFences(response.text ?? "[]")));
  }

  private async callGeminiDecisionsPass1(
    batch: ChannelClassificationInput[],
    model: string
  ): Promise<Pass1ChannelOutput[]> {
    const ai = this.getGeminiClient();
    const promptPayload = buildPass1PromptPayload(batch);
    const normalizedModel = model.startsWith("models/") ? model : `models/${model}`;

    const criteria: Record<string, string> = {};
    for (const [topic, meta] of Object.entries(CANONICAL_YOUTUBE_TOPICS)) {
      criteria[topic] = meta.description;
    }

    const questions: Record<
      string,
      { type: "choice"; instructions: string; criteria: Record<string, string> }
    > = {};
    for (const ch of batch) {
      questions[ch.ytChannelId] = {
        type: "choice",
        instructions: `Classify YouTube channel "${ch.title}" (ytChannelId: "${ch.ytChannelId}") based primarily on its recentVideos titles/descriptions, falling back to channelBio only if recentVideos is empty.`,
        criteria,
      };
    }

    const response = await ai.decisions.create({
      model: normalizedModel,
      input: JSON.stringify(promptPayload),
      questions,
    });

    const answers = response.answers ?? {};
    return batch.map((ch) => {
      const ans = answers[ch.ytChannelId];
      if (!ans || ans.type !== "choice") {
        return {
          ytChannelId: ch.ytChannelId,
          rawCategory: "Uncategorized / Inactive",
          subTags: [],
          rationale: "No decision returned",
          confidence: "low" as const,
        };
      }

      const confScore = ans.confidence;
      const confidence: "high" | "medium" | "low" =
        confScore >= 0.7 ? "high" : confScore >= 0.4 ? "medium" : "low";
      const topVideos = ch.recentVideos
        .slice(0, 2)
        .map((v) => v.title.slice(0, 32))
        .join(", ");
      const pct = Math.round(confScore * 100);
      const rationale = topVideos
        ? `${ans.choice} (${pct}% match) · Recent: ${topVideos}`.slice(0, 120)
        : `${ans.choice} (${pct}% match from channel bio)`;

      return {
        ytChannelId: ch.ytChannelId,
        rawCategory: ans.choice,
        subTags: [],
        rationale,
        confidence,
      };
    });
  }

  private async callOpenAiCompatibleJson<T>(
    provider: Extract<AiProvider, "openai" | "cloudflare">,
    model: string,
    systemPrompt: string,
    userContent: string,
    schemaName: string,
    jsonSchema: Record<string, unknown>
  ): Promise<T> {
    const env = getEnv();
    const baseUrl =
      provider === "cloudflare"
        ? `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`
        : (env.AI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");

    const apiKey =
      provider === "cloudflare" ? env.CLOUDFLARE_API_TOKEN : env.OPENAI_API_KEY;

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: schemaName,
            strict: true,
            schema: jsonSchema,
          },
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`${provider} AI request failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? "{}";
    return JSON.parse(stripJsonFences(content)) as T;
  }

  private async callOpenAiCompatiblePass1(
    provider: Extract<AiProvider, "openai" | "cloudflare">,
    batch: ChannelClassificationInput[],
    model: string
  ): Promise<Pass1ChannelOutput[]> {
    const promptPayload = buildPass1PromptPayload(batch);
    const parsed = await this.callOpenAiCompatibleJson<{ items?: unknown }>(
      provider,
      model,
      "You classify YouTube channels from recent video titles and descriptions. Output strict JSON only.",
      [
        "Classify each YouTube channel based primarily on its recentVideos (fall back to channelBio only when recentVideos is empty).",
        "If recentVideos is empty and bio is ambiguous, set rawCategory to 'Uncategorized / Inactive' and confidence to 'low'.",
        "Keep rationale under 15 words.",
        JSON.stringify(promptPayload),
      ].join("\n\n"),
      "channel_classifications",
      {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                ytChannelId: { type: "string" },
                rawCategory: { type: "string" },
                subTags: { type: "array", items: { type: "string" } },
                rationale: { type: "string" },
                confidence: { type: "string", enum: ["high", "medium", "low"] },
              },
              required: ["ytChannelId", "rawCategory", "subTags", "rationale", "confidence"],
              additionalProperties: false,
            },
          },
        },
        required: ["items"],
        additionalProperties: false,
      }
    );

    return Pass1BatchOutputSchema.parse(parsed.items ?? []);
  }

  async classifyPass1Uncached(
    channels: ChannelClassificationInput[],
    onBatchDone?: (completed: number, total: number) => void
  ): Promise<Map<string, Pass1ChannelOutput>> {
    const results = new Map<string, Pass1ChannelOutput>();
    if (channels.length === 0) return results;

    const toClassify: ChannelClassificationInput[] = [];
    for (const ch of channels) {
      if (ch.recentVideos.length === 0 && !ch.description.trim()) {
        const fallback: Pass1ChannelOutput = {
          ytChannelId: ch.ytChannelId,
          rawCategory: "Uncategorized / Inactive",
          subTags: [],
          rationale: "No recent uploads or channel bio available",
          confidence: "low",
        };
        results.set(ch.ytChannelId, fallback);
        await prisma.channelCache.update({
          where: { ytChannelId: ch.ytChannelId },
          data: {
            rawCategory: fallback.rawCategory,
            subTags: fallback.subTags,
            aiRationale: fallback.rationale,
            aiConfidence: fallback.confidence,
            aiClassifiedAt: new Date(),
          },
        });
      } else {
        toClassify.push(ch);
      }
    }

    const env = getEnv();
    const provider = env.AI_PROVIDER;
    const model = resolveAiModel(env);

    for (let i = 0; i < toClassify.length; i += PASS1_BATCH_SIZE) {
      const batch = toClassify.slice(i, i + PASS1_BATCH_SIZE);

      try {
        let parsed: Pass1ChannelOutput[];
        if (provider === "gemini-decisions") {
          parsed = await this.callGeminiDecisionsPass1(batch, model);
        } else if (provider === "openai" || provider === "cloudflare") {
          parsed = await this.callOpenAiCompatiblePass1(provider, batch, model);
        } else {
          parsed = await this.callGeminiPass1(batch, model);
        }

        const now = new Date();
        for (const item of parsed) {
          results.set(item.ytChannelId, item);
          await prisma.channelCache.update({
            where: { ytChannelId: item.ytChannelId },
            data: {
              rawCategory: item.rawCategory,
              subTags: item.subTags,
              aiRationale: item.rationale,
              aiConfidence: item.confidence,
              aiClassifiedAt: now,
            },
          });
        }
      } catch {
        for (const ch of batch) {
          if (!results.has(ch.ytChannelId)) {
            results.set(ch.ytChannelId, {
              ytChannelId: ch.ytChannelId,
              rawCategory: "Uncategorized / Inactive",
              subTags: [],
              rationale: "Fallback classification due to AI timeout",
              confidence: "low",
            });
          }
        }
      }

      onBatchDone?.(Math.min(i + PASS1_BATCH_SIZE, toClassify.length), toClassify.length);
    }

    return results;
  }

  private normalizeDecisionsPass2Deterministic(
    rawCategoryCounts: Array<{ rawCategory: string; channelCount: number }>
  ): Map<string, string> {
    const mapping = new Map<string, string>();
    // If <= 15 topics already, keep them directly; otherwise roll smaller topics up into parentFolder
    if (rawCategoryCounts.length <= 15) {
      for (const item of rawCategoryCounts) {
        mapping.set(item.rawCategory, item.rawCategory);
      }
      return mapping;
    }

    const sorted = [...rawCategoryCounts].sort((a, b) => b.channelCount - a.channelCount);
    const distinctFolders = new Set(sorted.map((s) => s.rawCategory));

    // Roll up smallest topics into parentFolder until <= 15 folders
    for (let idx = sorted.length - 1; idx >= 0 && distinctFolders.size > 15; idx--) {
      const item = sorted[idx];
      const parent = CANONICAL_YOUTUBE_TOPICS[item.rawCategory]?.parentFolder ?? item.rawCategory;
      if (parent !== item.rawCategory) {
        mapping.set(item.rawCategory, parent);
        distinctFolders.delete(item.rawCategory);
        distinctFolders.add(parent);
      }
    }

    for (const item of rawCategoryCounts) {
      if (!mapping.has(item.rawCategory)) {
        mapping.set(item.rawCategory, item.rawCategory);
      }
    }
    return mapping;
  }

  async normalizeFoldersPass2(
    rawCategoryCounts: Array<{ rawCategory: string; channelCount: number }>
  ): Promise<Map<string, string>> {
    const mapping = new Map<string, string>();
    if (rawCategoryCounts.length === 0) return mapping;

    if (rawCategoryCounts.length <= 8) {
      for (const item of rawCategoryCounts) {
        mapping.set(item.rawCategory, item.rawCategory);
      }
      return mapping;
    }

    const env = getEnv();
    const provider = env.AI_PROVIDER;
    const model = resolveAiModel(env);

    // Decisions API uses a deterministic closed-set rollup (0 LLM tokens!)
    if (provider === "gemini-decisions") {
      return this.normalizeDecisionsPass2Deterministic(rawCategoryCounts);
    }

    try {
      const instruction = [
        "Consolidate these raw YouTube channel categories into 6 to 15 clean, intuitive, mutually exclusive folder names (e.g., 'Tech & Engineering', 'News & Politics', 'Science & Explainers', 'Gaming', 'Finance & Business').",
        "Preserve 'Uncategorized / Inactive' if present.",
        "Return a mapping covering EVERY input rawCategory exactly.",
        JSON.stringify(rawCategoryCounts),
      ].join("\n\n");

      let parsed: Array<{ rawCategory: string; folderName: string }>;

      if (provider === "openai" || provider === "cloudflare") {
        const res = await this.callOpenAiCompatibleJson<{ items?: unknown }>(
          provider,
          model,
          "You consolidate YouTube channel categories into 6 to 15 clean folder names. Output strict JSON only.",
          instruction,
          "folder_normalization",
          {
            type: "object",
            properties: {
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    rawCategory: { type: "string" },
                    folderName: { type: "string" },
                  },
                  required: ["rawCategory", "folderName"],
                  additionalProperties: false,
                },
              },
            },
            required: ["items"],
            additionalProperties: false,
          }
        );
        parsed = Pass2MappingOutputSchema.parse(res.items ?? []);
      } else {
        const ai = this.getGeminiClient();
        const response = await ai.models.generateContent({
          model,
          contents: [{ role: "user", parts: [{ text: instruction }] }],
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  rawCategory: { type: Type.STRING },
                  folderName: { type: Type.STRING },
                },
                required: ["rawCategory", "folderName"],
              },
            },
          },
        });
        parsed = Pass2MappingOutputSchema.parse(
          JSON.parse(stripJsonFences(response.text ?? "[]"))
        );
      }

      for (const entry of parsed) {
        mapping.set(entry.rawCategory, entry.folderName);
      }
    } catch {
      for (const item of rawCategoryCounts) {
        mapping.set(item.rawCategory, item.rawCategory);
      }
    }

    for (const item of rawCategoryCounts) {
      if (!mapping.has(item.rawCategory)) {
        mapping.set(item.rawCategory, item.rawCategory);
      }
    }

    return mapping;
  }
}

export const categorizerService = new CategorizerService();

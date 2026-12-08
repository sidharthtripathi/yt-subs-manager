import { z } from "zod";

export const AiProviderSchema = z.enum([
  "gemini",
  "gemini-decisions",
  "openai",
  "cloudflare",
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-2.5-flash-lite",
  "gemini-decisions": "gemini-decision-1",
  openai: "gpt-5-nano",
  cloudflare: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
};

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_URL: z.string().url().default("http://localhost:3000"),

    SESSION_SIGNING_SECRET: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/, "SESSION_SIGNING_SECRET must be a 64-character hex string"),
    TOKEN_ENCRYPTION_KEY: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/, "TOKEN_ENCRYPTION_KEY must be a 64-character hex string"),

    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).default("redis://localhost:6379"),

    AUTH_MODE: z.enum(["hosted", "byok"]).default("hosted"),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_REDIRECT_URI: z.string().url().default("http://localhost:3000/api/auth/callback"),

    YOUTUBE_DAILY_PROJECT_QUOTA: z.coerce.number().int().positive().default(10000),
    YOUTUBE_ACCOUNT_DAILY_INSERT_CAP: z.coerce.number().int().min(1).max(75).default(70),
    INACTIVITY_REVOKE_HOURS: z.coerce.number().positive().default(72),

    // Pluggable AI Categorization
    AI_PROVIDER: AiProviderSchema.default("gemini"),
    AI_MODEL: z.string().optional(),
    AI_BASE_URL: z.string().url().optional(),

    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().optional(), // Legacy alias for AI_MODEL when AI_PROVIDER=gemini

    OPENAI_API_KEY: z.string().optional(),

    CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
    CLOUDFLARE_API_TOKEN: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.AI_PROVIDER === "gemini" || data.AI_PROVIDER === "gemini-decisions") &&
      !data.GEMINI_API_KEY
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GEMINI_API_KEY"],
        message: `GEMINI_API_KEY is required when AI_PROVIDER=${data.AI_PROVIDER}`,
      });
    }
    if (data.AI_PROVIDER === "openai" && !data.OPENAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OPENAI_API_KEY"],
        message: "OPENAI_API_KEY is required when AI_PROVIDER=openai",
      });
    }
    if (
      data.AI_PROVIDER === "cloudflare" &&
      (!data.CLOUDFLARE_ACCOUNT_ID || !data.CLOUDFLARE_API_TOKEN)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLOUDFLARE_API_TOKEN"],
        message:
          "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required when AI_PROVIDER=cloudflare",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function resolveAiModel(env: Env): string {
  if (env.AI_MODEL && env.AI_MODEL.trim().length > 0) {
    return env.AI_MODEL.trim();
  }
  if (env.AI_PROVIDER === "gemini" && env.GEMINI_MODEL && env.GEMINI_MODEL.trim().length > 0) {
    return env.GEMINI_MODEL.trim();
  }
  return DEFAULT_AI_MODELS[env.AI_PROVIDER];
}

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

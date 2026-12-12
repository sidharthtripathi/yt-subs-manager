import { z } from "zod";

export const AiProviderSchema = z.enum([
  "gemini",
  "gemini-decisions",
  "openai-compatible",
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-2.5-flash-lite",
  "gemini-decisions": "gemini-decision-1",
  "openai-compatible": "gpt-5.4-nano",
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

    AUTH_MODE: z.enum(["hosted", "byok"]).default("hosted"),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_REDIRECT_URI: z.string().url().default("http://localhost:3000/api/auth/callback"),

    YOUTUBE_DAILY_PROJECT_QUOTA: z.coerce.number().int().positive().default(10000),
    YOUTUBE_ACCOUNT_DAILY_INSERT_CAP: z.coerce.number().int().min(1).max(75).default(70),
    INACTIVITY_REVOKE_HOURS: z.coerce.number().positive().default(72),
    BILLING_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
    FREE_CHANNEL_LIMIT: z.coerce.number().int().positive().default(50),

    AI_PROVIDER: AiProviderSchema.default("gemini"),
    AI_MODEL: z.string().optional(),
    AI_BASE_URL: z.string().url().optional(),
    AI_API_KEY: z.string().optional(),

    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().optional(),

    OPENAI_API_KEY: z.string().optional(),

    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_PRICE_ID: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    BILLING_WEBHOOK_SECRET: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    NOTIFY_FROM_EMAIL: z.string().email().optional(),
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
    if (data.AI_PROVIDER === "openai-compatible" && !data.AI_API_KEY && !data.OPENAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AI_API_KEY"],
        message: "AI_API_KEY or OPENAI_API_KEY is required when AI_PROVIDER=openai-compatible",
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

export function resolveOpenAiApiKey(env: Env): string {
  return env.AI_API_KEY || env.OPENAI_API_KEY || "";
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

import { z } from "zod";

export const SlotSchema = z.enum(["A", "B"]);
export type Slot = z.infer<typeof SlotSchema>;

export const RevokeRequestSchema = z.object({
  slot: z.enum(["A", "B", "ALL"]),
});

export const IngestRequestSchema = z.object({
  forceRefresh: z.boolean().optional().default(false),
});

export const MigrationActionSchema = z.enum(["MOVE", "COPY_ONLY", "UNSUBSCRIBE_ONLY"]);
export type MigrationAction = z.infer<typeof MigrationActionSchema>;

export const MigrationMoveSchema = z.object({
  ytChannelId: z.string().min(1),
  fromSlot: SlotSchema,
  toSlot: SlotSchema,
  action: MigrationActionSchema.default("MOVE"),
});

export const CreateMigrationRequestSchema = z.object({
  moves: z.array(MigrationMoveSchema).min(1).max(2000),
});

export const MigrationCommandSchema = z.object({
  command: z.enum(["RESUME", "CANCEL"]),
});

export const VideoPreviewSchema = z.object({
  videoId: z.string(),
  title: z.string(),
  description: z.string().optional(),
  publishedAt: z.string(),
  thumbnailUrl: z.string(),
  url: z.string(),
});
export type VideoPreview = z.infer<typeof VideoPreviewSchema>;

export const Pass1ChannelOutputSchema = z.object({
  ytChannelId: z.string(),
  rawCategory: z.string(),
  subTags: z.array(z.string()),
  rationale: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type Pass1ChannelOutput = z.infer<typeof Pass1ChannelOutputSchema>;

export const Pass1BatchOutputSchema = z.array(Pass1ChannelOutputSchema);

export const Pass2MappingOutputSchema = z.array(
  z.object({
    rawCategory: z.string(),
    folderName: z.string(),
  })
);

export interface AccountSummaryDTO {
  slot: Slot;
  status: "CONNECTED" | "CHANNEL_UNINITIALIZED" | "REVOKED" | "ERROR";
  tokenStatus: "VALID" | "REVOKED" | "MISSING_REFRESH";
  ytChannelId: string | null;
  ytChannelTitle: string | null;
  ytChannelHandle: string | null;
  ytChannelAvatarUrl: string | null;
  dailyInsertCount: number;
  dailyInsertWindowAt: string;
  connectedAt: string;
}

export interface ChannelNodeDTO {
  ytChannelId: string;
  title: string;
  avatarUrl: string | null;
  folderName: string;
  aiRationale: string | null;
  aiConfidence: string | null;
  recentVideos: VideoPreview[];
  ownedByA: boolean;
  ownedByB: boolean;
  rssFailed?: boolean;
  subIdA?: string;
  subIdB?: string;
}

export interface IngestProgressEvent {
  jobId: string;
  phase: "SUBSCRIPTIONS" | "RSS" | "AI_PASS_1" | "AI_PASS_2" | "SAVING" | "COMPLETED" | "ERROR";
  message: string;
  totalChannels?: number;
  processedChannels?: number;
  folderCount?: number;
  degradedReasons?: string[];
}

export interface MigrationProgressEvent {
  jobId: string;
  status:
    | "QUEUED"
    | "RUNNING"
    | "PAUSED_QUOTA"
    | "PAUSED_AUTH"
    | "COMPLETED"
    | "CANCELLED"
    | "FAILED";
  totalItems: number;
  completedItems: number;
  failedItems: number;
  pauseReason?: string | null;
  pauseCode?: "PROJECT_QUOTA" | "ACCOUNT_CAP" | "AUTH_EXPIRED" | null;
  resumeAfter?: string | null;
  currentChannelTitle?: string;
}

# Low-Level System Design (LLD) — SubSplit

## 1. Repository & Directory Structure
Single Next.js App Router TypeScript repository with clean separation between UI, HTTP route handlers, domain services, repositories, and background workers.

```text
subsplit/
├── prisma/
│   ├── schema.prisma                 # PostgreSQL schema
│   └── migrations/
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx                  # Landing / Trust overview + Launch Workbench
│   │   ├── workbench/
│   │   │   └── page.tsx              # Dual-account 3-level split workbench
│   │   └── api/
│   │       ├── auth/
│   │       │   ├── connect/route.ts  # GET ?slot=A|B -> Google OAuth redirect
│   │       │   ├── callback/route.ts # GET OAuth callback -> encrypt & persist
│   │       │   └── revoke/route.ts   # POST ?slot=A|B|ALL -> revoke & wipe
│   │       ├── workspace/
│   │       │   ├── route.ts          # GET workspace status, accounts, expiry countdown
│   │       │   ├── ingest/
│   │       │   │   ├── route.ts      # POST trigger subscription fetch + AI categorization
│   │       │   │   └── [jobId]/
│   │       │   │       ├── route.ts  # GET ingest job status
│   │       │   │       └── stream/route.ts # GET SSE ingest progress updates
│   │       │   └── subscriptions/route.ts # GET full 3-level tree payload
│   │       ├── migrations/
│   │       │   ├── route.ts          # POST submit diff -> create MigrationJob
│   │       │   ├── [jobId]/route.ts  # GET job progress / POST resume / DELETE cancel
│   │       │   └── [jobId]/stream/route.ts # GET SSE live updates
│   │       └── health/route.ts       # GET DB + Redis health check
│   ├── components/
│   │   ├── layout/
│   │   │   ├── TrustHeader.tsx       # 72h live countdown + "Revoke & Wipe Now" button
│   │   │   └── AccountConnectCard.tsx
│   │   └── workbench/
│   │       ├── WorkbenchShell.tsx    # Top toolbar, search bar, diff summary, Sync CTA
│   │       ├── AccountColumn.tsx     # Left (A) or Right (B) scrollable tree container
│   │       ├── CategoryFolderNode.tsx # Level 1: Folder header + Move Folder action
│   │       ├── ChannelRowNode.tsx    # Level 2: Channel metadata + Move Channel action
│   │       ├── VideoPreviewList.tsx  # Level 3: First 3 videos + "Show more" (up to 15)
│   │       ├── DiffReviewModal.tsx   # Pre-sync summary + 75/day batch estimate
│   │       └── SyncProgressBanner.tsx # Live progress bar + Pause/Resume controls
│   ├── stores/
│   │   └── workbenchStore.ts         # Zustand store: server snapshot + stagedMoves diff
│   ├── server/
│   │   ├── db/prisma.ts              # Singleton Prisma client
│   │   ├── queue/
│   │   │   ├── redis.ts              # Singleton ioredis client
│   │   │   ├── queues.ts             # BullMQ queue definitions (ingest, migration, sweeper)
│   │   │   └── worker-entrypoint.ts  # Standalone Node process booting all BullMQ workers
│   │   ├── middleware/
│   │   │   └── workspaceSession.ts   # Validate/create signed cookie + touch last_active_at
│   │   ├── services/
│   │   │   ├── crypto.service.ts     # AES-256-GCM encrypt/decrypt
│   │   │   ├── oauth.service.ts      # PKCE, code exchange, locked token refresh, Google revoke
│   │   │   ├── youtube.service.ts    # Typed wrappers for channels.list & subscriptions.*
│   │   │   ├── rss.service.ts        # Concurrent RSS fetcher + XML parser + ChannelCache
│   │   │   ├── categorizer.service.ts # Gemini 2-pass Structured Output classifier
│   │   │   ├── migration.service.ts  # Diff validation, job creation, quota ledger checks
│   │   │   └── cleanup.service.ts    # Revoke tokens + cascading hard delete
│   │   └── workers/
│   │       ├── ingest.worker.ts
│   │       ├── migration.worker.ts
│   │       └── inactivity-sweeper.worker.ts
│   └── lib/
│       ├── env.ts                    # Zod-validated environment variables
│       ├── schemas.ts                # Shared Zod DTOs & LLM JSON schemas
│       └── errors.ts                 # Typed domain errors (QuotaExceeded, RateLimited, etc.)
└── package.json
```

---

## 2. Database Schema (`prisma/schema.prisma`)

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum AccountSlot {
  A
  B
}

enum ConnectionStatus {
  CONNECTED
  CHANNEL_UNINITIALIZED
  REVOKED
  ERROR
}

enum MigrationJobStatus {
  QUEUED
  RUNNING
  PAUSED_RATE_LIMIT
  PAUSED_QUOTA
  COMPLETED
  CANCELLED
}

enum MigrationItemAction {
  MOVE      // Subscribe on target, then unsubscribe from source
  COPY_ONLY // Subscribe on target only
}

enum MigrationItemStatus {
  PENDING
  SUBSCRIBING_TARGET
  TARGET_SUBSCRIBED
  UNSUBSCRIBING_SOURCE
  COMPLETED
  PAUSED_RATE_LIMIT
  FAILED
}

model Workspace {
  id            String   @id @default(cuid())
  sessionHash   String   @unique // SHA-256 hash of opaque cookie token
  createdAt     DateTime @default(now())
  lastActiveAt  DateTime @default(now())

  accounts      AccountConnection[]
  subscriptions WorkspaceSubscription[]
  migrationJobs MigrationJob[]

  @@index([lastActiveAt]) // Critical index for 72h inactivity sweeper
}

model AccountConnection {
  id                    String           @id @default(cuid())
  workspaceId           String
  slot                  AccountSlot
  status                ConnectionStatus @default(CONNECTED)

  // Populated via channels.list(mine=true) — NO email/profile scope required
  ytChannelId           String?
  ytChannelTitle        String?
  ytChannelHandle       String?
  ytChannelAvatarUrl    String?

  // AES-256-GCM encrypted payload: "<iv_b64>:<authTag_b64>:<ciphertext_b64>"
  encryptedAccessToken  String
  encryptedRefreshToken String
  encryptionKeyVersion  Int              @default(1)
  tokenExpiresAt        DateTime

  // Per-account 75 subs/day safety tracker (capped at 70/24h)
  dailyInsertCount      Int              @default(0)
  dailyInsertWindowAt   DateTime         @default(now())

  connectedAt           DateTime         @default(now())
  updatedAt             DateTime         @updatedAt

  workspace             Workspace        @relation(fields: [workspaceId], references: [id], onDelete: Cascade)

  @@unique([workspaceId, slot])
}

// Global, non-PII public channel cache (shared across all users, 24h TTL)
model ChannelCache {
  ytChannelId       String   @id
  title             String
  avatarUrl         String?
  description       String?

  // Array of up to 15 recent videos: [{ videoId, title, description, publishedAt, thumbnailUrl, url }]
  recentVideosJson  Json
  rssFetchedAt      DateTime

  // Pass-1 AI baseline output (reused across workspaces)
  rawCategory       String?
  subTags           String[] @default([])
  aiRationale       String?
  aiConfidence      String?  // "high" | "medium" | "low"
  aiClassifiedAt    DateTime?

  updatedAt         DateTime @updatedAt

  @@index([rssFetchedAt])
}

model WorkspaceSubscription {
  id                  String      @id @default(cuid())
  workspaceId         String
  slot                AccountSlot // Which account currently owns this subscription
  ytChannelId         String
  ytSubscriptionId    String      // REQUIRED for YouTube subscriptions.delete
  channelTitle        String
  channelAvatarUrl    String?

  // Pass-2 normalized folder label specific to this workspace
  folderName          String      @default("Uncategorized")
  aiRationale         String?
  aiConfidence        String?     // "high" | "medium" | "low"

  workspace           Workspace   @relation(fields: [workspaceId], references: [id], onDelete: Cascade)

  @@unique([workspaceId, slot, ytChannelId])
  @@index([workspaceId, folderName])
}

model MigrationJob {
  id               String             @id @default(cuid())
  workspaceId      String
  status           MigrationJobStatus @default(QUEUED)
  totalItems       Int
  completedItems   Int                @default(0)
  failedItems      Int                @default(0)
  pauseReason      String?
  resumeAfter      DateTime?
  createdAt        DateTime           @default(now())
  updatedAt        DateTime           @updatedAt

  workspace        Workspace          @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  items            MigrationItem[]

  @@index([workspaceId, status])
}

model MigrationItem {
  id                     String              @id @default(cuid())
  jobId                  String
  ytChannelId            String
  channelTitle           String
  sourceSlot             AccountSlot
  targetSlot             AccountSlot
  sourceSubscriptionId   String?             // Used for Step 2 (DELETE on source)
  action                 MigrationItemAction @default(MOVE)
  status                 MigrationItemStatus @default(PENDING)
  lastError              String?
  attempts               Int                 @default(0)
  updatedAt              DateTime            @updatedAt

  job                    MigrationJob        @relation(fields: [jobId], references: [id], onDelete: Cascade)

  @@index([jobId, status])
}
```

---

## 3. REST & SSE API Contracts

All `/api/workspace/*` and `/api/migrations/*` routes pass through `requireWorkspaceSession(req)`, which validates the signed `subsplit_sid` cookie and updates `workspace.lastActiveAt = new Date()`.

| Endpoint | Method | Request / Params | Response (200 OK) |
| :--- | :--- | :--- | :--- |
| `/api/auth/connect` | `GET` | `?slot=A` or `?slot=B` | `302 Redirect` to Google OAuth (`scope=https://www.googleapis.com/auth/youtube.force-ssl`, `access_type=offline`, `prompt=select_account consent`, PKCE `S256`). |
| `/api/auth/callback` | `GET` | `?code=...&state=...` | Validates state in Redis, exchanges tokens, runs `channels.list(mine=true)`, blocks duplicate account on both slots, saves encrypted tokens, `302 Redirect /workbench`. |
| `/api/auth/revoke` | `POST` | `{ "slot": "A" \| "B" \| "ALL" }` | Calls Google `/revoke`, deletes slot (or cascades entire `Workspace` + clears cookie if `ALL`). Returns `{ "revoked": true }`. |
| `/api/workspace` | `GET` | — | `{ workspaceId, lastActiveAt, expiresAt, accountA, accountB, activeJob }` (never includes tokens). |
| `/api/workspace/ingest` | `POST` | `{ "forceRefresh": false }` | Enqueues BullMQ `ingest` job. Returns `202 { "jobId": "..." }`. |
| `/api/workspace/ingest/[jobId]` | `GET` | — | Returns current ingest job status, phase, and counts. |
| `/api/workspace/ingest/[jobId]/stream` | `GET` | — | `text/event-stream` pushing real-time ingest & categorization progress (`progress`, `completed`, `error`). |
| `/api/workspace/subscriptions` | `GET` | — | Returns normalized 3-level payload grouped by slot and folder, including up to 15 cached `recentVideos` per channel. |
| `/api/migrations` | `POST` | `{ "moves": [{ "ytChannelId", "fromSlot", "toSlot", "action": "MOVE" \| "COPY_ONLY" }] }` | Validates ownership against DB, creates `MigrationJob` + `MigrationItem`s, enqueues BullMQ `migration` job. Returns `202 { "jobId", "totalItems", "estimatedDays" }`. |
| `/api/migrations/[jobId]` | `GET` | — | Returns job status, counters (`completedItems`, `failedItems`, `totalItems`), `pauseReason`, `resumeAfter`, and item statuses. |
| `/api/migrations/[jobId]` | `POST` | `{ "command": "RESUME" \| "CANCEL" }` | Resets `PAUSED_RATE_LIMIT` items to `PENDING` and re-enqueues worker, or marks job `CANCELLED`. |
| `/api/migrations/[jobId]/stream` | `GET` | — | `text/event-stream` pushing real-time progress events (`progress`, `paused`, `completed`, `error`). |

---

## 4. Core Service Specifications

### 4.1 `CryptoService` (`src/server/services/crypto.service.ts`)
- Algorithm: `aes-256-gcm` with 12-byte random IV (`crypto.randomBytes(12)`).
- Output format: `${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`.
- Key derived from 64-char hex `process.env.TOKEN_ENCRYPTION_KEY` (32 bytes).

### 4.2 `OAuthService` (`src/server/services/oauth.service.ts`)
- **`getValidAccessToken(connectionId: string): Promise<string>`**
  1. Load `AccountConnection`. If `tokenExpiresAt > now + 120s`, decrypt & return `accessToken`.
  2. Acquire a short Redis lock (`lock:refresh:{connectionId}`, TTL 10s) to prevent concurrent workers from racing on refresh.
  3. Call `POST https://oauth2.googleapis.com/token` with `grant_type=refresh_token`.
  4. If Google returns `400 invalid_grant`, mark `AccountConnection.status = 'REVOKED'` and throw `AccountRevokedError`.
  5. Encrypt new `access_token` (and rotated `refresh_token` if returned), persist to DB, release lock, return plaintext token in memory only.
- **`revokeGoogleToken(token: string): Promise<void>`**
  - `POST https://oauth2.googleapis.com/revoke`
  - Header: `Content-Type: application/x-www-form-urlencoded`
  - Body: `token=${encodeURIComponent(token)}`
  - Treat HTTP `200` and HTTP `400` (`invalid_token`) as revoked. Throw on `5xx`/network timeout so BullMQ retries with exponential backoff.

### 4.3 `RssService` (`src/server/services/rss.service.ts`)
- Fetch URL: `https://www.youtube.com/feeds/videos.xml?channel_id=${ytChannelId}`
- Concurrency cap: `pLimit(15)` per worker process; request timeout: `5000ms`.
- Parse XML `<feed><entry>` nodes via `fast-xml-parser` extracting:
  - `videoId` (`yt:videoId`)
  - `title` (`title`)
  - `description` (`media:group > media:description`, trimmed to 400 chars for storage)
  - `publishedAt` (`published`)
  - `thumbnailUrl` (`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`)
  - `url` (`https://www.youtube.com/watch?v=${videoId}`)
- Limit array to **15 most recent entries** (the native YouTube RSS maximum).
- **Fallback:** If RSS returns HTTP `404` or `0` entries, persist `recentVideosJson: []` so the categorizer falls back gracefully to channel title + snippet description without burning `search.list` quota.

### 4.4 `CategorizerService` (`src/server/services/categorizer.service.ts`)
Pluggable multi-provider text classifier controlled via `AI_PROVIDER` (`"gemini" | "gemini-decisions" | "openai" | "cloudflare"`) and `AI_MODEL`:
- **`gemini`** (default `gemini-2.5-flash-lite`): Uses `@google/genai` with strict `responseMimeType: "application/json"` and `responseSchema`.
- **`gemini-decisions`** (`gemini-decision-1`): Uses `@google/genai` `client.decisions.create` (0 output tokens) over a curated 20-topic YouTube taxonomy with deterministic video-grounded rationales and deterministic Pass-2 rollup.
- **`openai`** (default `gpt-5-nano`, or any OpenAI-compatible `AI_BASE_URL`) & **`cloudflare`** (default `@cf/meta/llama-3.1-8b-instruct-fp8-fast`): Uses `/chat/completions` with `response_format: { type: "json_schema", strict: true }`.

- **Pass 1 — Channel Classification (Cached Globally for 24h):**
  - Batch **15 channels** per LLM call.
  - Input per channel: `{ ytChannelId, title, recentVideos: last 6 videos { title, description (first 250 chars) } }`.
  - Strict JSON Output Schema:
    ```json
    {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "ytChannelId": { "type": "string" },
          "rawCategory": { "type": "string", "description": "Concise 1-3 word topic label based strictly on recent videos" },
          "subTags": { "type": "array", "items": { "type": "string" } },
          "rationale": { "type": "string", "description": "Max 15 words explaining why based on recent uploads" },
          "confidence": { "type": "string", "enum": ["high", "medium", "low"] }
        },
        "required": ["ytChannelId", "rawCategory", "subTags", "rationale", "confidence"]
      }
    }
    ```
- **Pass 2 — Workspace Taxonomy Normalization (1 Fast Call per Workspace):**
  - Input: Unique list of `{ rawCategory, channelCount }` across all channels in the workspace.
  - Instruction: Consolidate into **6 to 15 intuitive, mutually exclusive folder names** (e.g., `"Software & AI"`, `"News & Current Affairs"`, `"Science & Explainers"`, `"Fitness & Health"`, `"Music & Culture"`). Never invent channels; return an exact lookup map `{ rawCategory -> normalizedFolderName }`.

### 4.5 `MigrationWorker` (`src/server/workers/migration.worker.ts`)
Processes one `MigrationJob` sequentially per workspace (with `400ms` pacing between YouTube API write calls to avoid burst abuse):

1. Check **Project Quota Ledger** in Redis (`quota:yt:{YYYY-MM-DD-PT}`). Reserve `100` units for `MOVE` (`50` for `COPY_ONLY`). If insufficient quota remains, set job status to `PAUSED_QUOTA`, set `resumeAfter = nextMidnightPacificTime()`, and exit cleanly.
2. Check **Target Account Daily Cap**: Reset `dailyInsertCount = 0` if `now - dailyInsertWindowAt >= 24h`. If `dailyInsertCount >= 70`, set remaining items to `PAUSED_RATE_LIMIT`, set job status to `PAUSED_RATE_LIMIT` with `resumeAfter = dailyInsertWindowAt + 24h`, and exit cleanly.
3. **Phase 1 — Subscribe on Target:**
   - Update item status -> `SUBSCRIBING_TARGET`.
   - Check if `WorkspaceSubscription` already exists on `targetSlot` for `ytChannelId`.
   - If not present, call `POST https://www.googleapis.com/youtube/v3/subscriptions?part=snippet` with body `{ snippet: { resourceId: { kind: "youtube#channel", channelId: ytChannelId } } }`.
   - On `200 OK` or `403` (`reason === "subscriptionDuplicate"`):
     - Increment `targetAccount.dailyInsertCount` (only on actual insert).
     - Update item status -> `TARGET_SUBSCRIBED`.
   - On `403` (`quotaExceeded` / `dailyLimitExceeded`) or `429`:
     - Revert item to `PAUSED_RATE_LIMIT`, pause job, and stop loop.
4. **Phase 2 — Unsubscribe from Source (Only if `action === "MOVE"` and Phase 1 succeeded):**
   - Update item status -> `UNSUBSCRIBING_SOURCE`.
   - Call `DELETE https://www.googleapis.com/youtube/v3/subscriptions?id=${item.sourceSubscriptionId}`.
   - On `204 No Content` or `404` (`subscriptionNotFound`, already deleted):
     - Update `WorkspaceSubscription` rows in DB to reflect new ownership.
     - Mark item `COMPLETED`, increment `job.completedItems`, emit SSE `progress` event.
5. When all items finish, mark job `COMPLETED` and emit SSE `completed` event.

### 4.6 `InactivitySweeperWorker` (`src/server/workers/inactivity-sweeper.worker.ts`)
- Registered as a BullMQ repeatable job running every **15 minutes** (`pattern: "*/15 * * * *"`).
- Algorithm:
  ```typescript
  const cutoff = new Date(Date.now() - 72 * 60 * 60 * 1000);
  const expiredWorkspaces = await prisma.workspace.findMany({
    where: { lastActiveAt: { lt: cutoff } },
    include: { accounts: true },
    take: 200,
  });

  for (const ws of expiredWorkspaces) {
    for (const acc of ws.accounts) {
      const tokenToRevoke = acc.encryptedRefreshToken
        ? cryptoService.decrypt(acc.encryptedRefreshToken)
        : cryptoService.decrypt(acc.encryptedAccessToken);
      await oauthService.revokeGoogleToken(tokenToRevoke);
    }
    await migrationService.cancelWorkspaceJobs(ws.id);
    await prisma.workspace.delete({ where: { id: ws.id } }); // Cascades all user rows
  }
  ```

---

## 5. Frontend State & 3-Level Workbench Architecture

### Client State Model (`src/stores/workbenchStore.ts`)
Keep the server snapshot immutable and compute staged UI positions purely from a lightweight `stagedMoves` map so undo/reset and diff previews are trivial and bug-free:

```typescript
interface VideoPreview {
  videoId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string;
  url: string;
}

interface ChannelNode {
  ytChannelId: string;
  title: string;
  avatarUrl: string | null;
  folderName: string;
  aiRationale: string | null;
  recentVideos: VideoPreview[]; // Up to 15 cached from RSS
  ownedByA: boolean;
  ownedByB: boolean;
  subIdA?: string;
  subIdB?: string;
}

interface StagedMove {
  ytChannelId: string;
  fromSlot: 'A' | 'B';
  toSlot: 'A' | 'B';
  action: 'MOVE' | 'COPY_ONLY';
}

interface WorkbenchState {
  channels: Record<string, ChannelNode>;
  stagedMoves: Record<string, StagedMove>; // Keyed by `${fromSlot}:${ytChannelId}`
  expandedFolders: Record<string, boolean>; // Keyed by `${slot}:${folderName}`
  expandedChannels: Record<string, boolean>; // Keyed by `${slot}:${ytChannelId}`
  videoVisibleCount: Record<string, number>; // Default 3; "Show more" increments by 6 up to 15
  folderOverrides: Record<string, string>; // Local pre-sync folder reassignments keyed by `${slot}:${ytChannelId}`
  defaultAction: 'MOVE' | 'COPY_ONLY';
  searchQuery: string;

  moveFolder: (folderName: string, fromSlot: 'A' | 'B', toSlot: 'A' | 'B', action?: 'MOVE' | 'COPY_ONLY') => void;
  moveChannel: (ytChannelId: string, fromSlot: 'A' | 'B', toSlot: 'A' | 'B', action?: 'MOVE' | 'COPY_ONLY') => void;
  moveChannelToFolder: (slot: 'A' | 'B', ytChannelId: string, targetFolder: string) => void;
  setDefaultAction: (action: 'MOVE' | 'COPY_ONLY') => void;
  showMoreVideos: (slot: 'A' | 'B', ytChannelId: string) => void;
  resetStagedChanges: () => void;
}
```

### Component Hierarchy & Behavior
- **`TrustHeader.tsx`**: Displays live countdown (`Auto-revokes in Xh Ym`), least-privilege badge (`Scope: YouTube Subscriptions Only`), and red **`Revoke & Wipe Now`** button.
- **`AccountColumn.tsx`**: Renders all folders whose effective channels currently sit in that slot (`A` or `B`), sorted by channel count descending.
- **`CategoryFolderNode.tsx` (Level 1)**:
  - Expand/collapse chevron, folder label, channel count pill (`14 channels`), and **`Move Folder →`** (left column) / **`← Move Folder`** (right column).
- **`ChannelRowNode.tsx` (Level 2)**:
  - Expand/collapse chevron, avatar, title, subtle 1-line AI rationale, status pill (`Staged Move`, `On Both`), and **`Move →`** / **`← Move`** button.
- **`VideoPreviewList.tsx` (Level 3)**:
  - Slices `channel.recentVideos.slice(0, visibleCount)` where `visibleCount` defaults to **`3`**.
  - Renders compact horizontal cards (thumbnail, title, relative date like `4 days ago`, click opens YouTube in a new tab).
  - If `channel.recentVideos.length > visibleCount`, renders **`Show more videos (+6)`** button until all 15 cached items are visible.
# One-Shot Implementation Guide for AI Coding Agents

This file is the execution playbook for building **SubSplit** directly from `PRD.md`, `HLD.md`, and `LLD.md`. Follow the phases in strict order and obey all hard guardrails below.

---

## 1. Hard Guardrails (NEVER Violate)
1. **Least-Privilege OAuth Scope ONLY:** Request strictly `https://www.googleapis.com/auth/youtube.force-ssl`. Do **not** add `email`, `profile`, `openid`, or any other Google scope. Retrieve channel identity via `channels.list(part="snippet", mine=true)`.
2. **Never Delete Before Insert:** In `MigrationWorker`, ALWAYS confirm `subscriptions.insert` succeeds on the target account (or returns `subscriptionDuplicate`) BEFORE calling `subscriptions.delete` on the source account.
3. **Never Call `search.list`:** Fetch recent channel videos exclusively from YouTube's public RSS feed (`https://www.youtube.com/feeds/videos.xml?channel_id={channelId}`).
4. **72-Hour Auto-Revocation Must Be Real:** Do not just delete local DB rows—ALWAYS call `POST https://oauth2.googleapis.com/revoke` with the decrypted refresh token before deleting the `Workspace` record.
5. **Zero Plaintext Tokens:** Encrypt `access_token` and `refresh_token` with AES-256-GCM before persisting to PostgreSQL. Never return tokens in any API JSON response, RSC prop, or console log.
6. **Respect the 75 Subs/Day Cap:** Enforce a hard cap of **70 inserts per 24-hour rolling window per account** inside `MigrationWorker` and cleanly pause remaining items for resumption.
7. **3-Level Expandable UI Fidelity:** Level 1 = Category Folders (with Move Folder), Level 2 = Channels (with Move Channel), Level 3 = **3 videos shown initially** with an inline **"Show more"** button revealing up to 15 cached RSS videos without extra API calls.

---

## 2. Environment Variables (`.env.example`)

```bash
# App
NODE_ENV=development
APP_URL=http://localhost:3000

# Security (Generate with: openssl rand -hex 32)
SESSION_SIGNING_SECRET=replace_with_64_char_hex
TOKEN_ENCRYPTION_KEY=replace_with_64_char_hex

# Database & Redis
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/subsplit?schema=public
REDIS_URL=redis://localhost:6379

# Google OAuth 2.0 (YouTube Data API v3 enabled)
AUTH_MODE=hosted # "hosted" | "byok"
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/callback

# Quota & Safety Tunables
YOUTUBE_DAILY_PROJECT_QUOTA=10000
YOUTUBE_ACCOUNT_DAILY_INSERT_CAP=70
INACTIVITY_REVOKE_HOURS=72

# AI Categorization (Pluggable: "gemini" | "gemini-decisions" | "openai" | "cloudflare")
AI_PROVIDER=gemini
AI_MODEL=gemini-2.5-flash-lite
GEMINI_API_KEY=your_gemini_api_key
```

---

## 3. Deterministic Build Order

### Phase 1: Project Scaffold, Schema & Infrastructure
1. Initialize Next.js (App Router, TypeScript, Tailwind CSS, ESLint) with dependencies:
   `prisma`, `@prisma/client`, `ioredis`, `bullmq`, `zod`, `zustand`, `fast-xml-parser`, `p-limit`, `@google/genai`, `lucide-react`.
2. Create `docker-compose.yml` spinning up PostgreSQL 16 and Redis 7 for instant local verification.
3. Implement `src/lib/env.ts` (Zod validation), `src/lib/errors.ts`, and `src/lib/schemas.ts`.
4. Write `prisma/schema.prisma` exactly as specified in `LLD.md` and run `prisma generate`.

### Phase 2: Security, Dual-Slot OAuth & Revocation
1. Implement `CryptoService` (AES-256-GCM encrypt/decrypt with unit test verifying round-trip + tamper detection).
2. Implement `workspaceSession.ts` (creates/reads HMAC-signed `subsplit_sid` cookie, looks up `Workspace` by SHA-256 hash, updates `lastActiveAt = new Date()`).
3. Implement `OAuthService` (PKCE S256 generation, Redis state storage, token exchange, Redis-locked token refresh, and `revokeGoogleToken` calling `POST https://oauth2.googleapis.com/revoke`).
4. Implement `YouTubeService` (`getMyChannel`, `listAllSubscriptions`, `insertSubscription`, `deleteSubscription`) with strict error normalization (`DuplicateSubscriptionError`, `QuotaExceededError`, `AccountRateLimitError`, `AccountRevokedError`).
5. Implement `/api/auth/connect`, `/api/auth/callback` (including pre-flight channel initialization check & duplicate-account rejection), and `/api/auth/revoke`.

### Phase 3: Global Channel Cache, RSS Ingestion & 2-Pass AI Categorizer
1. Implement `RssService` with `p-limit(15)`, 5s timeout, `fast-xml-parser`, and 24-hour `ChannelCache` check/upsert.
2. Implement `CategorizerService`:
   - Pass 1: Batch 15 uncached channels per Gemini Structured Output call; write results into `ChannelCache`.
   - Pass 2: Normalize all unique `rawCategory` labels in the workspace into 6–15 clean folder names; write results into `WorkspaceSubscription`.
3. Implement `ingest.worker.ts` and `/api/workspace/ingest` + `/api/workspace/subscriptions`.

### Phase 4: Safe Transactional Migration Engine & 72h Sweeper
1. Implement `MigrationService` (diff validation, Redis daily quota ledger keyed by Pacific Time date, job creation, resume/cancel commands).
2. Implement `migration.worker.ts` following the strict Insert-Before-Delete state machine and 70/day per-account cap.
3. Implement `CleanupService` and `inactivity-sweeper.worker.ts` (BullMQ repeatable job every 15 minutes revoking tokens + hard-deleting expired workspaces).
4. Implement `/api/migrations`, `/api/migrations/[jobId]`, `/api/migrations/[jobId]/stream` (SSE), and `src/server/queue/worker-entrypoint.ts`.

### Phase 5: 3-Level Split Workbench UI
1. Build `workbenchStore.ts` (Zustand store keeping immutable server snapshot + reactive `stagedMoves` diff + per-channel `videoVisibleCount` defaulting to `3`).
2. Build `TrustHeader.tsx` (live 72h inactivity countdown + one-click **Revoke & Wipe Now** modal).
3. Build landing page (`src/app/page.tsx`) clearly explaining the 3-step flow and the 72-hour auto-revocation promise.
4. Build the Workbench (`src/app/workbench/page.tsx`) with:
   - Dual `AccountConnectCard` header when either account is disconnected (including clear warning if Account B has no initialized YouTube channel).
   - Two-column split layout (`AccountColumn` A & B).
   - 3-level interactive tree (`CategoryFolderNode` -> `ChannelRowNode` -> `VideoPreviewList` showing 3 videos + "Show more" up to 15).
   - Search filter, `Move` vs `Copy Only` toggle, `DiffReviewModal`, and live `SyncProgressBanner` with Resume support.

---

## 4. Verification Checklist (Definition of Done)
- [ ] Connecting Account A and Account B in the same browser window persists two distinct `AccountConnection` records under one `Workspace`.
- [ ] Connecting the same Google account to both slots is rejected cleanly.
- [ ] Account without an initialized YouTube channel triggers `CHANNEL_UNINITIALIZED` banner instead of crashing sync.
- [ ] Expanding a Category Folder reveals channels; expanding a channel shows exactly **3 videos** initially; clicking **Show more** expands up to **15** with zero network requests.
- [ ] Staging a folder move updates both columns immediately and produces an accurate diff summary; clicking **Reset** restores original state.
- [ ] Simulated failure during `subscriptions.insert` leaves source subscription untouched.
- [ ] Simulated 70-insert cap pauses the job cleanly as `PAUSED_RATE_LIMIT` and resumes from item 71 without duplicating completed items.
- [ ] Setting `lastActiveAt` to 73 hours ago and running `InactivitySweeperWorker` calls Google `/revoke` for both accounts and cascades deletion of all `Workspace`, `AccountConnection`, `WorkspaceSubscription`, `MigrationJob`, and `MigrationItem` rows while keeping anonymized `ChannelCache` intact.
- [ ] Clicking **Revoke & Wipe Now** clears the session cookie, revokes tokens, and deletes workspace rows immediately.
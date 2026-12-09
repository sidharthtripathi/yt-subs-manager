# SubSplit (`yt-subs-manager`) — Engineering Knowledge Transfer (KT)

> **Purpose:** This document gives an incoming engineer full context on SubSplit's architecture, local setup, key workflows, current verification status, and known blockers/risks.

---

## 1. Project Overview

**SubSplit** is a web workbench for organizing and transferring YouTube channel subscriptions between two Google/YouTube accounts (**Slot A** and **Slot B**).

Core capabilities:
- Connect two YouTube channels via Google OAuth 2.0 (PKCE, `youtube.force-ssl` scope).
- Import subscriptions from either account, enrich channels with recent uploads via public YouTube RSS feeds, and categorize them into folders using a pluggable AI provider.
- Stage channel transfers (`COPY_ONLY` to subscribe on target, `MOVE` to subscribe on target and unsubscribe from source) with a diff review modal and real-time SSE progress streaming.
- Automatically expire and clean up inactive workspaces (default 72 hours) with OAuth token revocation.

---

## 2. Tech Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js `16.5.1` (App Router), React `19.3.1`, TypeScript `6.0.3` |
| Styling & State | Tailwind CSS v4, Zustand `5.1.0`, Lucide Icons |
| Database & ORM | PostgreSQL 16 (`docker-compose.yml`), Prisma `6.19.3` |
| Queue & Pub/Sub | Redis 7 (`docker-compose.yml`), BullMQ `6.7.13`, `ioredis` `6.1.1` |
| AI Categorization | Pluggable: `gemini`, `gemini-decisions`, `openai` (or OpenAI-compatible `AI_BASE_URL`), `cloudflare` |
| Validation & Parsing | Zod `4.6.7`, `fast-xml-parser` `5.12.1`, `p-limit` `7.3.3` |
| Testing | Vitest `5.1.2` |

---

## 3. Architecture & Runtime Model

SubSplit runs as **two separate Node.js processes** backed by PostgreSQL and Redis:

1. **Web / API Server** (`npm run dev` / `npm run start`): Serves the Next.js UI (`/`, `/workbench`) and REST/SSE API routes (`/api/*`).
2. **Background Worker Process** (`npm run worker` -> `src/server/queue/worker-entrypoint.ts`): Runs three BullMQ workers:
   - `subsplit-ingest` (`src/server/workers/ingest.worker.ts`)
   - `subsplit-migration` (`src/server/workers/migration.worker.ts`)
   - `subsplit-sweeper` (`src/server/workers/inactivity-sweeper.worker.ts`)

### Key Flows

- **Workspace & Session Auth (`src/server/middleware/workspaceSession.ts`):**
  - No user accounts or passwords. A browser session receives an HTTP-only cookie (`subsplit_sid`) signed with HMAC-SHA256 (`SESSION_SIGNING_SECRET`).
  - The raw token is SHA-256 hashed (`sessionHash`) and mapped to a `Workspace` row in Postgres. `lastActiveAt` is updated on access.
- **OAuth & Token Storage (`src/app/api/auth/*`, `src/server/services/oauth.service.ts`, `src/server/services/crypto.service.ts`):**
  - Uses Google OAuth 2.0 with PKCE and `youtube.force-ssl` scope.
  - Access and refresh tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`) in the format `<iv_b64>:<authTag_b64>:<ciphertext_b64>` and stored in `AccountConnection` (one row per `(workspaceId, slot)` for slots `A` and `B`).
- **Ingest & Categorization (`subsplit-ingest`):**
  - Paginates `subscriptions.list` from YouTube Data API v3.
  - Fetches public YouTube RSS feeds (`rss.service.ts`) for unique channels and caches metadata + up to 15 recent videos for 24h in `ChannelCache` (shared, non-PII).
  - Runs 2-pass AI categorization (`categorizer.service.ts`) and writes `WorkspaceSubscription` rows.
  - Publishes progress events to Redis channel `sse:ingest:<jobId>`, consumed by `/api/workspace/ingest/[jobId]/stream`.
- **Migration (`subsplit-migration`):**
  - `MigrationJob` contains `MigrationItem` rows with action `MOVE` or `COPY_ONLY`.
  - Enforces a project-wide daily YouTube Data API quota ledger in Redis (`YOUTUBE_DAILY_PROJECT_QUOTA`, default `10000` units/day) and a per-connection 24h insert cap (`YOUTUBE_ACCOUNT_DAILY_INSERT_CAP`, default `70`, max `75`).
  - Publishes progress events to Redis channel `sse:migration:<jobId>`, consumed by `/api/migrations/[jobId]/stream`.
- **Inactivity Sweeper (`subsplit-sweeper`):**
  - Periodically scans `Workspace.lastActiveAt` against `INACTIVITY_REVOKE_HOURS` (default `72`), revokes Google OAuth tokens, and deletes expired workspaces (`cleanup.service.ts`).

---

## 4. Repository Map

```text
├── AUDIT.md                        # Detailed technical audit & cost breakdown (Dec 8, 2026)
├── docker-compose.yml              # Local Postgres 16 + Redis 7 services
├── prisma/schema.prisma            # Data model (Workspace, AccountConnection, ChannelCache, WorkspaceSubscription, MigrationJob, MigrationItem)
├── docs/                           # Design & spec docs (PRD, HLD, LLD, build guide)
├── tests/                          # Vitest unit tests (16 tests across 7 files)
└── src/
    ├── app/
    │   ├── page.tsx                # Landing page
    │   ├── workbench/page.tsx      # Main two-column workbench UI
    │   └── api/
    │       ├── health/route.ts     # GET health check
    │       ├── auth/               # GET connect, GET callback, POST revoke
    │       ├── workspace/          # GET workspace, GET subscriptions, POST ingest, GET ingest/[jobId], GET ingest/[jobId]/stream
    │       └── migrations/         # POST create, GET/POST(resume)/DELETE(cancel) [jobId], GET [jobId]/stream
    ├── components/
    │   ├── layout/                 # AccountConnectCard, TrustHeader
    │   └── workbench/              # WorkbenchShell, AccountColumn, CategoryFolderNode, ChannelRowNode, DiffReviewModal, SyncProgressBanner, VideoPreviewList
    ├── stores/workbenchStore.ts    # Zustand client state (staging, folder overrides)
    ├── lib/
    │   ├── env.ts                  # Zod-validated environment config & AI model defaults
    │   ├── errors.ts               # Typed app errors
    │   └── schemas.ts              # Shared Zod schemas
    └── server/
        ├── db/prisma.ts            # Prisma client singleton
        ├── middleware/             # workspaceSession.ts, apiError.ts
        ├── queue/                  # queues.ts, redis.ts, worker-entrypoint.ts
        ├── services/               # categorizer, cleanup, crypto, migration, oauth, rss, youtube
        └── workers/                # ingest.worker.ts, migration.worker.ts, inactivity-sweeper.worker.ts
```

---

## 5. Local Development Setup

### 1. Start Postgres & Redis
```bash
docker compose up -d
```

### 2. Configure Environment
Copy `.env.example` to `.env` and fill in:
- `SESSION_SIGNING_SECRET` and `TOKEN_ENCRYPTION_KEY`: 64-char hex strings (`openssl rand -hex 32`).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (YouTube Data API v3 enabled in Google Cloud Console).
- AI provider settings: `AI_PROVIDER` (`gemini` | `gemini-decisions` | `openai` | `cloudflare`), `AI_MODEL` (optional override), and the corresponding API key (`GEMINI_API_KEY`, `OPENAI_API_KEY`, or `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`).

### 3. Install & Push DB Schema
```bash
npm install
npm run db:generate
npm run db:push
```

### 4. Run the App (Two Terminals)
```bash
# Terminal 1: Next.js web server
npm run dev

# Terminal 2: BullMQ background workers
npm run worker
```

### 5. Verification Commands
| Command | Purpose | Current Status |
| --- | --- | --- |
| `npm test` | Run Vitest unit suite | **Passing** (16 tests across 7 files; mocks workers/AI/queue) |
| `./node_modules/.bin/tsc --noEmit --incremental false` | TypeScript check | **Passing** (per `AUDIT.md`) |
| `npm run build` | Production Next.js build | **Passing** (per `AUDIT.md`) |
| `npm run lint` | Linter | **Failing** (`package.json` calls `next lint`, which was removed in Next.js 16.5.1) |

---

## 6. Known Blockers & Risks (From `AUDIT.md`)

> **Important:** Do not run live `MOVE` migrations on real YouTube accounts until the **Blocker** and **High** items below are resolved.

| Severity | Issue | Summary |
| --- | --- | --- |
| **Blocker** | Migration enqueue/resume fails | `src/server/services/migration.service.ts` passes BullMQ custom job IDs containing `:` (`migration:<id>` and `migration:<id>:resume:<timestamp>`). BullMQ `6.7.13` rejects colons in custom IDs (`Custom Id cannot contain :`), leaving `QUEUED` jobs orphaned in Postgres. |
| **High** | `MOVE` trusts stale target state | `migration.worker.ts` treats a local `WorkspaceSubscription` row on the target slot as proof the user is still subscribed on YouTube, which can delete the only remaining subscription if unsubscribed externally. Reconnecting a slot in `callback/route.ts` can also swap the channel while keeping old subscription rows. |
| **High** | Interrupted jobs can skip items | `migration.worker.ts` only reloads `PENDING` and `TARGET_SUBSCRIBED` items on resume, stranding items interrupted in `SUBSCRIBING_TARGET` or `UNSUBSCRIBING_SOURCE`. Duplicate/interrupted target inserts can also produce synthetic `synced_...` IDs that mask failed deletes. |
| **High** | Quota, concurrency & cancel races | `migration.service.ts` allows resuming any job status and ignores `resumeAfter`. Worker concurrency is `5` with no per-workspace migration lock, and Redis/DB quota checks are check-then-increment (can overshoot under concurrency). Cancellation is only checked between items. |
| **Medium** | Ephemeral folder edits | Manual folder reassignments live only in Zustand (`workbenchStore.ts`) and are lost on refresh or re-import. |
| **Medium** | Silent RSS/AI fallbacks | RSS fetch errors cache empty video lists as fresh for 24h; AI failures silently fall back to `Uncategorized` or unmerged folders without surfacing provider errors to the UI. |
| **Medium** | Cleanup & `AUTH_MODE` gaps | `cleanup.service.ts` awaits Google token revocation before deleting data (transient errors stall deletion) and skips access-token revocation when an empty refresh token was encrypted. `AUTH_MODE=byok` in `env.ts` is currently a placeholder. |
| **Low** | Broken `lint` script | `npm run lint` invokes `next lint` which exits 1 in Next.js 16.5.1. |

---

## 7. Recommended First Steps for the Next Engineer

1. **Unblock migrations:** Replace `:` with `-` in BullMQ custom job IDs in `src/server/services/migration.service.ts`.
2. **Harden `MOVE` & recovery:** Fix state reload (`SUBSCRIBING_TARGET`, `UNSUBSCRIBING_SOURCE`), verify target subscription against YouTube before deleting source, and make quota/per-workspace locking atomic in `migration.worker.ts` and `migration.service.ts`.
3. **Fix lint script:** Update `package.json` `"lint"` script from `next lint` to `eslint .`.
4. **Read deeper context:** Review `AUDIT.md` for line-level evidence and `docs/` (`product_requirements_document_prd.md`, `high_level_system_design_hld.md`, `low_level_system_design_lld.md`, `one_shot_ai_agent_build_guide.md`) for original design specs.

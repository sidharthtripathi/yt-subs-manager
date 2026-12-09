# SubSplit v2 — System Architecture

## 1. Architectural Decisions Summary

- **Postgres-Only Stack:** Redis and BullMQ are removed. PostgreSQL 16 serves as the single source of truth for relational data, job queues (`pg-boss`), atomic quota ledgers, per-workspace locks, and real-time SSE pub/sub (`LISTEN/NOTIFY`).
- **Two-Process Runtime:** Next.js web/API server + dedicated Node.js `pg-boss` background worker, deployed alongside PostgreSQL 16 and Caddy 2 on a single Hetzner CX23 VPS (€5.49/mo).
- **AI Provider Cleanup:** Standardized on `gemini` (`gemini-2.5-flash-lite`), `gemini-decisions` (`gemini-decision-1`), and `openai-compatible` (default `gpt-5.4-nano`). Deprecated `gpt-5-nano` and unverified Cloudflare Workers AI slugs are removed.

---

## 2. Runtime Topology

| Component | Process / Service | Responsibilities |
| --- | --- | --- |
| **Web & API Server** | Next.js `16.5.1` (App Router, React 19, TypeScript) | Renders UI, handles Google OAuth PKCE callbacks, serves REST APIs, streams SSE via Postgres `LISTEN/NOTIFY`, enqueues `pg-boss` jobs, handles payment webhooks. |
| **Background Worker** | Node.js entrypoint (`src/server/queue/worker-entrypoint.ts`) | Runs `pg-boss` consumers for `ingest`, `ai-categorize`, `migration`, `notify`, and scheduled `sweeper` cron jobs. |
| **Data, Queue & Pub/Sub** | PostgreSQL 16 (Prisma ORM + `pg` pool for `pg-boss` and `LISTEN/NOTIFY`) | Stores workspaces, encrypted tokens, subscriptions, job state, atomic quota ledgers, `pg-boss` queues, and real-time event notifications. |
| **Reverse Proxy** | Caddy 2 (production VPS) | Automatic TLS certificates, HTTP/2, SSE flush support (`flush_interval -1`). |

---

## 3. Data Model (PostgreSQL + Prisma)

Builds on existing core entities (`Workspace`, `AccountConnection`, `ChannelCache`, `WorkspaceSubscription`, `MigrationJob`, `MigrationItem`) with the following v2 schema upgrades:

### Table Additions & Modifications
- **`Workspace`**
  - `magicTokenHash` (`String @unique`): SHA-256 of 32-byte random URL token for `/r/<token>`.
  - `plan` (`FREE` | `PASS` | `BYOK`), `passExpiresAt` (`DateTime?`), `freeChannelsUsed` (`Int @default(0)`).
  - `notificationEmailEncrypted` (`String?`, AES-256-GCM, wiped with workspace).
  - `hardExpiresAt` (`DateTime`, default `createdAt + 30 days`).
- **`AccountConnection`**
  - `refreshTokenEncrypted` is **nullable (`String?`)**—never encrypt `""`.
  - `tokenStatus` (`VALID` | `REVOKED` | `MISSING_REFRESH`).
  - Unique on `(workspaceId, slot)`; stores immutable `youtubeChannelId`.
- **`WorkspaceSubscription`**
  - Separates `aiCategory` (`String?`) from `manualCategory` (`String?`). UI resolves `manualCategory ?? aiCategory ?? "Uncategorized"`.
  - Unique on `(accountConnectionId, channelId)` so slot reconnections with a different channel cascade-delete old rows cleanly.
- **`ChannelCache`** (shared, non-PII)
  - Adds `rssStatus` (`OK` | `EMPTY` | `FAILED`) and `rssNextRetryAt` (`DateTime`).
- **`MigrationJob`**
  - Immutable channel snapshots at creation time: `sourceConnectionId`, `targetConnectionId` (nullable for `UNSUBSCRIBE_ONLY`), `sourceYoutubeChannelId`, `targetYoutubeChannelId`.
  - Status enum: `QUEUED` | `RUNNING` | `PAUSED_QUOTA` | `PAUSED_AUTH` | `COMPLETED` | `CANCELLED` | `FAILED`.
  - Adds `resumeAfter` (`DateTime?`), `pauseReason` (`PROJECT_QUOTA` | `ACCOUNT_CAP` | `AUTH_EXPIRED` | `null`), `totalItems`, `completedItems`, `failedItems`.
  - **Partial Unique Index (raw SQL migration):**
    ```sql
    CREATE UNIQUE INDEX ux_migration_one_active_per_workspace
    ON "MigrationJob" ("workspaceId")
    WHERE status IN ('QUEUED', 'RUNNING', 'PAUSED_QUOTA', 'PAUSED_AUTH');
    ```
- **`MigrationItem`**
  - Action enum: `MOVE` | `COPY_ONLY` | `UNSUBSCRIBE_ONLY`.
  - Status enum: `PENDING` | `SUBSCRIBING_TARGET` | `TARGET_SUBSCRIBED` | `UNSUBSCRIBING_SOURCE` | `COMPLETED` | `SKIPPED_DUPLICATE` | `FAILED`.
  - Stores `sourceSubscriptionId` (`String?`), `targetSubscriptionId` (`String?`), `lastError` (`String?`), `attempts` (`Int @default(0)`).
- **`QuotaLedger`** (replaces Redis quota keys)
  - Primary key: `(quotaScope, pacificDate)` where `quotaScope` is `'GLOBAL'` (hosted) or `byokClientIdHash` (BYOK), and `pacificDate` is `YYYY-MM-DD` in `America/Los_Angeles`.
  - Columns: `usedUnits` (`Int`), `dailyLimit` (`Int`, default `10000`), `exhaustedAt` (`DateTime?`).
- **`AccountInsertEvent`** (replaces Redis per-connection cap)
  - Columns: `id`, `youtubeChannelId`, `insertedAt` (`DateTime`), indexed on `(youtubeChannelId, insertedAt DESC)`.
  - Tracks inserts by **YouTube channel ID** (not `AccountConnection.id`) so reconnecting the same channel cannot bypass YouTube's 24-hour 70-insert safety limit.
- **`IngestJob`**
  - Tracks `phase` (`SUBSCRIPTIONS` | `RSS` | `AI` | `DONE`), `degradedReasons` (`Json`), `status`.

---

## 4. Atomic Concurrency, Locking & Quota Engine

1. **Workspace Migration Exclusivity:** Enforced simultaneously by the Postgres partial unique index `ux_migration_one_active_per_workspace` and `pg-boss` `singletonKey: "migration-${workspaceId}"`. Duplicate submissions return `409 Conflict`.
2. **Atomic Quota Reservation:** Before every YouTube API write (`insert` = 50 units, `delete` = 50 units, verification `list` = 1 unit), the worker executes one SQL statement:
   ```sql
   UPDATE "QuotaLedger"
   SET "usedUnits" = "usedUnits" + $1
   WHERE "quotaScope" = $2
     AND "pacificDate" = $3
     AND "exhaustedAt" IS NULL
     AND "usedUnits" + $1 <= "dailyLimit"
   RETURNING "usedUnits";
   ```
   Zero rows returned = budget exhausted → pause job (`PAUSED_QUOTA`), compute `resumeAfter = next 00:05 America/Los_Angeles`, and enqueue delayed `pg-boss` job with `startAfter: resumeAfter`.
3. **Atomic Per-Account 24h Insert Cap:** Inside a transaction acquiring `pg_advisory_xact_lock(hashtext(targetYoutubeChannelId))`, count rows in `AccountInsertEvent` where `insertedAt > NOW() - INTERVAL '24 hours'`. If count < 70 (configurable via `YOUTUBE_ACCOUNT_DAILY_INSERT_CAP`), insert a timestamp row and proceed; otherwise pause job (`PAUSED_QUOTA`, `pauseReason = 'ACCOUNT_CAP'`) with `resumeAfter = oldest_event_in_window + 24h + 2m`.
4. **Google 403 `quotaExceeded` Handling:** Immediately set `QuotaLedger.exhaustedAt = NOW()` so all workers stop hitting Google for the remainder of the Pacific day, then schedule `startAfter` for midnight Pacific + 5m.

---

## 5. Migration State Machine & Crash-Safe `MOVE`

Workers process **1 active job per workspace** sequentially per item (global worker concurrency = `5` across *different* workspaces, `1` per workspace).

### Crash-Safe Item Recovery
On job start or resume, the worker queries ALL non-terminal items:
`status IN ('PENDING', 'SUBSCRIBING_TARGET', 'TARGET_SUBSCRIBED', 'UNSUBSCRIBING_SOURCE')`.

| Current Item State | Action Taken by Worker | Next State |
| --- | --- | --- |
| `PENDING` (`COPY_ONLY` / `MOVE`) | Check job cancellation. Reserve quota + account insert cap. Transition row to `SUBSCRIBING_TARGET` *before* calling YouTube. Call `subscriptions.insert` on `targetYoutubeChannelId`. | Save real `targetSubscriptionId` → `TARGET_SUBSCRIBED` (for `MOVE`) or `COMPLETED` (for `COPY_ONLY`). If YouTube returns `subscriptionDuplicate`, verify via 1-unit `subscriptions.list(forChannelId)` on target; if confirmed, store real `targetSubscriptionId` and advance (`TARGET_SUBSCRIBED` for `MOVE`, `SKIPPED_DUPLICATE` for `COPY_ONLY`). |
| `SUBSCRIBING_TARGET` (crash recovery) | Call 1-unit `subscriptions.list(forChannelId)` on target. If already subscribed, save real `targetSubscriptionId` and advance. If not subscribed, re-run `subscriptions.insert`. | `TARGET_SUBSCRIBED` (or `COMPLETED` for `COPY_ONLY`). |
| `TARGET_SUBSCRIBED` (`MOVE`) | Check job cancellation. If `targetSubscriptionId` is missing or unverified, run 1-unit `subscriptions.list(forChannelId)` on target—abort delete if target is NOT subscribed. Reserve 50 units, transition to `UNSUBSCRIBING_SOURCE`, call `subscriptions.delete(sourceSubscriptionId)` on `sourceYoutubeChannelId`. | `COMPLETED`. |
| `UNSUBSCRIBING_SOURCE` (crash recovery) | Call `subscriptions.delete(sourceSubscriptionId)`. If YouTube returns `404`, run 1-unit `subscriptions.list(forChannelId)` on source: mark `COMPLETED` **only** if absent; if still present, refresh the real `sourceSubscriptionId` and delete it. | `COMPLETED` or `FAILED`. |
| `PENDING` (`UNSUBSCRIBE_ONLY`) | Check job cancellation. Reserve 50 units, transition to `UNSUBSCRIBING_SOURCE`, delete on Slot A with the same 404-verification guard. | `COMPLETED`. |

### Atomic Finalization & Cancellation Guard
- Cancellation (`DELETE /api/migrations/[jobId]`) sets `status = 'CANCELLED'` and cancels any pending delayed `pg-boss` job.
- Workers re-check `MigrationJob.status === 'RUNNING'` before every external YouTube write.
- Finalization runs conditionally:
  ```sql
  UPDATE "MigrationJob"
  SET status = 'COMPLETED'
  WHERE id = $1
    AND status = 'RUNNING'
    AND NOT EXISTS (
      SELECT 1 FROM "MigrationItem"
      WHERE "jobId" = $1
        AND status IN ('PENDING', 'SUBSCRIBING_TARGET', 'TARGET_SUBSCRIBED', 'UNSUBSCRIBING_SOURCE')
    );
  ```

---

## 6. Real-Time Progress (SSE without Redis)

- Worker publishes lightweight JSON progress payloads via `SELECT pg_notify('job_events', payload)` after each item state transition.
- The Next.js server maintains a single shared `pg.Client` listening on `job_events`, fanning out events in-memory to connected SSE routes (`/api/workspace/ingest/[jobId]/stream` and `/api/migrations/[jobId]/stream`).
- On SSE connect, the route immediately sends the current Postgres snapshot (so reconnecting clients never miss state) and emits a 15-second keep-alive comment.

---

## 7. OAuth, Security & Cleanup Hardening

- **Slot Reconnection Safety (`GET /api/auth/callback`):** Compare incoming `youtubeChannelId` against the existing `AccountConnection` in that slot. If the user connects a *different* YouTube channel while an active migration references that slot, return an error asking them to cancel the active job or reconnect the original channel. If no active migration exists, delete all old `WorkspaceSubscription` rows for that slot inside a transaction before upserting the new connection.
- **Non-Blocking Cleanup (`cleanup.service.ts`):**
  1. Cancel any active `pg-boss` jobs for the workspace.
  2. Read encrypted `refreshToken` and `accessToken` into memory.
  3. Delete `Workspace` (cascading all connections, subscriptions, jobs, and encrypted email) in Postgres immediately so user data is guaranteed gone even if Google's revocation endpoint is unreachable.
  4. Best-effort revoke `refresh_token` (if non-null) and `access_token` against `https://oauth2.googleapis.com/revoke` (enqueueing a 3-attempt token-only revocation retry on transient 5xx, never retaining workspace PII).
- **Sweeper Schedule:** `pg-boss` cron runs hourly and cleans workspaces matching:
  `(no active migration AND lastActiveAt < NOW() - 72h) OR hardExpiresAt < NOW()`.
- **BYOK Mode (`AUTH_MODE=byok`):** `oauth.service.ts` resolves `clientId`/`clientSecret` from encrypted per-workspace BYOK credentials (or operator env in self-hosted mode) and scopes `QuotaLedger` to `sha256(clientId)`.

---

## 8. AI & RSS Enrichment Pipeline

- **Decoupled from Raw Ingest:**
  - `ingest` job runs `subscriptions.list` only (~2–5s) and marks the raw list ready immediately.
  - `ai-categorize` job (triggered on demand) fetches RSS feeds via `p-limit(10)`. Only `200 OK` responses write `rssStatus=OK` (24h TTL); failed/timed-out feeds write `rssStatus=FAILED` (`rssNextRetryAt = NOW() + 15m`) and append `RSS_PARTIAL_FAILURE` to `degradedReasons`.
- **Supported AI Providers (`src/lib/env.ts`):**
  - `gemini` → default `gemini-2.5-flash-lite` (2-pass open taxonomy + consolidation).
  - `gemini-decisions` → `gemini-decision-1` (single-pass closed taxonomy, zero output tokens).
  - `openai-compatible` → configurable `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (default `gpt-5.4-nano`).

---

## 9. `AUDIT.md` Remediation Matrix

| Audit Finding | Severity | v2 Architectural Fix |
| --- | --- | --- |
| BullMQ `:` custom ID rejection | Blocker | Replaced BullMQ + Redis with `pg-boss` (UUID job IDs + safe `singletonKey`). |
| `MOVE` trusts stale target state & slot swap redirect | High | Immutable channel snapshots on `MigrationJob`, live 1-unit target verification before source delete, transactional wipe on channel swap. |
| Interrupted jobs silently skip items & `synced_...` synthetic IDs | High | Reload all 4 non-terminal item states on recovery; remove synthetic IDs; verify target/source via 1-unit `subscriptions.list(forChannelId)` on 404/duplicate. |
| Job, quota & cancel race conditions | High | Partial unique index per workspace, atomic SQL quota `UPDATE ... WHERE`, advisory-locked 24h `AccountInsertEvent` check, conditional finalization `WHERE status = 'RUNNING'`, enforced `resumeAfter`. |
| Temporary Zustand folder edits | Medium | Persisted `WorkspaceSubscription.manualCategory` in Postgres; preserved across refreshes and re-imports. |
| Silent RSS/AI fallbacks | Medium | `ChannelCache.rssStatus` with 15m failure backoff; `IngestJob.degradedReasons` surfaced via UI banner. |
| Stalling cleanup & empty encrypted refresh token | Medium | Nullable `refreshTokenEncrypted`; delete DB rows before best-effort Google revocation of both refresh and access tokens. |
| `AUTH_MODE=byok` placeholder | Medium | Implemented `AUTH_MODE=hosted|byok` in `oauth.service.ts` with per-client `QuotaLedger` scoping. |
| Broken `npm run lint` (`next lint`) | Low | Updated `package.json` `"lint"` to `eslint .`. |

---

## 10. Deployment Blueprint (Hetzner CX23)

- **Host:** Hetzner CX23 (2 vCPU, 4 GB RAM, 40 GB NVMe, Ubuntu 24.04 LTS, ~€5.49/mo).
- **Containers (`docker-compose.prod.yml`):**
  1. `caddy` (ports 80/443, automatic TLS, proxies to `web:3000`)
  2. `web` (Next.js standalone production build, `NODE_ENV=production`)
  3. `worker` (same Docker image, entrypoint `node dist/worker-entrypoint.js`)
  4. `postgres` (PostgreSQL 16 with local volume + daily encrypted `pg_dump` to off-box storage)
- **Google Launch Checklist:**
  1. Publish Privacy Policy, Terms, and YouTube API disclosure page at the root domain.
  2. Submit Google OAuth Brand Verification for `youtube.force-ssl` (sensitive scope—no paid CASA audit required) with a short unlisted YouTube demo video showing consent, staging, and migration.
  3. Submit the YouTube API Compliance Audit form once live to request a quota bump from 10,000 → 100,000+ units/day.
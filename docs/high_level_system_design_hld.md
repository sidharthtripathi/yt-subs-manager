# High-Level System Design (HLD) — SubSplit

## 1. Architecture Overview
SubSplit is designed as a **stateless web tier paired with a durable job queue and a shared channel intelligence cache**, engineered to scale smoothly up to **100,000 users** while keeping operational costs low and strictly enforcing ephemeral user privacy.

### Core Architectural Insights for 100k Scale
1. **Zero-Quota Video Discovery:** Pulling recent uploads via YouTube's public Atom RSS feeds (`youtube.com/feeds/videos.xml?channel_id=...`) consumes **0 YouTube Data API quota units** and requires no OAuth token.
2. **Global Channel Metadata & Categorization Cache (80–95% Cost Reduction):** Across 100,000 users, channel subscriptions follow a steep power-law distribution (thousands of users subscribe to the same popular creators). Caching each channel's latest 15 RSS videos and baseline Pass-1 AI summary globally by `channel_id` (TTL: **24 hours**) avoids redundant RSS fetches and slashes LLM token usage by an order of magnitude—without ever storing or leaking any user-identifiable data in the shared cache.
3. **Dual Operating Modes for YouTube API Quota:**
   - **Hosted Mode (`AUTH_MODE=hosted`):** Uses the platform's verified & audited GCP OAuth Client with extended YouTube API quota, governed by a distributed Redis quota ledger.
   - **BYOK / Self-Host Mode (`AUTH_MODE=byok`):** Allows personal deployments or power users to supply their own GCP OAuth Client ID & Secret, eliminating shared quota contention before/during Google's Compliance Audit.

---

## 2. System Context Diagram

```mermaid
flowchart TB
    User["User Browser\n(3-Level Split Workbench UI)"]

    subgraph AppTier["Stateless Application Tier (Next.js App Router)"]
        API["REST & SSE API Routes"]
        OAuth["Dual-Slot OAuth Handler\n(PKCE + State Validation)"]
        TouchMW["Activity Touch Middleware\n(Updates last_active_at)"]
    end

    subgraph DataTier["Storage & Coordination Tier"]
        PG[("PostgreSQL\n(Workspaces, Encrypted Tokens,\nMigration Jobs, Global Channel Cache)")]
        Redis[("Redis\n(BullMQ Queues, OAuth State,\nGlobal Quota Bucket, Hot Cache)")]
    end

    subgraph WorkerTier["Async Worker Pool (Node.js / BullMQ)"]
        IngestWorker["Ingest & AI Categorizer Worker"]
        SyncWorker["Transactional Migration Worker\n(70/day cap + Insert-Before-Delete)"]
        Sweeper["72h Inactivity Sweeper\n(Cron every 15m)"]
    end

    subgraph External["External Services"]
        GoogleOAuth["Google OAuth 2.0\n(Token + Revoke Endpoints)"]
        YTAPI["YouTube Data API v3\n(subscriptions.*, channels.list)"]
        YTRSS["YouTube Public RSS Feeds\n(0 API Quota)"]
        LLM["Gemini API\n(Structured JSON Outputs)"]
    end

    User <-->|"HTTPS + HTTP-only Cookie"| AppTier
    TouchMW --> PG
    API <--> PG
    API <--> Redis
    OAuth <-->|"Auth / Refresh / Revoke"| GoogleOAuth

    Redis --> IngestWorker
    Redis --> SyncWorker
    Sweeper --> PG

    IngestWorker -->|"subscriptions.list"| YTAPI
    IngestWorker -->|"Parallel XML Fetch"| YTRSS
    IngestWorker -->|"Pass 1 + Pass 2 JSON"| LLM
    IngestWorker --> PG

    SyncWorker -->|"insert -> delete"| YTAPI
    SyncWorker --> PG

    Sweeper -->|"POST /revoke"| GoogleOAuth
    Sweeper -->|"Hard DELETE Cascade"| PG
```

---

## 3. Technology Stack

| Layer | Choice | Justification |
| :--- | :--- | :--- |
| **Frontend & API** | **Next.js (App Router) + TypeScript** | Single cohesive TypeScript codebase; built-in route handlers, SSE streaming, and clean separation between Server and Client Components. |
| **Styling & UI** | **Tailwind CSS + Radix UI / shadcn/ui** | Accessible accordion/tree primitives, crisp diff indicators, zero runtime bloat. |
| **Client State** | **Zustand** | High-performance local staging state for moving folders/channels instantaneously without re-rendering unrelated subtrees. |
| **Primary Database** | **PostgreSQL + Prisma ORM** | ACID transactions for migration state transitions, `ON DELETE CASCADE` for guaranteed complete workspace wipes, clean schema migrations. |
| **Queue & Rate Limiter** | **Redis + BullMQ** | Reliable delayed/resumable background jobs, concurrency control, distributed token-bucket rate limiting for YouTube quota, and ephemeral OAuth CSRF state. |
| **AI Categorization** | **Pluggable Provider (`gemini-2.5-flash-lite` default, `gemini-decision-1`, `gpt-5-nano`, or Cloudflare Workers AI `@cf/meta/llama-3.1-8b-instruct-fp8-fast`)** | Text-only JSON classification does not require expensive multimodal reasoning; configurable via `AI_PROVIDER` and `AI_MODEL`. |
| **RSS Parsing** | **`fast-xml-parser` + `p-limit`** | Lightweight, memory-safe XML parsing with strict concurrency capping. |
| **Token Encryption** | **Node `crypto` (AES-256-GCM)** | Authenticated encryption with per-record random IVs and auth tags; zero third-party crypto dependencies. |

---

## 4. Key End-to-End Flows

### 4.1 Dual-Account OAuth Connection Flow
One browser window holds a single signed HTTP-only `subsplit_sid` cookie. Each workspace has two independent `AccountConnection` slots (`SLOT_A` and `SLOT_B`).

```mermaid
sequenceDiagram
    participant U as User Browser
    participant S as SubSplit Server
    participant R as Redis
    participant G as Google OAuth 2.0
    participant YT as YouTube Data API
    participant DB as PostgreSQL

    U->>S: GET /api/auth/connect?slot=A
    S->>S: Generate PKCE verifier + random CSRF state
    S->>R: SET oauth_state:{state} = {workspaceId, slot, verifier} (TTL 10m)
    S-->>U: 302 Redirect to Google OAuth (scope=youtube.force-ssl, prompt=select_account consent)
    U->>G: Selects Account A & Approves
    G-->>U: 302 Redirect /api/auth/callback?code=...&state=...
    U->>S: GET /api/auth/callback
    S->>R: GET & DEL oauth_state:{state}
    S->>G: POST /token (exchange code + verifier)
    G-->>S: {access_token, refresh_token, expires_in}
    S->>YT: GET channels.list(part=snippet, mine=true)
    YT-->>S: Channel Title, @handle, Avatar, Channel ID
    S->>S: Encrypt tokens with AES-256-GCM
    S->>DB: UPSERT AccountConnection (slot=A) + update workspace.last_active_at
    S-->>U: 302 Redirect /workbench (Account A card populated)
```

### 4.2 Zero-Quota Ingestion & Two-Pass AI Categorization

```mermaid
sequenceDiagram
    participant U as Workbench UI
    participant API as API Server
    participant W as Ingest Worker
    participant YT as YouTube API / RSS
    participant DB as Global Channel Cache
    participant AI as Gemini Flash

    U->>API: POST /api/workspace/ingest
    API->>W: Enqueue ingest job (returns jobId)
    U->>API: GET /api/workspace/ingest/{jobId}/stream (SSE)
    W->>YT: subscriptions.list(mine=true) for Slot A & Slot B
    W->>DB: Lookup channel_ids in ChannelCache (fresh within 24h)
    Note over W,YT: Cache misses only -> fetch RSS XML concurrently (max 15 parallel)
    W->>YT: GET feeds/videos.xml?channel_id=... (0 quota)
    W->>AI: Pass 1 (Cache misses only): Batch 15 channels/request -> {raw_category, sub_tags, rationale}
    W->>DB: Upsert fresh ChannelCache rows (videos JSON + Pass 1 output)
    W->>AI: Pass 2 (Workspace-wide): Normalize all unique raw_category strings into 6-15 clean folders
    W->>DB: Save normalized folder mapping into WorkspaceSubscription rows
    W-->>API: Emit SSE event: COMPLETE
    API-->>U: Render 3-level split tree
```

### 4.3 Transactional Migration Worker (Insert-Before-Delete)
Every channel move from `Source` to `Target` executes strictly as a two-phase state machine so an interruption never loses a subscription:

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> SUBSCRIBING_TARGET: Acquire daily slot (< 70/24h) & project quota
    SUBSCRIBING_TARGET --> TARGET_SUBSCRIBED: 200 OK or 403 subscriptionDuplicate
    SUBSCRIBING_TARGET --> PAUSED_RATE_LIMIT: 403 quotaExceeded / 429 / 70-day cap hit
    SUBSCRIBING_TARGET --> FAILED: Unrecoverable 404/400 (channel terminated)

    TARGET_SUBSCRIBED --> COMPLETED: Action == COPY_ONLY
    TARGET_SUBSCRIBED --> UNSUBSCRIBING_SOURCE: Action == MOVE
    UNSUBSCRIBING_SOURCE --> COMPLETED: 204 No Content or 404 already removed
    UNSUBSCRIBING_SOURCE --> PAUSED_RATE_LIMIT: Quota hit (Source still safe, retryable)

    PAUSED_RATE_LIMIT --> PENDING: User clicks Resume after reset
    COMPLETED --> [*]
```

### 4.4 72-Hour Inactivity Revocation & Hard Wipe Lifecycle
1. **Activity Heartbeat:** Any authenticated workspace API call (`GET/POST/DELETE` on `/api/workspace/*` or `/api/migrations/*`) updates `workspaces.last_active_at = NOW()`. Background worker batch completion also updates `last_active_at` only if the user explicitly initiated a run.
2. **Sweeper Schedule:** Every **15 minutes**, the `InactivitySweeperWorker` queries PostgreSQL:
   `SELECT id FROM workspaces WHERE last_active_at < NOW() - INTERVAL '72 hours' LIMIT 500`.
3. **Revocation Sequence (Per Expired Workspace):**
   - Decrypt `refresh_token` (or fallback `access_token`) for Slot A and Slot B.
   - Send `POST https://oauth2.googleapis.com/revoke` (`Content-Type: application/x-www-form-urlencoded`, body `token=...`) with retry/backoff for transient 5xx errors. Treat `200 OK` and `400 invalid_token` (already revoked by user) as success.
   - Cancel any pending BullMQ jobs referencing `workspaceId`.
   - Execute `DELETE FROM workspaces WHERE id = $1` — cascading instantaneously to `AccountConnection`, `WorkspaceSubscription`, `MigrationJob`, and `MigrationItem`.
   - **Zero User Residual Data:** Only the anonymized `ChannelCache` (public YouTube channel RSS data) remains.

---

## 5. Scaling to 100,000 Users — Bottleneck & Capacity Analysis

| Dimension | Projected Load (100k Total Users, ~3k DAU, ~200 channels/user) | Mitigation Strategy |
| :--- | :--- | :--- |
| **Database Storage** | Ephemeral by design! Only active workspaces within the last 72h exist (~6k–9k active workspaces at any instant ≈ 1.8M subscription rows ≈ **less than 500 MB**). | Indexed `last_active_at` sweeper keeps table sizes tiny and query plans fast indefinitely. |
| **Outbound RSS Fetches** | Cold: 600k RSS fetches/day. With 24h global `ChannelCache`: ~85% hit rate → **~90k RSS fetches/day** (~1 req/sec average). | Global PostgreSQL/Redis `ChannelCache` + `p-limit` per worker + HTTP `ETag`/`If-Modified-Since` conditional requests. |
| **LLM Inference Cost** | Pass 1 cached per channel globally (24h TTL). Pass 2 is 1 tiny call (~300 tokens) per workspace (or $0 with `gemini-decision-1`). At 3k DAU (~90k uncached channels/day) using `gemini-2.5-flash-lite`, `gpt-5-nano`, Cloudflare Workers AI, or `gemini-decision-1`, total daily AI cost stays **~$3–$4.8/day** (vs ~$19.6/day on `gemini-2.5-flash`). | Batch 15 channels per Pass-1 request; trim video descriptions to 250 chars; cache Pass-1 outputs globally; swap models via `AI_PROVIDER` / `AI_MODEL`. |
| **YouTube Data API Quota (Primary Bottleneck)** | 1 channel move = 100 units (50 insert + 50 delete). Default GCP quota = 10,000 units/day (~98 moves/day **project-wide**). At 3k DAU moving 50 channels each = **15M units/day**. | 1. **Production Hosted Launch:** Apply for Google's **YouTube API Compliance Audit & Quota Extension** (free, gated on privacy policy, OAuth verification, and Limited Use compliance).<br>2. **Redis Quota Ledger:** Track exact project quota consumption per Pacific Time day; pause gracefully before hitting 100% rather than failing requests blindly.<br>3. **BYOK / Self-Host Fallback:** Built-in config switch allowing individuals or teams to plug in their own GCP Client ID/Secret with zero architectural changes. |
| **YouTube 75 Subs/Day Account Cap** | Platform-enforced per Google Account, independent of API quota. | Enforced per `AccountConnection` in `MigrationWorker` (`daily_inserts_count` rolling 24h counter capped at `70`), automatically pausing remaining items for next-day resume. |

---

## 6. Security & Compliance Checklist
- **Encryption:** Master key (`TOKEN_ENCRYPTION_KEY`, 32-byte hex) injected via secret manager/env var; supports key rotation via `key_version` column.
- **Session Hygiene:** `subsplit_sid` signed via HMAC-SHA256 (or opaque 256-bit random session token hashed in DB) with `HttpOnly; Secure; SameSite=Lax`.
- **OAuth CSRF & Replay Prevention:** Single-use `state` stored in Redis with 10-minute TTL + PKCE `S256` code challenge.
- **Zero Token Leakage:** Redact `access_token`, `refresh_token`, and `Authorization` headers in all structured logger middleware; never serialize tokens into RSC props, API JSON responses, or BullMQ job payloads (workers always fetch & decrypt tokens directly from PostgreSQL by `connectionId`).
- **Google API Limited Use Policy:** User subscription data is used exclusively to render the user's own migration workbench and execute user-initiated API calls; never sold, never used to train models, never retained past 72 hours of inactivity.
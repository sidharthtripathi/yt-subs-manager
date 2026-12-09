# SubSplit v2 — Product & Functional Specification

## 1. Product Goal & Principles

**SubSplit** is a zero-signup, OAuth-only web utility for transferring YouTube channel subscriptions between two Google accounts (**Slot A** and **Slot B**) or bulk-cleaning a single account. Users connect their accounts, select channels to transfer or remove, watch today's allowed batch execute live, and close the tab while the backend automatically drips remaining channels across subsequent days until complete—then revokes tokens and wipes workspace data.

### Core Principles
- **Zero signup, zero passwords:** Workspaces are created on first visit via signed HTTP-only cookies and are recoverable via a bookmarkable magic link.
- **No silent data loss:** A `MOVE` never unsubscribes from the source channel until the target subscription is verified live on YouTube.
- **Instant utility:** Raw channel lists are actionable immediately after OAuth; RSS enrichment and AI folder categorization are non-blocking enhancements.
- **Bounded retention:** OAuth tokens are revoked and workspace data is purged automatically after completion or hard expiration.

---

## 2. Scope

### In Scope (v2)
- Dual-account `COPY_ONLY` (subscribe on target) and `MOVE` (subscribe on target, verify, unsubscribe from source).
- Single-account `UNSUBSCRIBE_ONLY` (bulk cleanup on Slot A without connecting Slot B).
- **Fast Raw Mode:** Immediate search, sort, multi-select, and staging right after `subscriptions.list` completes.
- **Optional AI Folders:** On-demand two-pass AI categorization using public YouTube RSS feeds (`ChannelCache`, 24h TTL) with persistent manual folder overrides.
- **Unattended Multi-Day Auto-Drip:** Automatic pausing and scheduled resumption when jobs hit the per-account 24h insert cap (70) or project daily quota (10,000 units default).
- **No-Login Recovery:** Bookmarkable encrypted Magic Resume Link (`/r/<token>`) plus optional one-time email notification (for completion, auth expiry, or payment receipt; wiped with workspace).
- **Pre-Wipe Migration Receipt:** Downloadable `.json` and `.csv` snapshots of account subscriptions and item-level migration outcomes.
- **Functional `AUTH_MODE`:** First-class support for both `AUTH_MODE=hosted` and `AUTH_MODE=byok`.

### Explicit Non-Goals (v2)
- Permanent user accounts, login dashboards, or ongoing subscription syncing.
- Playlists, Liked Videos, Watch Later, watch history, or Google Takeout CSV imports.
- Multi-user or team workspaces.

---

## 3. User Flows

### 3.1 Connect & Fast Raw Mode
1. User opens `/workbench` and receives an HMAC-SHA256 signed `subsplit_sid` workspace cookie plus a copyable **Magic Resume Link** (`/r/<token>`).
2. User connects **Slot A** (and optionally **Slot B**) via Google OAuth 2.0 with PKCE (`youtube.force-ssl`, `access_type=offline`, `prompt=consent`).
3. SubSplit immediately paginates `subscriptions.list` (1 quota unit per 50 channels) and renders both columns in **Raw Mode** with instant text search and checkbox selection.
4. User can stage channels immediately—or click **Auto-Organize with AI** to trigger background RSS fetching and AI folder grouping.

### 3.2 Folder Management & Staging
- Manual folder moves, renames, and overrides persist in PostgreSQL (`WorkspaceSubscription.manualCategory`) and survive page refreshes and re-imports.
- Clicking **Review Migration** opens a diff summary showing:
  - Exact counts by action (`MOVE`, `COPY_ONLY`, `UNSUBSCRIBE_ONLY`).
  - Estimated YouTube Data API quota units.
  - Estimated calendar days required based on the 70/day per-account insert cap.
  - Entitlement status (fits inside the Free Tier or requires a Migration Pass).

### 3.3 Live Execution & Unattended Multi-Day Auto-Drip
1. Submitting a migration starts immediate execution and streams real-time per-channel progress via SSE.
2. When the job hits either limit:
   - **Per-account cap:** 70 successful `subscriptions.insert` calls in the trailing 24 hours on the target YouTube channel, OR
   - **Project daily quota:** Remaining daily YouTube Data API budget drops below the cost of the next operation (50 or 100 units),
   the worker cleanly transitions the job to `PAUSED_QUOTA`, computes the exact `resumeAfter` timestamp (earliest of 24h rolling slot opening or next `00:05 America/Los_Angeles`), and schedules an automatic delayed wake-up job.
3. The UI displays a clear banner: *"Moved 70 of 312 channels today. Next batch runs automatically at [local time]. Bookmark your resume link or drop an email to be notified when done—you can close this tab."*
4. If Google revokes or invalidates a refresh token mid-drip, the job transitions to `PAUSED_AUTH`, notifies the user (if an email was provided), and resumes cleanly once the matching channel reconnects.

### 3.4 Receipt Export & Automatic Wipe
- Users can download a **Migration Receipt** (`.json` or `.csv`) at any time containing source/target snapshots and item-level outcomes (`COMPLETED`, `SKIPPED_DUPLICATE`, `FAILED`).
- **Lifecycle-Aware Auto-Wipe:**
  - Idle workspaces with no active migration expire **72 hours** after `lastActiveAt`.
  - Workspaces with an active (`QUEUED`, `RUNNING`, `PAUSED_QUOTA`, `PAUSED_AUTH`) migration pause the 72-hour idle timer until the job reaches a terminal state (`COMPLETED`, `CANCELLED`, `FAILED`), after which the 72-hour wipe clock starts.
  - **Hard Ceiling:** All workspaces are force-revoked and deleted **30 days** after creation regardless of state so credentials are never retained indefinitely.
- Clicking **Disconnect & Wipe Now** immediately deletes local database state and revokes Google OAuth tokens.

---

## 4. Entitlements, Pricing & Quota Policy

| Tier | Eligibility | Capabilities |
| --- | --- | --- |
| **Free Tier** | Default for every workspace | Connect A & B, unlimited browsing/search, 1 AI Auto-Organize pass per account, JSON/CSV receipt export, and up to **50 migrated channels** (`MOVE`, `COPY_ONLY`, or `UNSUBSCRIBE_ONLY`). |
| **Migration Pass ($7 one-time)** | Payment linked to `workspaceId` (Stripe / LemonSqueezy / Razorpay); valid 30 days | Unlimited channel transfers, unattended multi-day background auto-drip, priority allocation in daily project quota queue, unlimited AI re-organization, optional email alerts. |
| **BYOK (`AUTH_MODE=byok`)** | Self-hosted or BYOK-enabled instance | Bypasses paid tier gates; runs against the user/operator's own Google Cloud OAuth client ID/secret and 10,000 units/day quota. |

---

## 5. Error Handling & Degraded States

- **No silent RSS failures:** Failed RSS requests are never written to `ChannelCache` as 24h empty results. Transient failures record `rssStatus=FAILED` with a 15-minute cooldown; the UI displays a warning badge (*"Previews unavailable for X channels — Retry"*).
- **No silent AI fallbacks:** If the AI provider errors or times out, `IngestJob.degradedReasons` records the provider error code and the UI surfaces a non-blocking banner while keeping all channels usable in Raw Mode.
- **Missing Refresh Token:** If Google omits a `refresh_token` during OAuth callback and none exists for that channel, SubSplit does not store an empty encrypted string. Single-session migrations (≤70 channels) are allowed with an explicit warning; multi-day auto-drip jobs prompt a one-click re-consent flow before starting.

---

## 6. Acceptance Criteria (v2 Launch Gate)

1. All 9 findings in `AUDIT.md` (1 Blocker, 3 High, 4 Medium, 1 Low) are resolved with automated integration tests against real PostgreSQL.
2. Killing the worker process mid-item (`SUBSCRIBING_TARGET` or `UNSUBSCRIBING_SOURCE`) and restarting it results in zero skipped items, zero duplicate subscriptions, and zero unverified source deletions.
3. Two concurrent migration submissions on the same workspace return `409 Conflict` for the second request.
4. Simulated quota exhaustion transitions a 150-channel job to `PAUSED_QUOTA`, schedules a delayed `pg-boss` resume job, and finishes cleanly without user interaction.
5. `npm run lint`, `tsc --noEmit`, `npm test`, and `npm run build` all pass cleanly.
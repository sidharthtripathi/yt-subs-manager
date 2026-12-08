# Product Requirements Document (PRD) — SubSplit

## 1. Executive Summary
**SubSplit** is an ephemeral, privacy-first web workbench that lets users split YouTube channel subscriptions cleanly across two Google accounts. Instead of sorting hundreds of channels manually or relying on stale channel bios, SubSplit fetches each channel's recent uploads, classifies them into clean labeled folders using AI, displays a side-by-side 3-level expandable workspace, and safely migrates selected folders or individual channels between Account A and Account B via the official YouTube Data API v3.

By design, SubSplit is a **temporary utility, not a permanent account manager**. It requests only the single minimum OAuth scope required to manage subscriptions and **automatically revokes all Google OAuth authorizations and wipes all workspace data after 72 hours of user inactivity**.

---

## 2. Problem Statement
Users accumulate hundreds of YouTube subscriptions on a single Google account across completely different contexts (e.g., engineering/learning vs. entertainment/news).
- YouTube provides **no native folders, tags, or account-to-account migration tools**.
- Browser extensions that add folders rely on manual sorting or static channel metadata, which fails when creators pivot topics.
- Existing bulk-transfer scripts move *everything* blindly without categorization and force users to manage raw scripts or grant long-lived permissions to opaque third-party apps.

---

## 3. Product Goals & Non-Goals

### Goals
1. **Dual-Account Single Workbench:** Authenticate two independent Google accounts (Account A and Account B) inside one browser session and manage them side-by-side.
2. **Content-Grounded AI Categorization:** Classify channels using the titles and descriptions of their **recent uploads** (last 5–8 videos), not just channel descriptions or outdated assumptions.
3. **3-Level Interactive Folder Tree:**
   - **Level 1:** AI-generated category folders (e.g., `Tech & Engineering`, `News & Geopolitics`).
   - **Level 2:** Channels inside each folder.
   - **Level 3:** Recent videos for each channel (**3 videos shown by default**, with a **"Show more"** control revealing up to 15 cached recent uploads).
4. **Flexible Movement:** Move an entire category folder across accounts in one action, or move individual channels freely between accounts (or across folders before syncing).
5. **Safe, Resumable Execution:** Respect YouTube's platform limit (**75 new subscriptions/day per account**) via an ordered, transactional migration queue that never leaves a channel unsubscribed from both accounts.
6. **Radical Trust & Ephemerality:**
   - Request **least-privilege OAuth scope only** (`https://www.googleapis.com/auth/youtube.force-ssl`).
   - **Auto-Revoke after 3 Days (72 Hours) of Inactivity:** Automatically call Google's OAuth 2.0 revocation endpoint for both accounts and hard-delete all user data if the workspace is inactive for 72 hours.
   - Provide an always-visible **"Revoke Access & Wipe Now"** button.

### Non-Goals
- Does **not** handle paid YouTube Channel Memberships, YouTube Premium, playlists, watch history, or liked videos.
- Does **not** act as a permanent YouTube client or alter YouTube's native UI after migration completes. Once synced, both Google accounts simply display standard YouTube subscription lists.
- Does **not** retain user data, channel lists, or tokens after task completion or 72-hour expiration.

---

## 4. Trust, Privacy & Least-Privilege Model

| Pillar | Specification |
| :--- | :--- |
| **Minimum OAuth Scope** | Request **strictly** `https://www.googleapis.com/auth/youtube.force-ssl`. Do **not** request Gmail, Drive, Contacts, or even `email`/`profile` scopes. Display each account's YouTube channel name, `@handle`, and avatar using `channels.list(part="snippet", mine=true)` under the same scope. |
| **72-Hour Inactivity Self-Destruct** | Every workspace stores a `last_active_at` timestamp updated on authenticated user interaction or active migration batch execution. If `NOW() - last_active_at` exceeds **72 hours**, a background sweeper calls `POST https://oauth2.googleapis.com/revoke` for both accounts' refresh tokens and executes a hard `DELETE` of the workspace and all child records. |
| **Instant Manual Revocation** | A persistent header control lets users revoke one or both accounts immediately. Clicking **"Revoke & Wipe Everything"** invokes Google's revoke endpoint synchronously and deletes all server records + browser session cookies. |
| **Visible Countdown** | UI displays a live trust indicator: `Auto-revokes in 71h 42m of inactivity`. |
| **Encryption at Rest** | OAuth access and refresh tokens are encrypted using **AES-256-GCM** before database insertion and are never written to application logs or exposed to the frontend browser. |

---

## 5. User Journey & Functional Requirements

### Step 1: Connect Two Accounts
- Landing view presents two connection cards: **Account A (Source / Primary)** and **Account B (Target / Secondary)**.
- Clicking **Connect Account A** or **Connect Account B** opens Google OAuth with `prompt=select_account consent` and `access_type=offline`, ensuring users can pick two distinct Google accounts cleanly in one browser window.
- **Pre-Flight Channel Check:** Immediately after OAuth callback, backend calls `channels.list(part="snippet", mine=true)`.
  - If an account returns `0` items (common on brand-new Google accounts that never initialized a YouTube channel), block sync for that slot and display a direct actionable prompt: *"This Google account does not have a YouTube channel yet. Open YouTube once, click Create Channel, then click Retry."*
- **Duplicate Account Guard:** Prevent connecting the exact same YouTube Channel ID to both Slot A and Slot B.

### Step 2: Ingest & AI Categorization
- Once at least Account A (or both accounts) is connected, clicking **Fetch & Categorize** triggers:
  1. Full subscription fetch for connected accounts via `subscriptions.list(part="snippet", mine=true, maxResults=50)` (saving both `channelId` and `subscriptionId`).
  2. Concurrent fetch of the latest **15 videos** per channel via YouTube's public RSS feed (`https://www.youtube.com/feeds/videos.xml?channel_id={channelId}`) — costing **0 YouTube API quota**.
  3. **Two-Pass AI Classification:**
     - **Pass 1:** Analyze each channel's latest 5–8 video titles and trimmed descriptions (first ~300 chars each) to produce a provisional category, sub-tags, and 1-line rationale.
     - **Pass 2:** Normalize all provisional categories across the user's workspace into **6 to 15 clean, non-overlapping folder labels** (e.g., merging `"AI Coding"`, `"LLM Tutorials"`, `"ML Research"` into `"AI & Machine Learning"`).
- Display real-time progress (e.g., `Fetched 184 channels → Read recent uploads → Grouped into 11 folders`).

### Step 3: 3-Level Split Workbench UI
- Two parallel panels: **Account A (Left)** and **Account B (Right)**.
- Each panel renders the 3-level interactive tree:
  - **Level 1 — Category Folder:**
    - Displays folder name, channel count badge, and a one-click **`Move Folder →`** (or **`← Move Folder`**) button.
    - Clicking the folder expands/collapses its channel list.
  - **Level 2 — Channel Row:**
    - Displays channel avatar, title, 1-line AI rationale tooltip/subtitle, and an individual **`Move →`** (or **`← Move`**) button.
    - Clicking the channel row expands/collapses its recent videos.
  - **Level 3 — Recent Video Preview:**
    - Displays the channel's **3 most recent videos** immediately (thumbnail, title, published date, external link to watch on YouTube).
    - If more cached videos exist, renders a **`Show more (up to 15)`** button that expands additional uploads inline with **zero additional API calls**.
- **Utility Controls:**
  - Instant search/filter across folder names, channel names, and recent video titles.
  - Visual diff badges (`Moving to B`, `Moving to A`, `Already on both`).
  - **Reset Staged Changes** button (reverts local staging back to actual YouTube state).
  - Option to toggle **"Copy instead of Move"** (subscribe on target without unsubscribing from source) per action or globally.

### Step 4: Diff Review & Safe Transactional Sync
- Clicking **Review & Apply Changes** opens a confirmation drawer summarizing exact operations:
  - `X channels moving A → B`
  - `Y channels moving B → A`
  - Estimated daily batches required based on YouTube's **75 subscriptions/day per account** cap.
- **Transactional Safety Rule:** For every channel move (`Source → Target`):
  1. Execute `subscriptions.insert` on **Target** first (skip if Target already subscribes to that channel).
  2. **Only after Target confirms `200 OK` (or `subscriptionDuplicate`)**, execute `subscriptions.delete` on **Source** using Source's `subscriptionId`.
  3. Never delete first—an unexpected quota error or network drop must never leave a user unsubscribed from both accounts.
- **Multi-Day Batching & Resume:**
  - Hard-cap automated inserts at **70 per account per 24-hour rolling window** (leaving a 5-sub safety buffer under YouTube's 75/day limit), and pause immediately on any `403`/`429` rate-limit or quota response.
  - Save exact item-level progress in the database. Display: `70 / 195 completed. Remaining 125 queued — resume tomorrow (auto-expires if inactive for 72h).`
  - Returning to resume the batch updates `last_active_at`, extending the 72-hour inactivity window cleanly while migration is ongoing.

---

## 6. Edge Cases & Constraints

| Edge Case | Required Behavior |
| :--- | :--- |
| **Channel already subscribed on both A and B** | Highlight with an `"On both"` badge. Moving `A → B` skips `subscriptions.insert` on B and only executes `subscriptions.delete` on A. |
| **Channel has 0 videos or disabled/404 RSS feed** | Fall back to channel title + snippet description from `subscriptions.list`; mark AI confidence as `low` and group into `"Uncategorized / Inactive"` if ambiguous. |
| **User has 1,000+ subscriptions** | Paginate `subscriptions.list` via `nextPageToken`, process RSS fetches with bounded concurrency, and stream progress updates via SSE/polling so the UI never times out. |
| **OAuth token revoked externally by user in Google Security Settings** | Catch `401 invalid_grant` cleanly, pause active migration items without data loss, mark slot as `DISCONNECTED`, and prompt one-click reconnect. |
| **YouTube API daily project quota exhausted** | Pause all queued migration items cleanly with status `PAUSED_QUOTA`, display exact reset time (**Midnight Pacific Time**), and allow one-click resume after reset. |
| **72-hour inactivity reached mid-queue** | Prioritize the user's trust guarantee: revoke both OAuth tokens at Google and wipe workspace records. If user returns later, they start cleanly with fresh OAuth consent. |

---

## 7. Non-Functional Requirements
- **Scalability:** Support up to **100,000 total users** (peak ~2,000–5,000 daily active migration sessions) with horizontal stateless web scaling and shared channel metadata caching.
- **Latency:**
  - UI tree expand/collapse and folder/channel staging moves: **under 50 ms** (pure client-side state).
  - Full ingest + categorization for a 200-channel account: **under 15 seconds** (cold cache) and **under 3 seconds** (warm global channel cache).
- **Maintainability:** Strict layered TypeScript architecture (UI -> API Route Handlers -> Domain Services -> Repositories -> Background Workers) with Zod schema validation at every boundary.
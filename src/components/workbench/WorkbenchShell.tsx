"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeftRight,
  Copy,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import type {
  AccountSummaryDTO,
  ChannelNodeDTO,
  IngestProgressEvent,
  MigrationProgressEvent,
  Slot,
} from "@/lib/schemas";
import { useWorkbenchStore } from "@/stores/workbenchStore";
import { TrustHeader } from "@/components/layout/TrustHeader";
import { AccountConnectCard } from "@/components/layout/AccountConnectCard";
import { PendingRemovals } from "./PendingRemovals";
import { useWorkbenchDraft } from "./useWorkbenchDraft";
import { AccountColumn } from "@/components/workbench/AccountColumn";
import { DiffReviewModal } from "@/components/workbench/DiffReviewModal";
import { SyncProgressBanner } from "@/components/workbench/SyncProgressBanner";

interface WorkspaceResponse {
  workspaceId: string;
  lastActiveAt: string;
  expiresAt: string;
  hardExpiresAt?: string;
  magicResumeUrl?: string;
  billingEnabled?: boolean;
  plan?: "FREE" | "PASS" | "BYOK";
  freeChannelsUsed?: number;
  freeChannelLimit?: number;
  authMode?: "hosted" | "byok";
  hasNotificationEmail?: boolean;
  degradedReasons?: string[];
  accountA: AccountSummaryDTO | null;
  accountB: AccountSummaryDTO | null;
  hasSubscriptions: boolean;
  activeJob: {
    id: string;
    status: MigrationProgressEvent["status"];
    totalItems: number;
    completedItems: number;
    failedItems: number;
    pauseReason: string | null;
    resumeAfter: string | null;
  } | null;
}

export function WorkbenchShell() {
  const searchParams = useSearchParams();
  const oauthError = searchParams.get("error");
  const errorSlot = searchParams.get("slot");

  const [workspace, setWorkspace] = useState<WorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [ingestProgress, setIngestProgress] = useState<IngestProgressEvent | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const [migrationJob, setMigrationJob] = useState<MigrationProgressEvent | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [submittingMigration, setSubmittingMigration] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [rssFailedCount, setRssFailedCount] = useState(0);

  const channels = useWorkbenchStore((s) => s.channels);
  const stagedMoves = useWorkbenchStore((s) => s.stagedMoves);
  const defaultAction = useWorkbenchStore((s) => s.defaultAction);
  const searchQuery = useWorkbenchStore((s) => s.searchQuery);
  const setChannels = useWorkbenchStore((s) => s.setChannels);
  const setSearchQuery = useWorkbenchStore((s) => s.setSearchQuery);
  const setDefaultAction = useWorkbenchStore((s) => s.setDefaultAction);
  const resetStagedChanges = useWorkbenchStore((s) => s.resetStagedChanges);

  const { saved, loadChannels, clearDraft } = useWorkbenchDraft();
  const stagedList = Object.values(stagedMoves);
  const channelCount = Object.keys(channels).length;

  const loadSubscriptions = useCallback(async (workspaceKey?: string) => {
    const res = await fetch("/api/workspace/subscriptions");
    if (res.ok) {
      const data = (await res.json()) as { channels: ChannelNodeDTO[]; rssFailedCount?: number };
      loadChannels(data.channels, workspaceKey);
      setRssFailedCount(data.rssFailedCount ?? 0);
    }
  }, [loadChannels]);

  const loadWorkspace = useCallback(async () => {
    try {
      const res = await fetch("/api/workspace");
      if (!res.ok) return;
      const data = (await res.json()) as WorkspaceResponse;
      setWorkspace(data);

      if (data.activeJob) {
        setMigrationJob({
          jobId: data.activeJob.id,
          status: data.activeJob.status,
          totalItems: data.activeJob.totalItems,
          completedItems: data.activeJob.completedItems,
          failedItems: data.activeJob.failedItems,
          pauseReason: data.activeJob.pauseReason,
          resumeAfter: data.activeJob.resumeAfter,
        });
      }

      if (data.hasSubscriptions) {
        await loadSubscriptions(`subsplit:draft:${data.workspaceId}`);
      }
    } finally {
      setLoading(false);
    }
  }, [loadSubscriptions]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!oauthError) {
      if (searchParams.get("warning") === "missing_refresh") {
        setBannerError(
          "Google did not return a refresh token. A single batch of 70 channels can still run. Reconnect and approve consent before a multi-day drip."
        );
      }
      return;
    }
    if (oauthError === "duplicate_account") {
      setBannerError(
        `Account ${errorSlot ?? ""} is already connected to the other slot. Please choose a different Google account.`
      );
    } else if (oauthError === "channel_uninitialized") {
      setBannerError(
        `Account ${errorSlot ?? ""} does not have an initialized YouTube channel yet. Create a channel on YouTube and click Retry.`
      );
    } else if (oauthError === "channel_swap_blocked") {
      setBannerError(
        `Account ${errorSlot ?? ""} tried to switch YouTube channels while a migration is still using the original channel. Cancel the job or reconnect the same channel.`
      );
    } else if (oauthError === "missing_refresh" || searchParams.get("warning") === "missing_refresh") {
      setBannerError(
        "Google did not return a refresh token. A single batch of 70 channels can still run. Reconnect and approve consent before a multi-day drip."
      );
    } else if (oauthError === "access_denied") {
      setBannerError("Google OAuth authorization was cancelled.");
    } else {
      setBannerError("Could not complete Google OAuth connection. Please try again.");
    }
  }, [oauthError, errorSlot, searchParams]);

  const handleDisconnectSlot = async (slot: Slot) => {
    await fetch("/api/auth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slot }),
    });
    await loadWorkspace();
    await loadSubscriptions();
  };

  const handleIngest = async () => {
    setBannerError(null);
    setIngesting(true);
    setIngestProgress({
      jobId: "pending",
      phase: "SUBSCRIPTIONS",
      message: "Starting subscription fetch...",
    });

    try {
      const res = await fetch("/api/workspace/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceRefresh: false }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? "Failed to start ingestion");
      }

      const { jobId } = (await res.json()) as { jobId: string };
      const es = new EventSource(`/api/workspace/ingest/${jobId}/stream`);

      es.onmessage = async (event) => {
        const payload = JSON.parse(event.data) as IngestProgressEvent;
        setIngestProgress(payload);
        if (payload.phase === "COMPLETED") {
          es.close();
          setIngesting(false);
          await loadSubscriptions();
          await loadWorkspace();
        } else if (payload.phase === "ERROR") {
          es.close();
          setIngesting(false);
          setBannerError(payload.message);
        }
      };

      es.onerror = () => {
        es.close();
        setIngesting(false);
      };
    } catch (err) {
      setIngesting(false);
      setBannerError(err instanceof Error ? err.message : "Ingestion failed");
    }
  };

  const handleOrganize = async () => {
    setBannerError(null);
    setIngesting(true);
    try {
      const res = await fetch("/api/workspace/organize", { method: "POST" });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? "Auto-Organize failed to start");
      }
      const { jobId } = (await res.json()) as { jobId: string };
      const es = new EventSource(`/api/workspace/ingest/${jobId}/stream`);
      es.onmessage = async (event) => {
        const payload = JSON.parse(event.data) as IngestProgressEvent;
        setIngestProgress(payload);
        if (payload.phase === "COMPLETED" || payload.phase === "ERROR") {
          es.close();
          setIngesting(false);
          if (payload.degradedReasons?.length) {
            setBannerError(payload.message);
          }
          await loadSubscriptions();
          await loadWorkspace();
        }
      };
      es.onerror = () => {
        es.close();
        setIngesting(false);
      };
    } catch (err) {
      setIngesting(false);
      setBannerError(err instanceof Error ? err.message : "Auto-Organize failed");
    }
  };

  const attachMigrationStream = (jobId: string) => {
    const es = new EventSource(`/api/migrations/${jobId}/stream`);
    es.onmessage = async (event) => {
      const payload = JSON.parse(event.data) as MigrationProgressEvent;
      setMigrationJob(payload);
      if (
        payload.status === "COMPLETED" ||
        payload.status === "CANCELLED" ||
        payload.status === "FAILED" ||
        payload.status === "PAUSED_AUTH" ||
        payload.status === "PAUSED_QUOTA"
      ) {
        es.close();
        if (payload.status === "COMPLETED") {
          await loadSubscriptions();
          await loadWorkspace();
        }
      }
    };
    es.onerror = () => {
      es.close();
    };
  };

  const handleConfirmMigration = async () => {
    setSubmittingMigration(true);
    setBannerError(null);
    try {
      const res = await fetch("/api/migrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ moves: stagedList }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? "Failed to submit migration");
      }
      const data = (await res.json()) as { jobId: string; totalItems: number };
      setReviewOpen(false);
      resetStagedChanges();
      setMigrationJob({
        jobId: data.jobId,
        status: "QUEUED",
        totalItems: data.totalItems,
        completedItems: 0,
        failedItems: 0,
      });
      attachMigrationStream(data.jobId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Migration submission failed");
    } finally {
      setSubmittingMigration(false);
    }
  };

  const handleResumeMigration = async (jobId: string) => {
    const res = await fetch(`/api/migrations/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "RESUME" }),
    });
    if (res.ok) {
      attachMigrationStream(jobId);
    }
  };

  const handleCancelMigration = async (jobId: string) => {
    const res = await fetch(`/api/migrations/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "CANCEL" }),
    });
    if (res.ok) {
      await loadWorkspace();
    }
  };

  const accountAConnected = workspace?.accountA?.status === "CONNECTED";
  const accountBConnected = workspace?.accountB?.status === "CONNECTED";
  const canIngest = Boolean(accountAConnected || accountBConnected);
  const canMoveAcrossAccounts = Boolean(accountAConnected && accountBConnected);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <TrustHeader
        expiresAt={workspace?.expiresAt}
        hasConnectedAccount={Boolean(workspace?.accountA || workspace?.accountB)}
        onWiped={() => {
          clearDraft();
          setChannels([]);
          setMigrationJob(null);
          void loadWorkspace();
        }}
      />

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
        {bannerError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-xs font-medium text-rose-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Dual-Slot Connection Cards */}
        <div className="grid gap-4 md:grid-cols-2">
          <AccountConnectCard
            slot="A"
            account={workspace?.accountA ?? null}
            onDisconnect={handleDisconnectSlot}
          />
          <AccountConnectCard
            slot="B"
            account={workspace?.accountB ?? null}
            onDisconnect={handleDisconnectSlot}
          />
        </div>

        {/* Active Migration Progress */}
        {migrationJob && (
          <SyncProgressBanner
            job={migrationJob}
            onResume={handleResumeMigration}
            onCancel={handleCancelMigration}
          />
        )}

        {/* Action & Utility Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleIngest}
              disabled={!canIngest || ingesting}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {ingesting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {ingesting ? "Importing..." : channelCount > 0 ? "Refresh subscriptions" : "Import subscriptions"}
            </button>
            <button
              type="button"
              onClick={() => void handleOrganize()}
              disabled={!canIngest || ingesting || channelCount === 0}
              className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/40 px-4 py-2 text-sm font-semibold text-indigo-100 transition hover:bg-indigo-500/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              Auto-Organize with AI
            </button>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search folders, channels, videos..."
                className="w-64 rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setDefaultAction(
                  defaultAction === "MOVE"
                    ? "COPY_ONLY"
                    : defaultAction === "COPY_ONLY"
                      ? "UNSUBSCRIBE_ONLY"
                      : "MOVE"
                )
              }
              title="Toggle whether staged actions move (subscribe + unsubscribe) or copy only"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                defaultAction === "COPY_ONLY"
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
              }`}
            >
              {defaultAction === "COPY_ONLY" ? (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Mode: Copy Only
                </>
              ) : defaultAction === "UNSUBSCRIBE_ONLY" ? (
                <>Mode: Unsubscribe</>
              ) : (
                <>
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  Mode: Move
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            {stagedList.length > 0 && (
              <button
                type="button"
                onClick={resetStagedChanges}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset ({stagedList.length})
              </button>
            )}

            <button
              type="button"
              onClick={() => setReviewOpen(true)}
              disabled={
                stagedList.length === 0 ||
                (!canMoveAcrossAccounts && stagedList.some((m) => m.action !== "UNSUBSCRIBE_ONLY"))
              }
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Review changes ({stagedList.length})
            </button>
          </div>
        </div>

        <PendingRemovals saved={saved} />
        {stagedList.length > 0 && !saved && (
          <p role="status" className="text-sm text-amber-300">
            Draft not saved yet. Keep this tab open and avoid refreshing.
          </p>
        )}

        {workspace?.magicResumeUrl && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 text-xs text-slate-300">
            <div className="min-w-0">
              <p className="font-semibold text-slate-100">Magic resume link</p>
              <p className="truncate text-slate-400">{workspace.magicResumeUrl}</p>
              <p className="mt-1 text-slate-500">
                {workspace.billingEnabled && (
                  <>Plan {workspace.plan} · {workspace.freeChannelsUsed}/{workspace.freeChannelLimit} free channels used · </>
                )}
                {workspace.hardExpiresAt
                  ? `Wiped by ${new Date(workspace.hardExpiresAt).toLocaleDateString()}`
                  : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(workspace.magicResumeUrl ?? "")}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                Copy link
              </button>
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void fetch("/api/workspace/notification-email", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ email: email || null }),
                  });
                }}
              >
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email when done"
                  className="w-44 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs"
                />
                <button type="submit" className="rounded-lg bg-slate-800 px-2 py-1.5 text-xs text-slate-100">
                  Save
                </button>
              </form>
              {workspace.billingEnabled && workspace.plan !== "BYOK" && workspace.authMode !== "byok" && (
                <button
                  type="button"
                  onClick={() =>
                    void fetch("/api/billing/checkout", { method: "POST" })
                      .then((res) => res.json())
                      .then((data: { url?: string; error?: string }) => {
                        if (data.url) window.location.href = data.url;
                        else setBannerError(data.error ?? "Checkout is not configured.");
                      })
                  }
                  className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
                >
                  Migration Pass $7
                </button>
              )}
            </div>
          </div>
        )}

        {(rssFailedCount > 0 || (workspace?.degradedReasons?.length ?? 0) > 0) && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
            {rssFailedCount > 0
              ? `Previews unavailable for ${rssFailedCount} channels — Retry with Auto-Organize.`
              : "Auto-Organize hit a provider error. Channels stay usable without folders."}
            {workspace?.degradedReasons?.length ? ` (${workspace.degradedReasons.join(", ")})` : ""}
          </div>
        )}

        {migrationJob && (migrationJob.status === "COMPLETED" || migrationJob.status === "FAILED" || migrationJob.completedItems > 0) && (
          <div className="flex gap-3 text-xs">
            <a className="text-indigo-300 underline" href={`/api/migrations/${migrationJob.jobId}/receipt?format=json`}>
              Download JSON receipt
            </a>
            <a className="text-indigo-300 underline" href={`/api/migrations/${migrationJob.jobId}/receipt?format=csv`}>
              Download CSV receipt
            </a>
          </div>
        )}

        {ingesting && ingestProgress && (
          <div className="flex items-center gap-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 py-3 text-sm text-indigo-200">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
            <span>{ingestProgress.message}</span>
          </div>
        )}

        {/* 2-Column 3-Level Split Tree */}
        {loading ? (
          <div className="flex items-center justify-center py-20 text-slate-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            Loading workspace...
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-2">
            <AccountColumn
              slot="A"
              title={
                workspace?.accountA?.ytChannelTitle
                  ? `Account A — ${workspace.accountA.ytChannelTitle}`
                  : "Account A (Primary)"
              }
              canMoveAcrossAccounts={canMoveAcrossAccounts}
            />
            <AccountColumn
              slot="B"
              title={
                workspace?.accountB?.ytChannelTitle
                  ? `Account B — ${workspace.accountB.ytChannelTitle}`
                  : "Account B (Secondary)"
              }
              canMoveAcrossAccounts={canMoveAcrossAccounts}
            />
          </div>
        )}
      </main>

      <DiffReviewModal
        open={reviewOpen}
        moves={stagedList}
        submitting={submittingMigration}
        plan={workspace?.plan}
        freeRemaining={workspace?.billingEnabled ? Math.max(0, (workspace.freeChannelLimit ?? 50) - (workspace.freeChannelsUsed ?? 0)) : undefined}
        onClose={() => setReviewOpen(false)}
        onConfirm={handleConfirmMigration}
      />
    </div>
  );
}

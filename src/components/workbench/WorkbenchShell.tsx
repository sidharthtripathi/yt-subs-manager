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
import { AccountColumn } from "@/components/workbench/AccountColumn";
import { DiffReviewModal } from "@/components/workbench/DiffReviewModal";
import { SyncProgressBanner } from "@/components/workbench/SyncProgressBanner";

interface WorkspaceResponse {
  workspaceId: string;
  lastActiveAt: string;
  expiresAt: string;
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

  const channels = useWorkbenchStore((s) => s.channels);
  const stagedMoves = useWorkbenchStore((s) => s.stagedMoves);
  const defaultAction = useWorkbenchStore((s) => s.defaultAction);
  const searchQuery = useWorkbenchStore((s) => s.searchQuery);
  const setChannels = useWorkbenchStore((s) => s.setChannels);
  const setSearchQuery = useWorkbenchStore((s) => s.setSearchQuery);
  const setDefaultAction = useWorkbenchStore((s) => s.setDefaultAction);
  const resetStagedChanges = useWorkbenchStore((s) => s.resetStagedChanges);

  const stagedList = Object.values(stagedMoves);
  const channelCount = Object.keys(channels).length;

  const loadSubscriptions = useCallback(async () => {
    const res = await fetch("/api/workspace/subscriptions");
    if (res.ok) {
      const data = (await res.json()) as { channels: ChannelNodeDTO[] };
      setChannels(data.channels);
    }
  }, [setChannels]);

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
        await loadSubscriptions();
      }
    } finally {
      setLoading(false);
    }
  }, [loadSubscriptions]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!oauthError) return;
    if (oauthError === "duplicate_account") {
      setBannerError(
        `Account ${errorSlot ?? ""} is already connected to the other slot. Please choose a different Google account.`
      );
    } else if (oauthError === "channel_uninitialized") {
      setBannerError(
        `Account ${errorSlot ?? ""} does not have an initialized YouTube channel yet. Create a channel on YouTube and click Retry.`
      );
    } else if (oauthError === "access_denied") {
      setBannerError("Google OAuth authorization was cancelled.");
    } else {
      setBannerError("Could not complete Google OAuth connection. Please try again.");
    }
  }, [oauthError, errorSlot]);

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

  const attachMigrationStream = (jobId: string) => {
    const es = new EventSource(`/api/migrations/${jobId}/stream`);
    es.onmessage = async (event) => {
      const payload = JSON.parse(event.data) as MigrationProgressEvent;
      setMigrationJob(payload);
      if (
        payload.status === "COMPLETED" ||
        payload.status === "CANCELLED" ||
        payload.status === "PAUSED_RATE_LIMIT" ||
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
              {ingesting
                ? "Categorizing..."
                : channelCount > 0
                  ? "Refresh & Re-Categorize"
                  : "Fetch & Categorize"}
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
                setDefaultAction(defaultAction === "MOVE" ? "COPY_ONLY" : "MOVE")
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
              disabled={stagedList.length === 0 || !canMoveAcrossAccounts}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Review &amp; Apply Changes ({stagedList.length})
            </button>
          </div>
        </div>

        {/* Live Ingest Progress */}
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
        onClose={() => setReviewOpen(false)}
        onConfirm={handleConfirmMigration}
      />
    </div>
  );
}

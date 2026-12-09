"use client";

import React from "react";
import { CheckCircle2, PauseCircle, Play, XCircle, Loader2 } from "lucide-react";
import type { MigrationProgressEvent } from "@/lib/schemas";

interface SyncProgressBannerProps {
  job: MigrationProgressEvent;
  onResume: (jobId: string) => Promise<void>;
  onCancel: (jobId: string) => Promise<void>;
}

export function SyncProgressBanner({ job, onResume, onCancel }: SyncProgressBannerProps) {
  const pct =
    job.totalItems > 0 ? Math.round((job.completedItems / job.totalItems) * 100) : 0;

  const isPaused = job.status === "PAUSED_QUOTA" || job.status === "PAUSED_AUTH";
  const pauseText =
    job.pauseReason === "ACCOUNT_CAP"
      ? `Moved ${job.completedItems} of ${job.totalItems} channels today. Next batch runs automatically at ${
          job.resumeAfter ? new Date(job.resumeAfter).toLocaleString() : "the next open slot"
        }. Bookmark your resume link or drop an email to be notified when done—you can close this tab.`
      : job.pauseReason === "AUTH_EXPIRED" || job.status === "PAUSED_AUTH"
        ? "Google authorization expired. Reconnect the same channel and the migration will continue."
        : job.pauseReason === "PROJECT_QUOTA"
          ? `Daily YouTube API quota is exhausted. Next batch runs automatically at ${
              job.resumeAfter ? new Date(job.resumeAfter).toLocaleString() : "12:05am Pacific"
            }.`
          : job.pauseReason;
  const isDone = job.status === "COMPLETED";
  const isCancelled = job.status === "CANCELLED";

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {isDone ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          ) : isPaused ? (
            <PauseCircle className="h-5 w-5 text-amber-400" />
          ) : isCancelled ? (
            <XCircle className="h-5 w-5 text-slate-400" />
          ) : (
            <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
          )}

          <div>
            <p className="text-sm font-semibold text-white">
              {isDone
                ? `Sync Complete: ${job.completedItems} / ${job.totalItems} channels migrated`
                : isPaused
                  ? `Paused (${job.completedItems} / ${job.totalItems} completed)`
                  : isCancelled
                    ? `Cancelled (${job.completedItems} / ${job.totalItems} completed)`
                    : `Syncing Subscriptions: ${job.completedItems} / ${job.totalItems} completed`}
            </p>
            {job.currentChannelTitle && !isDone && !isPaused && !isCancelled && (
              <p className="text-xs text-slate-400">
                Processing: <span className="text-slate-200">{job.currentChannelTitle}</span>
              </p>
            )}
            {pauseText && (
              <p className="mt-0.5 max-w-xl text-xs text-amber-300">{pauseText}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {job.status === "PAUSED_AUTH" && (
            <button
              type="button"
              onClick={() => onResume(job.jobId)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Play className="h-3.5 w-3.5" />
              Resume
            </button>
          )}
          {!isDone && !isCancelled && (
            <button
              type="button"
              onClick={() => onCancel(job.jobId)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full transition-all duration-300 ${
            isDone
              ? "bg-emerald-500"
              : isPaused
                ? "bg-amber-500"
                : "bg-indigo-500"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

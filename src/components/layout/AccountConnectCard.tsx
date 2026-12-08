"use client";

import React from "react";
import { AlertCircle, CheckCircle2, LogIn, RefreshCw, Unlink } from "lucide-react";
import type { AccountSummaryDTO, Slot } from "@/lib/schemas";

interface AccountConnectCardProps {
  slot: Slot;
  account: AccountSummaryDTO | null;
  onDisconnect: (slot: Slot) => Promise<void>;
}

export function AccountConnectCard({ slot, account, onDisconnect }: AccountConnectCardProps) {
  const label = slot === "A" ? "Account A (Primary / Source)" : "Account B (Secondary / Target)";
  const connectUrl = `/api/auth/connect?slot=${slot}`;

  if (!account) {
    return (
      <div className="flex flex-col justify-between rounded-2xl border border-dashed border-slate-700 bg-slate-900/60 p-5">
        <div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {label}
            </span>
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs text-slate-400">
              Not connected
            </span>
          </div>
          <p className="mt-2 text-sm text-slate-300">
            Sign in with Google using <code className="text-indigo-300">youtube.force-ssl</code>{" "}
            scope only.
          </p>
        </div>

        <a
          href={connectUrl}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500"
        >
          <LogIn className="h-4 w-4" />
          Connect Account {slot}
        </a>
      </div>
    );
  }

  if (account.status === "CHANNEL_UNINITIALIZED") {
    return (
      <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                {label} — Channel Not Initialized
              </p>
              <p className="mt-1 text-sm text-amber-100">
                This Google account does not have a YouTube channel yet. Open YouTube once, click{" "}
                <strong>Create Channel</strong>, then click Retry.
              </p>
            </div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <a
            href="https://www.youtube.com/create_channel"
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/30"
          >
            Open YouTube
          </a>
          <a
            href={connectUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Connect {slot}
          </a>
          <button
            type="button"
            onClick={() => onDisconnect(slot)}
            className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <Unlink className="h-3.5 w-3.5" />
            Disconnect
          </button>
        </div>
      </div>
    );
  }

  if (account.status === "REVOKED" || account.status === "ERROR") {
    return (
      <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-5">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-rose-300">
              {label} — Disconnected
            </p>
            <p className="mt-1 text-sm text-rose-100">
              Authorization was revoked or expired. Reconnect Account {slot} to continue.
            </p>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2">
          <a
            href={connectUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reconnect Account {slot}
          </a>
          <button
            type="button"
            onClick={() => onDisconnect(slot)}
            className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <Unlink className="h-3.5 w-3.5" />
            Clear Slot
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
      <div className="flex min-w-0 items-center gap-3.5">
        {account.ytChannelAvatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={account.ytChannelAvatarUrl}
            alt={account.ytChannelTitle ?? `Account ${slot}`}
            className="h-12 w-12 shrink-0 rounded-full border border-slate-700 object-cover"
          />
        ) : (
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-indigo-600/20 text-sm font-bold text-indigo-300">
            {slot}
          </div>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Account {slot}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              Connected
            </span>
          </div>
          <p className="truncate text-sm font-semibold text-white">
            {account.ytChannelTitle ?? "YouTube Channel"}
          </p>
          <p className="truncate text-xs text-slate-400">
            {account.ytChannelHandle ?? account.ytChannelId} · {account.dailyInsertCount}/70
            daily inserts used
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onDisconnect(slot)}
        title={`Revoke & disconnect Account ${slot}`}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200"
      >
        <Unlink className="h-3.5 w-3.5" />
        Revoke {slot}
      </button>
    </div>
  );
}

"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, Clock, Trash2, Lock, AlertTriangle } from "lucide-react";

interface TrustHeaderProps {
  expiresAt?: string | null;
  hasConnectedAccount?: boolean;
  onWiped?: () => void;
}

function formatCountdown(expiresAtIso?: string | null): string {
  if (!expiresAtIso) return "72h 00m";
  const diffMs = Math.max(0, new Date(expiresAtIso).getTime() - Date.now());
  const totalMinutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

export function TrustHeader({ expiresAt, hasConnectedAccount = false, onWiped }: TrustHeaderProps) {
  const [countdown, setCountdown] = useState<string>(() => formatCountdown(expiresAt));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    setCountdown(formatCountdown(expiresAt));
    const timer = setInterval(() => {
      setCountdown(formatCountdown(expiresAt));
    }, 30_000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const handleRevokeAll = async () => {
    setRevoking(true);
    try {
      const res = await fetch("/api/auth/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot: "ALL" }),
      });
      if (res.ok) {
        setConfirmOpen(false);
        onWiped?.();
      }
    } finally {
      setRevoking(false);
    }
  };

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight text-white">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-black text-white shadow-sm">
                SS
              </span>
              <span>SubSplit</span>
            </Link>
            <span className="hidden items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300 sm:inline-flex">
              <Lock className="h-3 w-3" />
              Scope: YouTube Subscriptions Only
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div
              className="flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900 px-3 py-1 text-xs text-slate-300"
              title="All Google OAuth tokens and workspace data are automatically revoked and deleted after 72 hours of inactivity."
            >
              <Clock className="h-3.5 w-3.5 text-amber-400" />
              <span>
                Auto-revokes in <strong className="font-semibold text-white">{countdown}</strong> of inactivity
              </span>
            </div>

            {hasConnectedAccount && (
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Disconnect &amp; Wipe Now
              </button>
            )}
          </div>
        </div>
      </header>

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-rose-500/15 p-2.5 text-rose-400">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">
                  Revoke Google Access &amp; Wipe Workspace?
                </h3>
                <p className="mt-1.5 text-sm text-slate-300">
                  This immediately calls Google&apos;s OAuth revocation endpoint for both connected
                  accounts, cancels any pending migration jobs, and permanently deletes all workspace
                  data and cookies. Your existing YouTube subscriptions remain untouched.
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={revoking}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRevokeAll}
                disabled={revoking}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" />
                {revoking ? "Revoking..." : "Revoke & Wipe Everything"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

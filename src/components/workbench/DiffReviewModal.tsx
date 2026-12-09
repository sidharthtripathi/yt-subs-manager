"use client";

import React from "react";
import { ArrowRight, CalendarClock, ShieldCheck, X } from "lucide-react";
import type { StagedMove } from "@/stores/workbenchStore";

interface DiffReviewModalProps {
  open: boolean;
  moves: StagedMove[];
  submitting: boolean;
  plan?: string;
  freeRemaining?: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function DiffReviewModal({
  open,
  moves,
  submitting,
  plan = "FREE",
  freeRemaining = 50,
  onClose,
  onConfirm,
}: DiffReviewModalProps) {
  if (!open) return null;

  const aToB = moves.filter((m) => m.fromSlot === "A" && m.toSlot === "B");
  const bToA = moves.filter((m) => m.fromSlot === "B" && m.toSlot === "A");
  const copyCount = moves.filter((m) => m.action === "COPY_ONLY").length;
  const unsubscribeCount = moves.filter((m) => m.action === "UNSUBSCRIBE_ONLY").length;
  const moveCount = moves.filter((m) => m.action === "MOVE").length;
  const quotaUnits = moveCount * 100 + copyCount * 50 + unsubscribeCount * 50;
  const insertCount = moveCount + copyCount;
  const estimatedDays = Math.max(1, Math.ceil(insertCount / 70), Math.ceil(quotaUnits / 10000));
  const fitsFree = plan === "PASS" || plan === "BYOK" || moves.length <= freeRemaining;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-white">Review &amp; Apply Changes</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-300">Account A → Account B</span>
            <strong className="text-white">{aToB.length} channels</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-300">Account B → Account A</span>
            <strong className="text-white">{bToA.length} channels</strong>
          </div>
          <div className="border-t border-slate-800 pt-2.5 space-y-1 text-xs text-slate-400">
            <p>{moveCount} Move · {copyCount} Copy only · {unsubscribeCount} Unsubscribe</p>
            <p>Estimated YouTube Data API quota: {quotaUnits} units · about {estimatedDays} {estimatedDays === 1 ? "day" : "days"} at the 70/day insert cap.</p>
            <p className={fitsFree ? "text-emerald-300" : "text-amber-300"}>
              {fitsFree
                ? `Fits your ${plan === "FREE" ? "Free tier" : plan} (${freeRemaining} free channels left).`
                : `Needs a Migration Pass. Free tier has ${freeRemaining} channels left and this batch has ${moves.length}.`}
            </p>
          </div>
        </div>

        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5 text-xs text-indigo-200">
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
          <div>
            <p className="font-semibold">
              Estimated execution: {estimatedDays} {estimatedDays === 1 ? "day" : "days"}
            </p>
            <p className="mt-0.5 text-indigo-200/80">
              YouTube enforces a 75 new subscriptions/day limit per account. SubSplit caps automated
              inserts at 70/day and saves exact progress so you can resume cleanly if paused.
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2 text-xs text-emerald-300">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>
            Insert-Before-Delete guarantee: source subscriptions are never removed until the target
            confirms.
          </span>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
          >
            Back to Workbench
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={submitting || moves.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
          >
            {submitting ? "Starting Migration..." : "Start Safe Sync"}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

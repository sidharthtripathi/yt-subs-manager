"use client";

import { Undo2 } from "lucide-react";
import { useWorkbenchStore } from "@/stores/workbenchStore";

export function PendingRemovals({ saved }: { saved: boolean }) {
  const staged = useWorkbenchStore((state) => state.stagedMoves);
  const channels = useWorkbenchStore((state) => state.channels);
  const removals = Object.values(staged).filter((move) => move.action === "UNSUBSCRIBE_ONLY");
  if (!removals.length) return null;

  return (
    <details open className="rounded-2xl border border-rose-400/25 bg-slate-900/60">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-rose-200">
        Pending unsubscribes ({removals.length})
      </summary>
      <p className="px-4 pb-3 text-xs text-slate-300">
        {saved && "Draft saved in this tab. "}Nothing is removed from YouTube until you confirm in Review changes.
      </p>
      <ul className="max-h-64 divide-y divide-slate-800 overflow-y-auto border-t border-slate-800">
        {removals.map(({ fromSlot, ytChannelId }) => {
          const title = channels[ytChannelId]?.title ?? ytChannelId;
          const key = `${fromSlot}:${ytChannelId}`;
          return (
            <li key={key} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="shrink-0 rounded bg-slate-800 px-2 py-1 text-xs text-slate-300">Account {fromSlot}</span>
              <span className="min-w-0 flex-1 break-words text-slate-100">{title}</span>
              <button
                type="button"
                aria-label={`Undo unsubscribe from ${title} on Account ${fromSlot}`}
                onClick={() => useWorkbenchStore.setState((state) => {
                  const stagedMoves = { ...state.stagedMoves };
                  delete stagedMoves[key];
                  return { stagedMoves };
                })}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-indigo-200 hover:bg-indigo-500/20"
              >
                <Undo2 className="h-3.5 w-3.5" /> Undo
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

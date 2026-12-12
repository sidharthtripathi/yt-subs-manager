"use client";

import React from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Copy, MinusCircle, Undo2 } from "lucide-react";
import type { Slot } from "@/lib/schemas";
import { useWorkbenchStore, type WorkbenchChannelView } from "@/stores/workbenchStore";
import { VideoPreviewList } from "@/components/workbench/VideoPreviewList";

interface ChannelRowNodeProps {
  slot: Slot;
  channel: WorkbenchChannelView;
  availableFolders: string[];
  canMoveAcrossAccounts: boolean;
}

export function ChannelRowNode({
  slot,
  channel,
  availableFolders,
  canMoveAcrossAccounts,
}: ChannelRowNodeProps) {
  const otherSlot: Slot = slot === "A" ? "B" : "A";
  const expandKey = `${slot}:${channel.ytChannelId}`;

  const isExpanded = useWorkbenchStore((s) => Boolean(s.expandedChannels[expandKey]));
  const toggleChannel = useWorkbenchStore((s) => s.toggleChannel);
  const moveChannel = useWorkbenchStore((s) => s.moveChannel);
  const moveChannelToFolder = useWorkbenchStore((s) => s.moveChannelToFolder);
  const defaultAction = useWorkbenchStore((s) => s.defaultAction);
  const toggleStagedMoveAction = useWorkbenchStore((s) => s.toggleStagedMoveAction);

  const onBoth = channel.ownedByA && channel.ownedByB;
  const stagedIn = channel.stagedIntoThisSlot;
  const stagedCopyOut =
    channel.stagedFromThisSlot?.action === "COPY_ONLY" ? channel.stagedFromThisSlot : undefined;

  return (
    <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-2.5 transition hover:border-slate-700">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => toggleChannel(slot, channel.ytChannelId)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          aria-expanded={isExpanded}
        >
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
          )}

          {channel.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={channel.avatarUrl}
              alt={channel.title}
              className="h-8 w-8 shrink-0 rounded-full border border-slate-700 object-cover"
            />
          ) : (
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-300">
              {channel.title.slice(0, 2).toUpperCase()}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-slate-100">{channel.title}</span>
              {channel.rssFailed && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                  Preview unavailable
                </span>
              )}
              {onBoth && (
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                  On both
                </span>
              )}
              {stagedIn && (
                <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-semibold text-indigo-300">
                  {stagedIn.action === "COPY_ONLY"
                    ? `Copying from ${stagedIn.fromSlot}`
                    : `Moving from ${stagedIn.fromSlot}`}
                </span>
              )}
              {stagedCopyOut && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  Copying to {stagedCopyOut.toSlot}
                </span>
              )}
            </div>
            {channel.aiRationale && (
              <p className="truncate text-[11px] text-slate-400" title={channel.aiRationale}>
                {channel.aiRationale}
              </p>
            )}
          </div>
        </button>

        <div className="flex max-w-[55%] flex-wrap items-center justify-end gap-1.5">
          {availableFolders.length > 1 && (
            <select
              aria-label={`Change folder for ${channel.title}`}
              value={channel.effectiveFolderName}
              onChange={(e) => moveChannelToFolder(slot, channel.ytChannelId, e.target.value)}
              className="hidden max-w-[115px] rounded-md border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-300 sm:block"
              title="Reassign folder. Saved on this workspace."
            >
              {availableFolders.map((folder) => (
                <option key={folder} value={folder}>
                  {folder}
                </option>
              ))}
            </select>
          )}

          {stagedIn ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => toggleStagedMoveAction(stagedIn.fromSlot, channel.ytChannelId)}
                title="Toggle Move vs Copy Only"
                className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                <Copy className="inline h-3 w-3 mr-1" />
                {stagedIn.action === "COPY_ONLY" ? "Copy" : "Move"}
              </button>
              <button
                type="button"
                onClick={() => moveChannel(channel.ytChannelId, slot, otherSlot, "MOVE")}
                title="Undo staged move"
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <Undo2 className="h-3 w-3" />
                Undo
              </button>
            </div>
          ) : (
            <>
              {canMoveAcrossAccounts && defaultAction !== "UNSUBSCRIBE_ONLY" && (
                <button
                  type="button"
                  onClick={() => moveChannel(channel.ytChannelId, slot, otherSlot)}
                  className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/15 px-2 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
                >
                  {slot === "B" && <ArrowLeft className="h-3 w-3" />}
                  {defaultAction === "COPY_ONLY" ? "Copy" : "Move"}
                  {slot === "A" && <ArrowRight className="h-3 w-3" />}
                </button>
              )}
              <button
                type="button"
                aria-label={`Unsubscribe from ${channel.title} on Account ${slot}`}
                title="Stage for removal. Review and confirm before applying."
                onClick={() => moveChannel(channel.ytChannelId, slot, slot, "UNSUBSCRIBE_ONLY")}
                className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
              >
                <MinusCircle className="h-3.5 w-3.5" />
                Unsubscribe
              </button>
            </>
          )}
        </div>
      </div>

      {isExpanded && (
        <VideoPreviewList
          slot={slot}
          ytChannelId={channel.ytChannelId}
          videos={channel.recentVideos}
        />
      )}
    </div>
  );
}

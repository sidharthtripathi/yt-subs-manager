"use client";

import React from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Folder } from "lucide-react";
import type { Slot } from "@/lib/schemas";
import { useWorkbenchStore, type WorkbenchChannelView } from "@/stores/workbenchStore";
import { ChannelRowNode } from "@/components/workbench/ChannelRowNode";

interface CategoryFolderNodeProps {
  slot: Slot;
  folderName: string;
  channels: WorkbenchChannelView[];
  availableFolders: string[];
  canMoveAcrossAccounts: boolean;
}

export function CategoryFolderNode({
  slot,
  folderName,
  channels,
  availableFolders,
  canMoveAcrossAccounts,
}: CategoryFolderNodeProps) {
  const otherSlot: Slot = slot === "A" ? "B" : "A";
  const expandKey = `${slot}:${folderName}`;
  const isExpanded = useWorkbenchStore((s) => Boolean(s.expandedFolders[expandKey]));
  const toggleFolder = useWorkbenchStore((s) => s.toggleFolder);
  const moveFolder = useWorkbenchStore((s) => s.moveFolder);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/50">
      <div className="flex items-center justify-between gap-2 px-3.5 py-3">
        <button
          type="button"
          onClick={() => toggleFolder(slot, folderName)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          aria-expanded={isExpanded}
        >
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
          )}
          <Folder className="h-4 w-4 shrink-0 text-indigo-400" />
          <span className="truncate text-sm font-semibold text-white">{folderName}</span>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-300">
            {channels.length}
          </span>
        </button>

        {canMoveAcrossAccounts && (
          <button
            type="button"
            onClick={() => moveFolder(folderName, slot, otherSlot)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-1 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
          >
            {slot === "A" ? (
              <>
                Move Folder <ArrowRight className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                <ArrowLeft className="h-3.5 w-3.5" /> Move Folder
              </>
            )}
          </button>
        )}
      </div>

      {isExpanded && (
        <div className="space-y-2 border-t border-slate-800/80 p-3">
          {channels.map((ch) => (
            <ChannelRowNode
              key={`${slot}:${ch.ytChannelId}`}
              slot={slot}
              channel={ch}
              availableFolders={availableFolders}
              canMoveAcrossAccounts={canMoveAcrossAccounts}
            />
          ))}
        </div>
      )}
    </div>
  );
}

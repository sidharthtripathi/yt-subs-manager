"use client";

import React, { useMemo } from "react";
import type { Slot } from "@/lib/schemas";
import {
  getEffectiveFolder,
  isChannelCurrentlyInSlot,
  useWorkbenchStore,
  type WorkbenchChannelView,
} from "@/stores/workbenchStore";
import { CategoryFolderNode } from "@/components/workbench/CategoryFolderNode";

interface AccountColumnProps {
  slot: Slot;
  title: string;
  canMoveAcrossAccounts: boolean;
}

export function AccountColumn({ slot, title, canMoveAcrossAccounts }: AccountColumnProps) {
  const channels = useWorkbenchStore((s) => s.channels);
  const stagedMoves = useWorkbenchStore((s) => s.stagedMoves);
  const folderOverrides = useWorkbenchStore((s) => s.folderOverrides);
  const searchQuery = useWorkbenchStore((s) => s.searchQuery);

  const { folders, totalChannels, allFolderNames } = useMemo(() => {
    const otherSlot: Slot = slot === "A" ? "B" : "A";
    const query = searchQuery.trim().toLowerCase();

    const folderBuckets = new Map<string, WorkbenchChannelView[]>();
    const folderSet = new Set<string>();
    let count = 0;

    for (const ch of Object.values(channels)) {
      if (!isChannelCurrentlyInSlot(ch, slot, stagedMoves)) continue;

      const effectiveFolderName = getEffectiveFolder(ch, slot, folderOverrides);
      folderSet.add(effectiveFolderName);

      if (query) {
        const matchesFolder = effectiveFolderName.toLowerCase().includes(query);
        const matchesChannel = ch.title.toLowerCase().includes(query);
        const matchesVideo = ch.recentVideos.some((v) =>
          v.title.toLowerCase().includes(query)
        );
        if (!matchesFolder && !matchesChannel && !matchesVideo) {
          continue;
        }
      }

      const incoming = stagedMoves[`${otherSlot}:${ch.ytChannelId}`];
      const view: WorkbenchChannelView = {
        ...ch,
        effectiveFolderName,
        stagedFromThisSlot: stagedMoves[`${slot}:${ch.ytChannelId}`],
        stagedIntoThisSlot: incoming?.toSlot === slot ? incoming : undefined,
      };

      const bucket = folderBuckets.get(effectiveFolderName) ?? [];
      bucket.push(view);
      folderBuckets.set(effectiveFolderName, bucket);
      count += 1;
    }

    const sortedFolders = Array.from(folderBuckets.entries())
      .map(([folderName, list]) => ({
        folderName,
        channels: list.sort((a, b) => a.title.localeCompare(b.title)),
      }))
      .sort((a, b) => b.channels.length - a.channels.length || a.folderName.localeCompare(b.folderName));

    return {
      folders: sortedFolders,
      totalChannels: count,
      allFolderNames: Array.from(folderSet).sort(),
    };
  }, [channels, stagedMoves, folderOverrides, searchQuery, slot]);

  return (
    <section className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/40">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-300">
          {totalChannels} channels
        </span>
      </div>

      <div className="max-h-[70vh] space-y-3 overflow-y-auto p-3.5">
        {folders.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
            {searchQuery
              ? "No folders, channels, or recent videos match your search."
              : `No subscriptions currently in Account ${slot}.`}
          </div>
        ) : (
          folders.map((folder) => (
            <CategoryFolderNode
              key={`${slot}:${folder.folderName}`}
              slot={slot}
              folderName={folder.folderName}
              channels={folder.channels}
              availableFolders={allFolderNames}
              canMoveAcrossAccounts={canMoveAcrossAccounts}
            />
          ))
        )}
      </div>
    </section>
  );
}

import { create } from "zustand";
import type { ChannelNodeDTO, Slot } from "@/lib/schemas";

export interface StagedMove {
  ytChannelId: string;
  fromSlot: Slot;
  toSlot: Slot;
  action: "MOVE" | "COPY_ONLY" | "UNSUBSCRIBE_ONLY";
}

export interface WorkbenchChannelView extends ChannelNodeDTO {
  effectiveFolderName: string;
  stagedFromThisSlot?: StagedMove;
  stagedIntoThisSlot?: StagedMove;
}

interface WorkbenchState {
  channels: Record<string, ChannelNodeDTO>;
  stagedMoves: Record<string, StagedMove>; // Keyed by `${fromSlot}:${ytChannelId}`
  folderOverrides: Record<string, string>; // Keyed by `${slot}:${ytChannelId}`
  expandedFolders: Record<string, boolean>; // Keyed by `${slot}:${folderName}`
  expandedChannels: Record<string, boolean>; // Keyed by `${slot}:${ytChannelId}`
  videoVisibleCount: Record<string, number>; // Default 3; increments by 6 up to 15
  defaultAction: "MOVE" | "COPY_ONLY" | "UNSUBSCRIBE_ONLY";
  searchQuery: string;

  setChannels: (list: ChannelNodeDTO[]) => void;
  setSearchQuery: (query: string) => void;
  setDefaultAction: (action: "MOVE" | "COPY_ONLY" | "UNSUBSCRIBE_ONLY") => void;
  toggleFolder: (slot: Slot, folderName: string) => void;
  toggleChannel: (slot: Slot, ytChannelId: string) => void;
  showMoreVideos: (slot: Slot, ytChannelId: string) => void;
  moveChannel: (
    ytChannelId: string,
    fromSlot: Slot,
    toSlot: Slot,
    action?: StagedMove["action"]
  ) => void;
  moveFolder: (
    folderName: string,
    fromSlot: Slot,
    toSlot: Slot,
    action?: "MOVE" | "COPY_ONLY"
  ) => void;
  moveChannelToFolder: (slot: Slot, ytChannelId: string, targetFolder: string) => void;
  toggleStagedMoveAction: (fromSlot: Slot, ytChannelId: string) => void;
  resetStagedChanges: () => void;
}

export function getEffectiveFolder(
  channel: ChannelNodeDTO,
  slot: Slot,
  folderOverrides: Record<string, string>
): string {
  return folderOverrides[`${slot}:${channel.ytChannelId}`] ?? channel.folderName;
}

export function isChannelCurrentlyInSlot(
  channel: ChannelNodeDTO,
  slot: Slot,
  stagedMoves: Record<string, StagedMove>
): boolean {
  const otherSlot: Slot = slot === "A" ? "B" : "A";
  const movedOut = stagedMoves[`${slot}:${channel.ytChannelId}`];
  const movedIn = stagedMoves[`${otherSlot}:${channel.ytChannelId}`];

  const nativelyOwned = slot === "A" ? channel.ownedByA : channel.ownedByB;

  if (movedOut?.action === "MOVE" || movedOut?.action === "UNSUBSCRIBE_ONLY") {
    return false;
  }
  if (movedIn?.toSlot === slot) {
    return true;
  }
  return nativelyOwned;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  channels: {},
  stagedMoves: {},
  folderOverrides: {},
  expandedFolders: {},
  expandedChannels: {},
  videoVisibleCount: {},
  defaultAction: "MOVE",
  searchQuery: "",

  setChannels: (list) => {
    const map: Record<string, ChannelNodeDTO> = {};
    for (const ch of list) {
      map[ch.ytChannelId] = ch;
    }
    set({ channels: map, stagedMoves: {}, folderOverrides: {} });
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  setDefaultAction: (defaultAction) => set({ defaultAction }),

  toggleFolder: (slot, folderName) => {
    const key = `${slot}:${folderName}`;
    set((state) => ({
      expandedFolders: {
        ...state.expandedFolders,
        [key]: !state.expandedFolders[key],
      },
    }));
  },

  toggleChannel: (slot, ytChannelId) => {
    const key = `${slot}:${ytChannelId}`;
    set((state) => ({
      expandedChannels: {
        ...state.expandedChannels,
        [key]: !state.expandedChannels[key],
      },
    }));
  },

  showMoreVideos: (slot, ytChannelId) => {
    const key = `${slot}:${ytChannelId}`;
    set((state) => {
      const current = state.videoVisibleCount[key] ?? 3;
      return {
        videoVisibleCount: {
          ...state.videoVisibleCount,
          [key]: Math.min(15, current + 6),
        },
      };
    });
  },

  moveChannel: (ytChannelId, fromSlot, toSlot, actionOverride) => {
    const state = get();
    const action = actionOverride ?? state.defaultAction;
    const destination = action === "UNSUBSCRIBE_ONLY" ? fromSlot : toSlot;
    if (fromSlot === destination && action !== "UNSUBSCRIBE_ONLY") return;

    // If this channel was staged in the reverse direction (toSlot -> fromSlot), undo that staged move first
    const reverseKey = `${destination}:${ytChannelId}`;
    if (state.stagedMoves[reverseKey]?.toSlot === fromSlot) {
      const nextMoves = { ...state.stagedMoves };
      delete nextMoves[reverseKey];
      set({ stagedMoves: nextMoves });
      return;
    }

    const ch = state.channels[ytChannelId];
    if (!ch) return;
    const nativelyOwnedByFrom = fromSlot === "A" ? ch.ownedByA : ch.ownedByB;
    if (!nativelyOwnedByFrom) return;

    const key = `${fromSlot}:${ytChannelId}`;
    set({
      stagedMoves: {
        ...state.stagedMoves,
        [key]: { ytChannelId, fromSlot, toSlot: destination, action },
      },
    });
  },

  moveFolder: (folderName, fromSlot, toSlot, actionOverride) => {
    const state = get();
    const action = actionOverride ?? state.defaultAction;
    const destination = action === "UNSUBSCRIBE_ONLY" ? fromSlot : toSlot;
    if (fromSlot === destination && action !== "UNSUBSCRIBE_ONLY") return;
    const nextMoves = { ...state.stagedMoves };

    for (const ch of Object.values(state.channels)) {
      if (!isChannelCurrentlyInSlot(ch, fromSlot, state.stagedMoves)) continue;
      const effectiveFolder = getEffectiveFolder(ch, fromSlot, state.folderOverrides);
      if (effectiveFolder !== folderName) continue;

      const reverseKey = `${destination}:${ch.ytChannelId}`;
      if (nextMoves[reverseKey]?.toSlot === fromSlot && destination !== fromSlot) {
        delete nextMoves[reverseKey];
        continue;
      }

      const nativelyOwnedByFrom = fromSlot === "A" ? ch.ownedByA : ch.ownedByB;
      if (!nativelyOwnedByFrom) continue;

      nextMoves[`${fromSlot}:${ch.ytChannelId}`] = {
        ytChannelId: ch.ytChannelId,
        fromSlot,
        toSlot: destination,
        action,
      };
    }

    set({ stagedMoves: nextMoves });
  },

  moveChannelToFolder: (slot, ytChannelId, targetFolder) => {
    const trimmed = targetFolder.trim();
    if (!trimmed) return;
    set((state) => ({
      folderOverrides: {
        ...state.folderOverrides,
        [`${slot}:${ytChannelId}`]: trimmed,
      },
      channels: {
        ...state.channels,
        [ytChannelId]: state.channels[ytChannelId]
          ? { ...state.channels[ytChannelId], folderName: trimmed }
          : state.channels[ytChannelId],
      },
    }));
    void fetch("/api/workspace/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slot, ytChannelId, folderName: trimmed }),
    }).catch(() => undefined);
  },

  toggleStagedMoveAction: (fromSlot, ytChannelId) => {
    const key = `${fromSlot}:${ytChannelId}`;
    set((state) => {
      const existing = state.stagedMoves[key];
      if (!existing) return state;
      return {
        stagedMoves: {
          ...state.stagedMoves,
          [key]: {
            ...existing,
            action: existing.action === "MOVE" ? "COPY_ONLY" : "MOVE",
          },
        },
      };
    });
  },

  resetStagedChanges: () => set({ stagedMoves: {}, folderOverrides: {} }),
}));

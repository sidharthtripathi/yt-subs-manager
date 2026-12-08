import { describe, it, expect, beforeEach } from "vitest";
import {
  useWorkbenchStore,
  isChannelCurrentlyInSlot,
  getEffectiveFolder,
} from "@/stores/workbenchStore";
import type { ChannelNodeDTO } from "@/lib/schemas";

const sampleChannels: ChannelNodeDTO[] = [
  {
    ytChannelId: "UC_TECH_1",
    title: "Fireship",
    avatarUrl: null,
    folderName: "Tech & Engineering",
    aiRationale: "Web dev & coding tutorials",
    aiConfidence: "high",
    recentVideos: Array.from({ length: 15 }, (_, i) => ({
      videoId: `v${i}`,
      title: `Video ${i}`,
      publishedAt: "2026-12-01T00:00:00Z",
      thumbnailUrl: "https://i.ytimg.com/vi/v0/mqdefault.jpg",
      url: "https://www.youtube.com/watch?v=v0",
    })),
    ownedByA: true,
    ownedByB: false,
    subIdA: "sub_1",
  },
  {
    ytChannelId: "UC_TECH_2",
    title: "Theo",
    avatarUrl: null,
    folderName: "Tech & Engineering",
    aiRationale: "TypeScript & React",
    aiConfidence: "high",
    recentVideos: [],
    ownedByA: true,
    ownedByB: false,
    subIdA: "sub_2",
  },
  {
    ytChannelId: "UC_NEWS_1",
    title: "TLDR News",
    avatarUrl: null,
    folderName: "News & Politics",
    aiRationale: "Daily geopolitics",
    aiConfidence: "high",
    recentVideos: [],
    ownedByA: true,
    ownedByB: false,
    subIdA: "sub_3",
  },
];

describe("WorkbenchStore", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      channels: {},
      stagedMoves: {},
      folderOverrides: {},
      expandedFolders: {},
      expandedChannels: {},
      videoVisibleCount: {},
      defaultAction: "MOVE",
      searchQuery: "",
    });
    useWorkbenchStore.getState().setChannels(sampleChannels);
  });

  it("moves an entire folder A -> B and resets cleanly", () => {
    const store = useWorkbenchStore.getState();
    store.moveFolder("Tech & Engineering", "A", "B");

    const updated = useWorkbenchStore.getState();
    expect(Object.keys(updated.stagedMoves)).toHaveLength(2);
    expect(isChannelCurrentlyInSlot(sampleChannels[0], "A", updated.stagedMoves)).toBe(false);
    expect(isChannelCurrentlyInSlot(sampleChannels[0], "B", updated.stagedMoves)).toBe(true);
    expect(isChannelCurrentlyInSlot(sampleChannels[2], "A", updated.stagedMoves)).toBe(true);

    updated.resetStagedChanges();
    const afterReset = useWorkbenchStore.getState();
    expect(Object.keys(afterReset.stagedMoves)).toHaveLength(0);
    expect(isChannelCurrentlyInSlot(sampleChannels[0], "A", afterReset.stagedMoves)).toBe(true);
  });

  it("increments visible videos by 6 up to 15 from default 3", () => {
    const store = useWorkbenchStore.getState();
    expect(store.videoVisibleCount["A:UC_TECH_1"]).toBeUndefined(); // UI defaults to 3

    store.showMoreVideos("A", "UC_TECH_1");
    expect(useWorkbenchStore.getState().videoVisibleCount["A:UC_TECH_1"]).toBe(9);

    store.showMoreVideos("A", "UC_TECH_1");
    expect(useWorkbenchStore.getState().videoVisibleCount["A:UC_TECH_1"]).toBe(15);

    store.showMoreVideos("A", "UC_TECH_1");
    expect(useWorkbenchStore.getState().videoVisibleCount["A:UC_TECH_1"]).toBe(15);
  });

  it("supports reassigning a channel to another folder before syncing", () => {
    useWorkbenchStore.getState().moveChannelToFolder("A", "UC_TECH_1", "AI & Software");
    const folder = getEffectiveFolder(
      sampleChannels[0],
      "A",
      useWorkbenchStore.getState().folderOverrides
    );
    expect(folder).toBe("AI & Software");
  });
});

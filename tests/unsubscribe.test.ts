import { expect, it } from "vitest";
import { isChannelCurrentlyInSlot, useWorkbenchStore } from "@/stores/workbenchStore";

it.each([false, true])("stages a removal only on A and supports undo (owned by B: %s)", (ownedByB) => {
  const channel = {
    ytChannelId: "abc", title: "Example", avatarUrl: null, folderName: "Test",
    aiRationale: null, aiConfidence: null, recentVideos: [], ownedByA: true, ownedByB,
  };
  const { setChannels, moveChannel, setDefaultAction } = useWorkbenchStore.getState();
  setChannels([channel]);
  setDefaultAction("MOVE");
  moveChannel("abc", "A", "A", "UNSUBSCRIBE_ONLY");
  const { stagedMoves, defaultAction } = useWorkbenchStore.getState();
  expect(defaultAction).toBe("MOVE");
  expect(stagedMoves["A:abc"].action).toBe("UNSUBSCRIBE_ONLY");
  expect(isChannelCurrentlyInSlot(channel, "A", stagedMoves)).toBe(false);
  expect(isChannelCurrentlyInSlot(channel, "B", stagedMoves)).toBe(ownedByB);
  moveChannel("abc", "A", "A", "UNSUBSCRIBE_ONLY");
  expect(useWorkbenchStore.getState().stagedMoves).toEqual({});
});

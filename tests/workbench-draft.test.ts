import { it, expect } from "vitest";
import { serializeDraft, restoreDraft } from "@/components/workbench/workbenchDraft";
import type { StagedMove } from "@/stores/workbenchStore";

it("restores pending changes only for matching source subscriptions", () => {
  const channels = { abc: {
    ytChannelId: "abc", title: "Test", avatarUrl: null, folderName: "Test", aiRationale: null,
    aiConfidence: null, recentVideos: [], ownedByA: true, ownedByB: true, subIdA: "a", subIdB: "b",
  } };
  const moves: Record<string, StagedMove> = {
    "A:abc": { ytChannelId: "abc", fromSlot: "A", toSlot: "A", action: "UNSUBSCRIBE_ONLY" },
    "B:abc": { ytChannelId: "abc", fromSlot: "B", toSlot: "B", action: "UNSUBSCRIBE_ONLY" },
  };
  const raw = serializeDraft(moves, channels);
  expect(restoreDraft(raw, channels)).toEqual(moves);
  expect(restoreDraft(raw, {})).toEqual({});
  channels.abc.subIdB = "different";
  expect(restoreDraft(raw, channels)).toEqual({ "A:abc": moves["A:abc"] });
});

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkbenchStore } from "@/stores/workbenchStore";
import type { ChannelNodeDTO } from "@/lib/schemas";
import { restoreDraft, serializeDraft } from "./workbenchDraft";

export function useWorkbenchDraft() {
  const key = useRef<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useCallback(() => {
    if (!key.current) return;
    const { stagedMoves, channels } = useWorkbenchStore.getState();
    try {
      if (Object.keys(stagedMoves).length) {
        sessionStorage.setItem(key.current, serializeDraft(stagedMoves, channels));
      } else {
        sessionStorage.removeItem(key.current);
      }
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, []);

  useEffect(() => useWorkbenchStore.subscribe((state, previous) => {
    if (state.stagedMoves !== previous.stagedMoves) save();
  }), [save]);

  const loadChannels = useCallback((list: ChannelNodeDTO[], workspaceKey?: string) => {
    const state = useWorkbenchStore.getState();
    const channels = Object.fromEntries(list.map((channel) => [channel.ytChannelId, channel]));
    const nextKey = workspaceKey ?? key.current;
    if (!nextKey) return;
    const sameWorkspace = !key.current || key.current === nextKey;
    let stagedMoves = sameWorkspace ? state.stagedMoves : {};
    try {
      // Prefer live choices on Fast Refresh, before the first storage write.
      const raw = Object.keys(stagedMoves).length
        ? serializeDraft(stagedMoves, state.channels)
        : sessionStorage.getItem(nextKey);
      if (raw) stagedMoves = restoreDraft(raw, channels);
    } catch {
      setSaved(false);
    }
    key.current = nextKey;
    useWorkbenchStore.setState({ channels, stagedMoves, folderOverrides: {} });
    save();
  }, [save]);

  const clearDraft = useCallback(() => {
    useWorkbenchStore.getState().resetStagedChanges();
    key.current = null;
  }, []);

  return { saved, loadChannels, clearDraft };
}

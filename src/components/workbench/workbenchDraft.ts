import { z } from "zod";
import { MigrationMoveSchema, type ChannelNodeDTO } from "@/lib/schemas";
import type { StagedMove } from "@/stores/workbenchStore";

type Moves = Record<string, StagedMove>;
type Channels = Record<string, ChannelNodeDTO>;

function sourceId(move: StagedMove, channels: Channels) {
  const channel = channels[move.ytChannelId];
  return move.fromSlot === "A" ? channel?.subIdA : channel?.subIdB;
}

export function serializeDraft(moves: Moves, channels: Channels) {
  return JSON.stringify(Object.values(moves).map((move) => ({
    ...move, subscriptionId: sourceId(move, channels),
  })));
}

export function restoreDraft(raw: string, channels: Channels): Moves {
  const rows = MigrationMoveSchema.extend({ subscriptionId: z.string().min(1) })
    .array().parse(JSON.parse(raw));
  const moves: Moves = {};
  for (const { subscriptionId, ...move } of rows) {
    if (sourceId(move, channels) !== subscriptionId) continue;
    moves[`${move.fromSlot}:${move.ytChannelId}`] = move;
  }
  return moves;
}

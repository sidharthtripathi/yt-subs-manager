import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { SlotSchema } from "@/lib/schemas";
import { handleApiError } from "@/server/middleware/apiError";

const BodySchema = z.object({
  slot: SlotSchema,
  ytChannelId: z.string().min(1).optional(),
  fromFolder: z.string().min(1).optional(),
  folderName: z.string().min(1).max(80),
});

export async function POST(req: NextRequest) {
  try {
    const workspace = await requireWorkspaceSession();
    const body = BodySchema.parse(await req.json());
    const folderName = body.folderName.trim();
    const where = {
      workspaceId: workspace.id,
      slot: body.slot,
      ...(body.ytChannelId ? { ytChannelId: body.ytChannelId } : {}),
      ...(body.fromFolder ? { folderName: body.fromFolder } : {}),
    };
    await prisma.workspaceSubscription.updateMany({
      where,
      data: { manualCategory: folderName, folderName },
    });
    return NextResponse.json({ ok: true, folderName });
  } catch (err) {
    return handleApiError(err);
  }
}

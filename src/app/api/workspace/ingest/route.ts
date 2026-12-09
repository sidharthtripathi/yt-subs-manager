import { NextRequest, NextResponse } from "next/server";
import { IngestRequestSchema } from "@/lib/schemas";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { enqueueIngest } from "@/server/queue/queues";
import { prisma } from "@/server/db/prisma";
import { ValidationError } from "@/lib/errors";
import { handleApiError } from "@/server/middleware/apiError";

export async function POST(req: NextRequest) {
  try {
    const workspace = await requireWorkspaceSession();
    const rawBody = await req.json().catch(() => ({}));
    const { forceRefresh } = IngestRequestSchema.parse(rawBody);

    const connectedCount = await prisma.accountConnection.count({
      where: { workspaceId: workspace.id, status: "CONNECTED" },
    });
    if (connectedCount === 0) {
      throw new ValidationError("Connect at least one initialized YouTube account first.");
    }

    const ingestJob = await prisma.ingestJob.create({
      data: {
        workspaceId: workspace.id,
        kind: "RAW",
        phase: "SUBSCRIPTIONS",
        status: "QUEUED",
        forceRefresh,
        message: "Queued",
      },
    });
    const bossJobId = await enqueueIngest({ ingestJobId: ingestJob.id, workspaceId: workspace.id });
    if (bossJobId) {
      await prisma.ingestJob.update({ where: { id: ingestJob.id }, data: { bossJobId } });
    }
    return NextResponse.json({ jobId: ingestJob.id }, { status: 202 });
  } catch (err) {
    return handleApiError(err);
  }
}

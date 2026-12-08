import { NextRequest, NextResponse } from "next/server";
import { IngestRequestSchema } from "@/lib/schemas";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { getIngestQueue } from "@/server/queue/queues";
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

    const job = await getIngestQueue().add(
      "ingest-workspace",
      { workspaceId: workspace.id, forceRefresh },
      { removeOnComplete: 50, removeOnFail: 50 }
    );

    return NextResponse.json({ jobId: String(job.id) }, { status: 202 });
  } catch (err) {
    return handleApiError(err);
  }
}

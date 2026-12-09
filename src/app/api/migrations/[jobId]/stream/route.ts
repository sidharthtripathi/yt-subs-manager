import { NextRequest } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { prisma } from "@/server/db/prisma";
import { handleApiError } from "@/server/middleware/apiError";
import { migrationTerminal, sseResponse } from "@/server/realtime/sse";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId: workspace.id },
    });
    if (!job) {
      return new Response(JSON.stringify({ error: "Migration job not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    return sseResponse(
      req,
      {
        jobId: job.id,
        status: job.status,
        totalItems: job.totalItems,
        completedItems: job.completedItems,
        failedItems: job.failedItems,
        pauseReason: job.pauseReason,
        resumeAfter: job.resumeAfter?.toISOString() ?? null,
      },
      (payload) => payload.jobId === jobId,
      migrationTerminal
    );
  } catch (err) {
    return handleApiError(err);
  }
}

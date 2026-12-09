import { NextRequest } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { prisma } from "@/server/db/prisma";
import { handleApiError } from "@/server/middleware/apiError";
import { ingestTerminal, sseResponse } from "@/server/realtime/sse";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const job = await prisma.ingestJob.findFirst({ where: { id: jobId, workspaceId: workspace.id } });
    const initial = job
      ? {
          jobId: job.id,
          phase: job.status === "COMPLETED" ? "COMPLETED" : job.status === "FAILED" ? "ERROR" : "SUBSCRIPTIONS",
          message: job.message ?? "Working...",
          totalChannels: job.totalChannels,
          processedChannels: job.processedChannels,
          folderCount: job.folderCount ?? undefined,
          degradedReasons: Array.isArray(job.degradedReasons) ? job.degradedReasons : [],
        }
      : { jobId, phase: "SUBSCRIPTIONS", message: "Queued for ingestion..." };

    return sseResponse(
      req,
      initial,
      (payload) => payload.jobId === jobId,
      ingestTerminal
    );
  } catch (err) {
    return handleApiError(err);
  }
}

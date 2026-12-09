import { NextRequest, NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { prisma } from "@/server/db/prisma";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const job = await prisma.ingestJob.findFirst({ where: { id: jobId, workspaceId: workspace.id } });
    if (!job) {
      return NextResponse.json({
        jobId,
        phase: "SUBSCRIPTIONS",
        message: "Queued for ingestion...",
      });
    }
    return NextResponse.json({
      jobId: job.id,
      phase: job.status === "COMPLETED" ? "COMPLETED" : job.status === "FAILED" ? "ERROR" : job.phase === "RSS" ? "RSS" : job.phase === "AI" ? "AI_PASS_1" : "SUBSCRIPTIONS",
      message: job.message ?? "Working...",
      totalChannels: job.totalChannels,
      processedChannels: job.processedChannels,
      folderCount: job.folderCount ?? undefined,
      degradedReasons: job.degradedReasons,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

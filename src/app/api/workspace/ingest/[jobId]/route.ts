import { NextRequest, NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { getRedis } from "@/server/queue/redis";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    await requireWorkspaceSession();
    const { jobId } = await context.params;
    const raw = await getRedis().get(`ingest_state:${jobId}`);
    if (!raw) {
      return NextResponse.json({
        jobId,
        phase: "SUBSCRIPTIONS",
        message: "Queued for ingestion...",
      });
    }
    return NextResponse.json(JSON.parse(raw));
  } catch (err) {
    return handleApiError(err);
  }
}

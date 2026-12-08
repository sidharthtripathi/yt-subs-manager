import { NextRequest, NextResponse } from "next/server";
import { MigrationCommandSchema } from "@/lib/schemas";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { prisma } from "@/server/db/prisma";
import { migrationService } from "@/server/services/migration.service";
import { ValidationError } from "@/lib/errors";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;

    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId: workspace.id },
      include: {
        items: {
          orderBy: { id: "asc" },
          select: {
            id: true,
            ytChannelId: true,
            channelTitle: true,
            sourceSlot: true,
            targetSlot: true,
            action: true,
            status: true,
            lastError: true,
          },
        },
      },
    });

    if (!job) {
      throw new ValidationError("Migration job not found.");
    }

    return NextResponse.json(job);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const body = await req.json();
    const { command } = MigrationCommandSchema.parse(body);

    const updated =
      command === "RESUME"
        ? await migrationService.resumeJob(workspace.id, jobId)
        : await migrationService.cancelJob(workspace.id, jobId);

    return NextResponse.json(updated);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;
    const updated = await migrationService.cancelJob(workspace.id, jobId);
    return NextResponse.json(updated);
  } catch (err) {
    return handleApiError(err);
  }
}

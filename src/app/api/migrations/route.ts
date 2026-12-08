import { NextRequest, NextResponse } from "next/server";
import { CreateMigrationRequestSchema } from "@/lib/schemas";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { migrationService } from "@/server/services/migration.service";
import { handleApiError } from "@/server/middleware/apiError";

export async function POST(req: NextRequest) {
  try {
    const workspace = await requireWorkspaceSession();
    const body = await req.json();
    const { moves } = CreateMigrationRequestSchema.parse(body);

    const { job, estimatedDays } = await migrationService.createMigrationJob(workspace.id, moves);

    return NextResponse.json(
      {
        jobId: job.id,
        totalItems: job.totalItems,
        estimatedDays,
      },
      { status: 202 }
    );
  } catch (err) {
    return handleApiError(err);
  }
}

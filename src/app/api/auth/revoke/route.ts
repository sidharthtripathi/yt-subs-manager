import { NextRequest, NextResponse } from "next/server";
import { RevokeRequestSchema } from "@/lib/schemas";
import {
  WORKSPACE_COOKIE_NAME,
  requireWorkspaceSession,
} from "@/server/middleware/workspaceSession";
import { cleanupService } from "@/server/services/cleanup.service";
import { handleApiError } from "@/server/middleware/apiError";

export async function POST(req: NextRequest) {
  try {
    const workspace = await requireWorkspaceSession();
    const body = await req.json();
    const { slot } = RevokeRequestSchema.parse(body);

    if (slot === "ALL") {
      await cleanupService.revokeAndWipeWorkspace(workspace.id);
      const response = NextResponse.json({ revoked: true, wipedWorkspace: true });
      response.cookies.delete(WORKSPACE_COOKIE_NAME);
      return response;
    }

    await cleanupService.revokeSlot(workspace.id, slot);
    return NextResponse.json({ revoked: true, slot });
  } catch (err) {
    return handleApiError(err);
  }
}

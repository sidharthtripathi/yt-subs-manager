import { NextRequest, NextResponse } from "next/server";
import { SlotSchema } from "@/lib/schemas";
import {
  WORKSPACE_COOKIE_NAME,
  buildSessionCookieOptions,
  getOrCreateWorkspaceSession,
} from "@/server/middleware/workspaceSession";
import { oauthService } from "@/server/services/oauth.service";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(req: NextRequest) {
  try {
    const slotParam = req.nextUrl.searchParams.get("slot");
    const slot = SlotSchema.parse(slotParam);

    const { workspace, cookieValue, isNew } = await getOrCreateWorkspaceSession();
    const authUrl = await oauthService.createAuthorizationUrl(workspace.id, slot);

    const response = NextResponse.redirect(authUrl);
    if (isNew) {
      response.cookies.set(WORKSPACE_COOKIE_NAME, cookieValue, buildSessionCookieOptions());
    }
    return response;
  } catch (err) {
    return handleApiError(err);
  }
}

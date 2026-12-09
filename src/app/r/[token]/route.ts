import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import {
  WORKSPACE_COOKIE_NAME,
  buildSessionCookieOptions,
  hashSessionToken,
  signSessionCookie,
} from "@/server/middleware/workspaceSession";
import { getEnv } from "@/lib/env";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  const magicTokenHash = hashSessionToken(token);
  const workspace = await prisma.workspace.findUnique({ where: { magicTokenHash } });
  const appUrl = getEnv().APP_URL;
  if (!workspace) {
    return NextResponse.redirect(`${appUrl}/workbench?error=resume_expired`);
  }
  await prisma.workspace.update({
    where: { id: workspace.id },
    data: { lastActiveAt: new Date() },
  });
  const response = NextResponse.redirect(`${appUrl}/workbench`);
  response.cookies.set(WORKSPACE_COOKIE_NAME, signSessionCookie(token), buildSessionCookieOptions());
  return response;
}

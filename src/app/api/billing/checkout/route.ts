import { NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { createCheckout } from "@/server/services/billing.service";
import { getEnv } from "@/lib/env";
import { ValidationError } from "@/lib/errors";
import { handleApiError } from "@/server/middleware/apiError";

export async function POST() {
  if (!getEnv().BILLING_ENABLED) return new NextResponse(null, { status: 404 });
  try {
    if (getEnv().AUTH_MODE === "byok") {
      throw new ValidationError("This server is in BYOK mode and does not sell Migration Passes.");
    }
    const workspace = await requireWorkspaceSession();
    const checkout = await createCheckout(workspace.id);
    return NextResponse.json(checkout);
  } catch (err) {
    return handleApiError(err);
  }
}

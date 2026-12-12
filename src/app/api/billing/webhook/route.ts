import { getEnv } from "@/lib/env";
import { NextRequest, NextResponse } from "next/server";
import { grantMigrationPass, verifyGenericWebhook, verifyStripeWebhook } from "@/server/services/billing.service";
import { enqueueNotify } from "@/server/queue/queues";

export async function POST(req: NextRequest) {
  if (!getEnv().BILLING_ENABLED) return new NextResponse(null, { status: 404 });
  const raw = await req.text();
  const generic = verifyGenericWebhook(raw, req.headers.get("x-subsplit-signature"));
  const stripe = verifyStripeWebhook(raw, req.headers.get("stripe-signature"));
  if (!generic && !stripe) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  let workspaceId: string | null = null;
  try {
    const payload = JSON.parse(raw) as {
      workspaceId?: string;
      type?: string;
      data?: { object?: { client_reference_id?: string; metadata?: { workspaceId?: string } } };
    };
    if (payload.type === "checkout.session.completed") {
      workspaceId =
        payload.data?.object?.metadata?.workspaceId ??
        payload.data?.object?.client_reference_id ??
        null;
    } else if (payload.workspaceId && (payload.type === "migration_pass" || payload.type === undefined)) {
      workspaceId = payload.workspaceId;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!workspaceId) {
    return NextResponse.json({ ignored: true });
  }
  await grantMigrationPass(workspaceId);
  await enqueueNotify({ workspaceId, kind: "PAYMENT_RECEIPT" }).catch(() => undefined);
  return NextResponse.json({ ok: true });
}

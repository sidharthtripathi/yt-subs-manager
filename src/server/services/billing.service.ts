import crypto from "node:crypto";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";

export async function grantMigrationPass(workspaceId: string): Promise<void> {
  const existing = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { passExpiresAt: true },
  });
  if (!existing) return;
  const start =
    existing.passExpiresAt && existing.passExpiresAt.getTime() > Date.now()
      ? existing.passExpiresAt
      : new Date();
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: {
      plan: "PASS",
      passExpiresAt: new Date(start.getTime() + 30 * 24 * 60 * 60 * 1000),
    },
  });
}

export async function createCheckout(workspaceId: string): Promise<{ url: string }> {
  const env = getEnv();
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) {
    throw new Error("Stripe is not configured on this server.");
  }
  const body = new URLSearchParams({
    mode: "payment",
    "line_items[0][price]": env.STRIPE_PRICE_ID,
    "line_items[0][quantity]": "1",
    success_url: `${env.APP_URL}/workbench?pass=success`,
    cancel_url: `${env.APP_URL}/workbench?pass=cancelled`,
    client_reference_id: workspaceId,
    "metadata[workspaceId]": workspaceId,
  });
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`Stripe checkout failed (${res.status})`);
  }
  const data = (await res.json()) as { url?: string };
  if (!data.url) throw new Error("Stripe did not return a checkout URL.");
  return { url: data.url };
}

export function verifyGenericWebhook(rawBody: string, signature: string | null): boolean {
  const secret = getEnv().BILLING_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyStripeWebhook(rawBody: string, header: string | null): boolean {
  const secret = getEnv().STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => {
    const [k, v] = part.split("=");
    return [k, v];
  }));
  if (!parts.t || !parts.v1) return false;
  const signed = crypto.createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const age = Math.abs(Date.now() / 1000 - Number(parts.t));
  if (!Number.isFinite(age) || age > 300) return false;
  const a = Buffer.from(signed);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

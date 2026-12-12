import { NextResponse } from "next/server";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { enqueueAiCategorize } from "@/server/queue/queues";
import { EntitlementError, ValidationError } from "@/lib/errors";
import { handleApiError } from "@/server/middleware/apiError";

export async function POST() {
  try {
    const workspace = await requireWorkspaceSession();
    const env = getEnv();
    const accounts = await prisma.accountConnection.findMany({
      where: { workspaceId: workspace.id, status: "CONNECTED" },
    });
    if (accounts.length === 0) {
      throw new ValidationError("Connect a YouTube account before organizing.");
    }

    if (env.BILLING_ENABLED) {
      const passActive =
        workspace.plan === "PASS" &&
        workspace.passExpiresAt &&
        workspace.passExpiresAt.getTime() > Date.now();
      const unlimited = env.AUTH_MODE === "byok" || workspace.plan === "BYOK" || passActive;
      if (!unlimited) {
        const blocked = accounts.find((account) =>
          account.slot === "A" ? workspace.aiOrganizeCountA >= 1 : workspace.aiOrganizeCountB >= 1
        );
        if (blocked) {
          throw new EntitlementError(
            `The free tier includes one Auto-Organize pass for Account ${blocked.slot}. A Migration Pass unlocks unlimited re-organization.`
          );
        }
      }

      const data: { aiOrganizeCountA?: { increment: number }; aiOrganizeCountB?: { increment: number } } = {};
      if (accounts.some((account) => account.slot === "A")) data.aiOrganizeCountA = { increment: 1 };
      if (accounts.some((account) => account.slot === "B")) data.aiOrganizeCountB = { increment: 1 };
      await prisma.workspace.update({ where: { id: workspace.id }, data });
    }

    const ingestJob = await prisma.ingestJob.create({
      data: {
        workspaceId: workspace.id,
        kind: "AI",
        phase: "RSS",
        status: "QUEUED",
        message: "Queued Auto-Organize",
      },
    });
    const bossJobId = await enqueueAiCategorize({
      ingestJobId: ingestJob.id,
      workspaceId: workspace.id,
    });
    if (bossJobId) {
      await prisma.ingestJob.update({ where: { id: ingestJob.id }, data: { bossJobId } });
    }
    return NextResponse.json({ jobId: ingestJob.id }, { status: 202 });
  } catch (err) {
    return handleApiError(err);
  }
}

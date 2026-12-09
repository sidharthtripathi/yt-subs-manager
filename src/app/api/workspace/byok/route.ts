import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { cryptoService } from "@/server/services/crypto.service";
import { ValidationError } from "@/lib/errors";
import { handleApiError } from "@/server/middleware/apiError";

const BodySchema = z.object({
  clientId: z.string().min(8),
  clientSecret: z.string().min(8),
});

export async function PUT(req: NextRequest) {
  try {
    if (getEnv().AUTH_MODE !== "byok") {
      throw new ValidationError("BYOK credentials are only accepted when AUTH_MODE=byok.");
    }
    const workspace = await requireWorkspaceSession();
    const body = BodySchema.parse(await req.json());
    await prisma.workspace.update({
      where: { id: workspace.id },
      data: {
        plan: "BYOK",
        byokClientIdEncrypted: cryptoService.encrypt(body.clientId.trim()),
        byokClientSecretEncrypted: cryptoService.encrypt(body.clientSecret.trim()),
      },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}

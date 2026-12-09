import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { cryptoService } from "@/server/services/crypto.service";
import { handleApiError } from "@/server/middleware/apiError";

const BodySchema = z.object({
  email: z.string().email().nullable(),
});

export async function PUT(req: NextRequest) {
  try {
    const workspace = await requireWorkspaceSession();
    const { email } = BodySchema.parse(await req.json());
    await prisma.workspace.update({
      where: { id: workspace.id },
      data: {
        notificationEmailEncrypted: email ? cryptoService.encrypt(email.trim()) : null,
      },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}

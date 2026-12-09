import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";
import { cryptoService } from "@/server/services/crypto.service";
import type { NotifyPayload } from "@/server/queue/queues";

export async function sendWorkspaceNotification(payload: NotifyPayload): Promise<void> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: payload.workspaceId },
    select: { notificationEmailEncrypted: true },
  });
  if (!workspace?.notificationEmailEncrypted) return;

  const env = getEnv();
  if (!env.RESEND_API_KEY || !env.NOTIFY_FROM_EMAIL) {
    console.info(`[notify] ${payload.kind} for workspace ${payload.workspaceId} (email stored, no sender configured)`);
    return;
  }

  const to = cryptoService.decrypt(workspace.notificationEmailEncrypted);
  const subject =
    payload.kind === "COMPLETED"
      ? "SubSplit migration finished"
      : payload.kind === "AUTH_EXPIRED"
        ? "SubSplit needs you to reconnect"
        : "SubSplit Migration Pass receipt";
  const text =
    payload.kind === "COMPLETED"
      ? "Your SubSplit migration finished. Open your resume link to download the receipt. This inbox copy is deleted with the workspace."
      : payload.kind === "AUTH_EXPIRED"
        ? "Google revoked access mid-migration. Reconnect the same YouTube channel from your resume link and SubSplit will continue."
        : "Your SubSplit Migration Pass is active for 30 days on this workspace.";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.NOTIFY_FROM_EMAIL,
      to,
      subject,
      text,
    }),
  });
  if (!res.ok && res.status >= 500) {
    throw new Error(`Notification provider returned ${res.status}`);
  }
}

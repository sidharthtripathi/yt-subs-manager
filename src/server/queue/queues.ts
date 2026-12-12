import { getEnv } from "@/lib/env";
import { prisma } from "@/server/db/prisma";
import { getBoss, QUEUES } from "@/server/queue/boss";

export { QUEUES };

export interface IngestQueuePayload {
  ingestJobId: string;
  workspaceId: string;
}

export interface MigrationQueuePayload {
  jobId: string;
  workspaceId: string;
  manual?: boolean;
}

export interface NotifyPayload {
  workspaceId: string;
  kind: "COMPLETED" | "AUTH_EXPIRED" | "PAYMENT_RECEIPT";
}

export async function enqueueIngest(payload: IngestQueuePayload): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(QUEUES.ingest, payload, {
    singletonKey: `ingest-${payload.workspaceId}`,
    retryLimit: 2,
  });
}

export async function enqueueAiCategorize(payload: IngestQueuePayload): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(QUEUES.aiCategorize, payload, {
    singletonKey: `ai-${payload.workspaceId}`,
    retryLimit: 1,
  });
}

export async function enqueueMigration(
  payload: MigrationQueuePayload,
  options: { singletonKey: string; startAfter?: Date; priority?: number }
): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(QUEUES.migration, payload, {
    singletonKey: options.singletonKey,
    startAfter: options.startAfter,
    priority: options.priority ?? 0,
    retryLimit: 0,
  });
}

export async function migrationPriority(workspaceId: string): Promise<number> {
  if (!getEnv().BILLING_ENABLED) return 0;
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { plan: true, passExpiresAt: true },
  });
  if (!workspace) return 0;
  if (getEnv().AUTH_MODE === "byok" || workspace.plan === "BYOK") return 5;
  if (
    workspace.plan === "PASS" &&
    workspace.passExpiresAt &&
    workspace.passExpiresAt.getTime() > Date.now()
  ) {
    return 10;
  }
  return 0;
}

export async function enqueueNotify(payload: NotifyPayload): Promise<void> {
  const boss = await getBoss();
  await boss.send(QUEUES.notify, payload, { retryLimit: 3 });
}

export async function enqueueTokenRevoke(token: string): Promise<void> {
  const boss = await getBoss();
  await boss.send(QUEUES.revoke, { token }, { retryLimit: 3, retryDelay: 30 });
}

export async function cancelBossJob(queue: string, jobId: string | null | undefined): Promise<void> {
  if (!jobId) return;
  const boss = await getBoss();
  await boss.cancel(queue, jobId);
}

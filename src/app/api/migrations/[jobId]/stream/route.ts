import { NextRequest } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { prisma } from "@/server/db/prisma";
import { createRedisConnection } from "@/server/queue/redis";
import { migrationChannelKey } from "@/server/queue/queues";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    const workspace = await requireWorkspaceSession();
    const { jobId } = await context.params;

    const job = await prisma.migrationJob.findFirst({
      where: { id: jobId, workspaceId: workspace.id },
    });

    if (!job) {
      return new Response(JSON.stringify({ error: "Migration job not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const channel = migrationChannelKey(jobId);
    const subscriber = createRedisConnection();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const send = (data: string) => {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        };

        send(
          JSON.stringify({
            jobId: job.id,
            status: job.status,
            totalItems: job.totalItems,
            completedItems: job.completedItems,
            failedItems: job.failedItems,
            pauseReason: job.pauseReason,
            resumeAfter: job.resumeAfter?.toISOString() ?? null,
          })
        );

        if (job.status === "COMPLETED" || job.status === "CANCELLED") {
          await subscriber.quit();
          controller.close();
          return;
        }

        await subscriber.subscribe(channel);

        let closed = false;
        const cleanup = async () => {
          if (closed) return;
          closed = true;
          subscriber.off("message", onMessage);
          await subscriber.unsubscribe(channel).catch(() => undefined);
          await subscriber.quit().catch(() => undefined);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        const onMessage = (_ch: string, message: string) => {
          send(message);
          try {
            const parsed = JSON.parse(message) as { status?: string };
            if (
              parsed.status === "COMPLETED" ||
              parsed.status === "CANCELLED" ||
              parsed.status === "PAUSED_RATE_LIMIT" ||
              parsed.status === "PAUSED_QUOTA"
            ) {
              void cleanup();
            }
          } catch {
            // ignore
          }
        };

        subscriber.on("message", onMessage);
        req.signal.addEventListener("abort", () => {
          void cleanup();
        });
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}

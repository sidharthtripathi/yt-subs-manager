import { NextRequest } from "next/server";
import { requireWorkspaceSession } from "@/server/middleware/workspaceSession";
import { createRedisConnection, getRedis } from "@/server/queue/redis";
import { ingestChannelKey } from "@/server/queue/queues";
import { handleApiError } from "@/server/middleware/apiError";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  try {
    await requireWorkspaceSession();
    const { jobId } = await context.params;
    const channel = ingestChannelKey(jobId);

    const subscriber = createRedisConnection();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const send = (data: string) => {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        };

        const latest = await getRedis().get(`ingest_state:${jobId}`);
        if (latest) {
          send(latest);
          const parsed = JSON.parse(latest) as { phase?: string };
          if (parsed.phase === "COMPLETED" || parsed.phase === "ERROR") {
            await subscriber.quit();
            controller.close();
            return;
          }
        }

        await subscriber.subscribe(channel);

        const onMessage = (_ch: string, message: string) => {
          send(message);
          try {
            const parsed = JSON.parse(message) as { phase?: string };
            if (parsed.phase === "COMPLETED" || parsed.phase === "ERROR") {
              void cleanup();
            }
          } catch {
            // ignore malformed JSON
          }
        };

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

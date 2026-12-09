import { onJobEvent } from "@/server/realtime/job-events";

const TERMINAL_MIGRATION = new Set(["COMPLETED", "CANCELLED", "FAILED", "PAUSED_QUOTA", "PAUSED_AUTH"]);
const TERMINAL_INGEST = new Set(["COMPLETED", "ERROR"]);

export function sseResponse(
  req: Request,
  initial: unknown,
  match: (payload: Record<string, unknown>) => boolean,
  isTerminal: (payload: Record<string, unknown>) => boolean
): Response {
  const encoder = new TextEncoder();
  let cleanup: () => void = () => undefined;

  const stream = new ReadableStream({
    start(controller) {
      const send = (data: string) => {
        controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      };
      send(JSON.stringify(initial));
      const initialRecord = initial as Record<string, unknown>;
      if (isTerminal(initialRecord)) {
        controller.close();
        return;
      }

      const unsubscribe = onJobEvent((raw) => {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (!match(parsed)) return;
          send(raw);
          if (isTerminal(parsed)) cleanup();
        } catch {
          // ignore malformed payloads
        }
      });

      const keepalive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: keepalive\n\n`));
        } catch {
          cleanup();
        }
      }, 15_000);

      let closed = false;
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepalive);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      req.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export function migrationTerminal(payload: Record<string, unknown>): boolean {
  return typeof payload.status === "string" && TERMINAL_MIGRATION.has(payload.status);
}

export function ingestTerminal(payload: Record<string, unknown>): boolean {
  return typeof payload.phase === "string" && TERMINAL_INGEST.has(payload.phase);
}

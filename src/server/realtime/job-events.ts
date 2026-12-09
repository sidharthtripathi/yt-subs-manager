import pg from "pg";
import { prisma } from "@/server/db/prisma";
import { getEnv } from "@/lib/env";

type Handler = (payload: string) => void;

const handlers = new Set<Handler>();
let listenPromise: Promise<void> | null = null;

async function ensureListener(): Promise<void> {
  if (listenPromise) return listenPromise;
  listenPromise = (async () => {
    const client = new pg.Client({ connectionString: getEnv().DATABASE_URL });
    await client.connect();
    await client.query("LISTEN job_events");
    client.on("notification", (msg) => {
      if (!msg.payload) return;
      for (const handler of handlers) {
        try {
          handler(msg.payload);
        } catch {
          // one subscriber must not break the fan-out
        }
      }
    });
    client.on("error", (err) => {
      console.error("[job_events] listener error", err);
      listenPromise = null;
    });
  })();
  return listenPromise;
}

export function onJobEvent(handler: Handler): () => void {
  handlers.add(handler);
  void ensureListener().catch((err) => {
    console.error("[job_events] failed to LISTEN", err);
  });
  return () => {
    handlers.delete(handler);
  };
}

export async function publishJobEvent(payload: unknown): Promise<void> {
  const body = JSON.stringify(payload);
  await prisma.$executeRaw`SELECT pg_notify('job_events', ${body})`;
}

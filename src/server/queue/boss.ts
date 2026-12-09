import { PgBoss } from "pg-boss";
import { getEnv } from "@/lib/env";

export const QUEUES = {
  ingest: "ingest",
  aiCategorize: "ai-categorize",
  migration: "migration",
  notify: "notify",
  sweeper: "sweeper",
  revoke: "revoke-token",
} as const;

const globalForBoss = globalThis as unknown as { pgBoss?: PgBoss; pgBossStart?: Promise<PgBoss> };

export async function getBoss(): Promise<PgBoss> {
  if (globalForBoss.pgBoss) return globalForBoss.pgBoss;
  if (!globalForBoss.pgBossStart) {
    globalForBoss.pgBossStart = (async () => {
      const boss = new PgBoss({
        connectionString: getEnv().DATABASE_URL,
        schedule: true,
      });
      await boss.start();
      for (const name of Object.values(QUEUES)) {
        await boss.createQueue(name);
      }
      globalForBoss.pgBoss = boss;
      return boss;
    })();
  }
  return globalForBoss.pgBossStart;
}

export async function stopBoss(): Promise<void> {
  if (globalForBoss.pgBoss) {
    await globalForBoss.pgBoss.stop({ graceful: true });
  }
  globalForBoss.pgBoss = undefined;
  globalForBoss.pgBossStart = undefined;
}

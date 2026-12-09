import { processMigrationJob } from "@/server/services/migration-runner";
import { QUEUES } from "@/server/queue/boss";
import type { MigrationQueuePayload } from "@/server/queue/queues";

export { processMigrationJob };

export async function startMigrationWorker(boss: {
  work: (
    name: string,
    options: { localConcurrency: number },
    handler: (jobs: Array<{ data: MigrationQueuePayload }>) => Promise<void>
  ) => Promise<string>;
}): Promise<void> {
  await boss.work(QUEUES.migration, { localConcurrency: 5 }, async (jobs) => {
    for (const job of jobs) {
      await processMigrationJob(job.data.jobId, { manual: job.data.manual });
    }
  });
}

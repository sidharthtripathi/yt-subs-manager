import { Queue } from "bullmq";
import { createRedisConnection } from "@/server/queue/redis";

export interface IngestJobData {
  workspaceId: string;
  forceRefresh: boolean;
}

export interface MigrationJobData {
  jobId: string;
  workspaceId: string;
}

export interface SweeperJobData {
  triggeredAt: string;
}

const globalForQueues = globalThis as unknown as {
  ingestQueue?: Queue<IngestJobData>;
  migrationQueue?: Queue<MigrationJobData>;
  sweeperQueue?: Queue<SweeperJobData>;
};

export function getIngestQueue(): Queue<IngestJobData> {
  if (!globalForQueues.ingestQueue) {
    globalForQueues.ingestQueue = new Queue<IngestJobData>("subsplit-ingest", {
      connection: createRedisConnection(),
    });
  }
  return globalForQueues.ingestQueue;
}

export function getMigrationQueue(): Queue<MigrationJobData> {
  if (!globalForQueues.migrationQueue) {
    globalForQueues.migrationQueue = new Queue<MigrationJobData>("subsplit-migration", {
      connection: createRedisConnection(),
    });
  }
  return globalForQueues.migrationQueue;
}

export function getSweeperQueue(): Queue<SweeperJobData> {
  if (!globalForQueues.sweeperQueue) {
    globalForQueues.sweeperQueue = new Queue<SweeperJobData>("subsplit-sweeper", {
      connection: createRedisConnection(),
    });
  }
  return globalForQueues.sweeperQueue;
}

export function ingestChannelKey(jobId: string): string {
  return `sse:ingest:${jobId}`;
}

export function migrationChannelKey(jobId: string): string {
  return `sse:migration:${jobId}`;
}

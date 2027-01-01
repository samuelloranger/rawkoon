import type { Job } from "bullmq";
import { QUEUE_NAMES, type QueueName } from "@rawkoon/api/services/queueNames";

/** FIFO counting semaphore; a release hands its slot straight to the next waiter. */
export class CountingSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
  }

  get activeCount(): number {
    return this.active;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active < this.limit) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

// One is enough: each heavy job already saturates the process the API shares.
export const HEAVY_JOB_CONCURRENCY = 1;
export const heavyJobGate = new CountingSemaphore(HEAVY_JOB_CONCURRENCY);

const HEAVY_LIBRARY_QUEUES: ReadonlySet<QueueName> = new Set([
  QUEUE_NAMES.LIBRARY_MIGRATE,
  QUEUE_NAMES.LIBRARY_REINDEX_LANGUAGES,
  QUEUE_NAMES.LIBRARY_REMUX,
  QUEUE_NAMES.LIBRARY_POST_PROCESS,
]);

/** Heavy library processors wait on the shared gate; every other queue runs directly. */
export function gateWorkerProcessor<T>(
  queueName: QueueName,
  processor: (job: Job) => Promise<T>,
): (job: Job) => Promise<T> {
  if (!HEAVY_LIBRARY_QUEUES.has(queueName)) return processor;
  return (job) => heavyJobGate.run(() => processor(job));
}

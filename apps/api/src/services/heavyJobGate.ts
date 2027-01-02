import type { Job } from "bullmq";
import { QUEUE_NAMES, type QueueName } from "@rawkoon/api/services/queueNames";

export class GateClosedError extends Error {
  constructor() {
    super("heavy job gate is closed");
    this.name = "GateClosedError";
  }
}

/** BullMQ recognizes a job moved back to wait by this error name. */
export class WaitingError extends Error {
  constructor() {
    super("heavy job returned to wait on shutdown");
    this.name = "WaitingError";
  }
}

/** FIFO counting semaphore; a release hands its slot straight to the next waiter. */
export class CountingSemaphore {
  private active = 0;
  private closed = false;
  private readonly waiters: Array<{
    grant: () => void;
    cancel: () => void;
  }> = [];

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
  }

  get activeCount(): number {
    return this.active;
  }

  /** Stops new tasks and cancels parked ones; running tasks finish normally. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.cancel();
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.closed) throw new GateClosedError();
    if (this.active < this.limit) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        this.waiters.push({
          grant: resolve,
          cancel: () => reject(new GateClosedError()),
        });
      });
    }
    try {
      return await task();
    } finally {
      if (this.closed) {
        for (const waiter of this.waiters.splice(0)) waiter.cancel();
        this.active -= 1;
      } else {
        const next = this.waiters.shift();
        if (next) next.grant();
        else this.active -= 1;
      }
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
  processor: (job: Job, token?: string) => Promise<T>,
): (job: Job, token?: string) => Promise<T> {
  if (!HEAVY_LIBRARY_QUEUES.has(queueName)) return processor;
  return gateProcessor(heavyJobGate, processor);
}

/**
 * Runs a processor under a gate. A waiter cancelled by shutdown is handed
 * back to BullMQ's wait queue instead of starting during close.
 */
export function gateProcessor<T>(
  gate: CountingSemaphore,
  processor: (job: Job, token?: string) => Promise<T>,
): (job: Job, token?: string) => Promise<T> {
  return async (job, token) => {
    try {
      return await gate.run(() => processor(job, token));
    } catch (err) {
      if (err instanceof GateClosedError && token) {
        await job.moveToWait(token);
        throw new WaitingError();
      }
      throw err;
    }
  };
}

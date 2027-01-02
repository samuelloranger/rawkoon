import { describe, expect, it } from "bun:test";
import type { Job } from "bullmq";
import {
  CountingSemaphore,
  GateClosedError,
  gateProcessor,
  gateWorkerProcessor,
  heavyJobGate,
  WaitingError,
} from "@rawkoon/api/services/heavyJobGate";
import { QUEUE_NAMES } from "@rawkoon/api/services/queueNames";

const job = {} as Job;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("heavy job gate", () => {
  it("makes a second heavy job wait while the gate is held", async () => {
    const events: string[] = [];
    let startFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      startFirst = resolve;
    });
    let releaseFirst!: () => void;
    const firstCanFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = gateWorkerProcessor(QUEUE_NAMES.LIBRARY_MIGRATE, async () => {
      events.push("first:start");
      startFirst();
      await firstCanFinish;
      events.push("first:end");
    });
    const second = gateWorkerProcessor(QUEUE_NAMES.LIBRARY_REMUX, async () => {
      events.push("second:start");
    });

    const firstRun = first(job);
    await firstStarted;
    const secondRun = second(job);
    await tick();
    expect(events).toEqual(["first:start"]);

    releaseFirst();
    await Promise.all([firstRun, secondRun]);
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
    expect(heavyJobGate.activeCount).toBe(0);
  });

  it("leaves the fast express worker outside the gate", async () => {
    let releaseHeavy!: () => void;
    const heavyCanFinish = new Promise<void>((resolve) => {
      releaseHeavy = resolve;
    });
    let markHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      markHeld = resolve;
    });

    const heavy = gateWorkerProcessor(
      QUEUE_NAMES.LIBRARY_POST_PROCESS,
      async () => {
        markHeld();
        await heavyCanFinish;
      },
    );
    const heavyRun = heavy(job);
    await held;

    const express = gateWorkerProcessor(
      QUEUE_NAMES.EXPRESS,
      async () => "notification-sent",
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("express worker was gated")),
        500,
      );
    });
    try {
      expect(await Promise.race([express(job), timeout])).toBe(
        "notification-sent",
      );
    } finally {
      clearTimeout(timer);
      releaseHeavy();
      await heavyRun;
    }
    expect(heavyJobGate.activeCount).toBe(0);
  });

  it("cancels parked tasks when the gate closes", async () => {
    const gate = new CountingSemaphore(1);
    let release!: () => void;
    const running = gate.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    let parkedRan = false;
    const parked = gate.run(async () => {
      parkedRan = true;
    });
    gate.close();
    await expect(parked).rejects.toBeInstanceOf(GateClosedError);
    release();
    await running;
    expect(parkedRan).toBe(false);
    expect(gate.activeCount).toBe(0);
    await expect(gate.run(async () => undefined)).rejects.toBeInstanceOf(
      GateClosedError,
    );
  });

  it("hands a cancelled waiter back to the queue instead of starting it", async () => {
    const gate = new CountingSemaphore(1);
    let release!: () => void;
    const running = gate.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const moved: string[] = [];
    const job = {
      moveToWait: async (token: string) => {
        moved.push(token);
      },
    } as unknown as Job;
    let started = false;
    const processor = gateProcessor(gate, async () => {
      started = true;
    });
    const parked = processor(job, "token-1");
    gate.close();
    await expect(parked).rejects.toBeInstanceOf(WaitingError);
    expect(moved).toEqual(["token-1"]);
    expect(started).toBe(false);
    release();
    await running;
    expect(gate.activeCount).toBe(0);
  });

  it("releases the gate when a heavy job fails", async () => {
    const failing = gateWorkerProcessor(
      QUEUE_NAMES.LIBRARY_REINDEX_LANGUAGES,
      async () => {
        throw new Error("boom");
      },
    );
    await expect(failing(job)).rejects.toThrow("boom");
    expect(heavyJobGate.activeCount).toBe(0);

    let secondRan = false;
    const next = gateWorkerProcessor(QUEUE_NAMES.LIBRARY_REMUX, async () => {
      secondRan = true;
      return "done";
    });
    await expect(next(job)).resolves.toBe("done");
    expect(secondRan).toBe(true);
  });
});

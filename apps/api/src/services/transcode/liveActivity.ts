import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import {
  type ReencodeLiveState,
  sendLiveActivityViaRelay,
} from "@rawkoon/api/utils/apns";
import type {
  TranscodeLiveProgress,
  TranscodeStep,
} from "@rawkoon/shared/types";
import type { ExpressionBuilder } from "kysely";
import type { DB } from "@rawkoon/api/db/types";
import type { ClaimedJob } from "./repo";

const MIN_UPDATE_MS = 30_000;
// A multi-hour encode moves about 1% every couple of minutes; a bigger step left
// the lock screen stuck near 0% for the first stretch of every job.
const MIN_PROGRESS_DELTA = 0.01;
// Even with no visible progress change, refresh the ETA now and then.
const HEARTBEAT_MS = 5 * 60_000;

export interface LastSent {
  lastStep: string | null;
  lastProgress: number | null;
  lastSentAt: Date | null;
}

export function shouldSendUpdate(
  last: LastSent,
  step: TranscodeStep,
  progress: number,
  now: number,
): boolean {
  if (last.lastStep !== step || !last.lastSentAt) return true;
  const age = now - last.lastSentAt.getTime();
  if (age < MIN_UPDATE_MS) return false;
  return (
    Math.abs(progress - (last.lastProgress ?? 0)) >= MIN_PROGRESS_DELTA ||
    age >= HEARTBEAT_MS
  );
}

function state(
  step: TranscodeStep,
  progress: TranscodeLiveProgress | null,
  status: ReencodeLiveState["status"] = "running",
): ReencodeLiveState {
  return {
    progress: Math.min(1, Math.max(0, progress?.progress ?? 0)),
    step,
    etaSeconds: progress?.eta_secs ?? null,
    status,
  };
}

/** Devices whose installation is an admin's: the only ones that get Live Activities. */
const adminDevice = (eb: ExpressionBuilder<DB, "liveActivityDevices">) =>
  eb.exists(
    eb
      .selectFrom("users")
      .select("users.id")
      .whereRef("users.id", "=", "liveActivityDevices.userId")
      .where("users.isAdmin", "=", true),
  );

async function startOnDevice(
  device: { id: number; startToken: string },
  job: ClaimedJob,
): Promise<void> {
  // One atomic claim, so concurrent registrations never start two activities for one job.
  const claimed = await touch(db, "liveActivityDevices")
    .set({
      currentJobId: job.id,
      activityToken: null,
      lastProgress: null,
      lastStep: null,
      lastSentAt: null,
    })
    .where("id", "=", device.id)
    .where((eb) =>
      eb.or([eb("currentJobId", "is", null), eb("currentJobId", "<>", job.id)]),
    )
    .executeTakeFirstOrThrow();
  if (!Number(claimed.numUpdatedRows)) return;
  const result = await sendLiveActivityViaRelay({
    event: "start",
    token: device.startToken,
    state: state("preflight", null),
    attributes: {
      jobId: job.id,
      title: job.title.slice(0, 160),
      codec: job.settings.codec,
    },
  });
  if (result.expired) {
    await db
      .deleteFrom("liveActivityDevices")
      .where("id", "=", device.id)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else if (!result.success) {
    await touch(db, "liveActivityDevices")
      .set({ currentJobId: null })
      .where("id", "=", device.id)
      .where("currentJobId", "=", job.id)
      .executeTakeFirstOrThrow();
    console.warn(
      `[transcode] Live Activity start failed on ${device.id}: ${result.error}`,
    );
  }
}

export const transcodeLiveActivity = {
  async start(job: ClaimedJob): Promise<void> {
    const devices = await db
      .selectFrom("liveActivityDevices")
      .select(["id", "startToken"])
      .where(adminDevice)
      .where((eb) =>
        eb.or([
          eb("currentJobId", "is", null),
          eb("currentJobId", "<>", job.id),
        ]),
      )
      .execute();
    await Promise.allSettled(
      devices.map((device) => startOnDevice(device, job)),
    );
  },

  async startForInstallation(
    installationId: string,
    job: ClaimedJob,
  ): Promise<void> {
    const device = await db
      .selectFrom("liveActivityDevices")
      .select(["id", "startToken"])
      .where("installationId", "=", installationId)
      .executeTakeFirst();
    if (device) await startOnDevice(device, job);
  },

  async update(
    job: ClaimedJob,
    step: TranscodeStep,
    progress: TranscodeLiveProgress | null,
  ): Promise<void> {
    const now = Date.now();
    const value = state(step, progress);
    const devices = await db
      .selectFrom("liveActivityDevices")
      .selectAll()
      .where("currentJobId", "=", job.id)
      .where("activityToken", "is not", null)
      .where(adminDevice)
      .execute();
    await Promise.allSettled(
      devices.map(async (device) => {
        if (!device.activityToken) return;
        if (!shouldSendUpdate(device, step, value.progress, now)) return;
        const result = await sendLiveActivityViaRelay({
          event: "update",
          token: device.activityToken,
          state: value,
        });
        if (result.success) {
          await touch(db, "liveActivityDevices")
            .set({
              lastStep: step,
              lastProgress: value.progress,
              lastSentAt: new Date(now),
            })
            .where("id", "=", device.id)
            .returning("id")
            .executeTakeFirstOrThrow();
        } else if (result.expired) {
          await touch(db, "liveActivityDevices")
            .set({ activityToken: null })
            .where("id", "=", device.id)
            .returning("id")
            .executeTakeFirstOrThrow();
        }
      }),
    );
  },

  async end(
    job: ClaimedJob,
    status: "done" | "failed" | "cancelled",
  ): Promise<void> {
    const devices = await db
      .selectFrom("liveActivityDevices")
      .selectAll()
      .where("currentJobId", "=", job.id)
      .execute();
    await Promise.allSettled(
      devices.map(async (device) => {
        if (device.activityToken) {
          await sendLiveActivityViaRelay({
            event: "end",
            token: device.activityToken,
            state: state(
              "rescan",
              {
                progress: status === "done" ? 1 : (device.lastProgress ?? 0),
                fps: null,
                speed: null,
                eta_secs: null,
                current_bytes: null,
              },
              status,
            ),
          });
        }
        await touch(db, "liveActivityDevices")
          .set({
            currentJobId: null,
            activityToken: null,
            lastProgress: null,
            lastStep: null,
            lastSentAt: null,
          })
          .where("id", "=", device.id)
          .returning("id")
          .executeTakeFirstOrThrow();
      }),
    );
  },
};

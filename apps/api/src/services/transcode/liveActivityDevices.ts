import { db } from "@rawkoon/api/db/client";

export async function registerLiveActivityDevice(
  installationId: string,
  userId: string,
  startToken: string,
): Promise<void> {
  const existing = await db.orm.public.LiveActivityDevice.where({
    installationId,
  }).first();
  await db.orm.public.LiveActivityDevice.upsert({
    conflictOn: ["installationId"],
    create: { installationId, userId, startToken },
    update: {
      userId,
      startToken,
      ...(existing?.userId !== userId
        ? {
            currentJobId: null,
            activityToken: null,
            lastProgress: null,
            lastStep: null,
            lastSentAt: null,
          }
        : {}),
    },
  });
}

/** Returns how many devices matched the current activity. */
export async function setLiveActivityToken(
  installationId: string,
  userId: string,
  jobId: number,
  activityToken: string,
): Promise<number> {
  return db.orm.public.LiveActivityDevice.where({
    installationId,
    userId,
    currentJobId: jobId,
  }).updateAndCount({ activityToken, lastSentAt: null });
}

export async function removeLiveActivityDevices(
  installationId: string,
  userId: string,
): Promise<void> {
  await db.orm.public.LiveActivityDevice.where({
    installationId,
    userId,
  }).deleteAndCount();
}

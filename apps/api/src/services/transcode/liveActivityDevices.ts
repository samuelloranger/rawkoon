import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

export async function registerLiveActivityDevice(
  installationId: string,
  userId: string,
  startToken: string,
): Promise<void> {
  const existing = await db
    .selectFrom("liveActivityDevices")
    .select("userId")
    .where("installationId", "=", installationId)
    .executeTakeFirst();
  const now = new Date();
  await db
    .insertInto("liveActivityDevices")
    .values({
      installationId,
      userId,
      startToken,
      updatedAt: now,
    })
    .onConflict((oc) =>
      oc.column("installationId").doUpdateSet({
        userId,
        startToken,
        updatedAt: now,
        ...(existing?.userId !== userId
          ? {
              currentJobId: null,
              activityToken: null,
              lastProgress: null,
              lastStep: null,
              lastSentAt: null,
            }
          : {}),
      }),
    )
    .execute();
}

/** Returns how many devices matched the current activity. */
export async function setLiveActivityToken(
  installationId: string,
  userId: string,
  jobId: number,
  activityToken: string,
): Promise<number> {
  const updated = await touch(db, "liveActivityDevices")
    .set({ activityToken, lastSentAt: null })
    .where("installationId", "=", installationId)
    .where("userId", "=", userId)
    .where("currentJobId", "=", jobId)
    .executeTakeFirstOrThrow();
  return Number(updated.numUpdatedRows);
}

export async function removeLiveActivityDevices(
  installationId: string,
  userId: string,
): Promise<void> {
  await db
    .deleteFrom("liveActivityDevices")
    .where("installationId", "=", installationId)
    .where("userId", "=", userId)
    .execute();
}

import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

export async function registerLiveActivityDevice(
  installationId: string,
  userId: string,
  startToken: string,
): Promise<void> {
  const existing = await db
    .selectFrom("live_activity_devices")
    .select("user_id")
    .where("installation_id", "=", installationId)
    .executeTakeFirst();
  const now = new Date();
  await db
    .insertInto("live_activity_devices")
    .values({
      installation_id: installationId,
      user_id: userId,
      start_token: startToken,
      updated_at: now,
    })
    .onConflict((oc) =>
      oc.column("installation_id").doUpdateSet({
        user_id: userId,
        start_token: startToken,
        updated_at: now,
        ...(existing?.user_id !== userId
          ? {
              current_job_id: null,
              activity_token: null,
              last_progress: null,
              last_step: null,
              last_sent_at: null,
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
  const updated = await touch(db, "live_activity_devices")
    .set({ activity_token: activityToken, last_sent_at: null })
    .where("installation_id", "=", installationId)
    .where("user_id", "=", userId)
    .where("current_job_id", "=", jobId)
    .executeTakeFirstOrThrow();
  return Number(updated.numUpdatedRows);
}

export async function removeLiveActivityDevices(
  installationId: string,
  userId: string,
): Promise<void> {
  await db
    .deleteFrom("live_activity_devices")
    .where("installation_id", "=", installationId)
    .where("user_id", "=", userId)
    .execute();
}

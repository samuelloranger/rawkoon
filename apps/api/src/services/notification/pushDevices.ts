import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";

export async function listWebPushDevices(userId: string) {
  const rows = await db
    .selectFrom("user_subscriptions")
    .selectAll()
    .where("user_id", "=", userId)
    .orderBy("created_at", "desc")
    .execute();
  return rows.map(camelRow);
}

export async function deleteWebPushDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db
    .selectFrom("user_subscriptions")
    .select("id")
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!device) return "not_found";
  await db
    .deleteFrom("user_subscriptions")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return "ok";
}

export type WebPushDeviceInfo = {
  deviceName: string | null;
  osName: string;
  osVersion: string | null;
  browserName: string;
  browserVersion: string | null;
  platform: string | null;
};

// Returns true when the endpoint was not registered for this user before.
export async function saveWebPushSubscription(
  userId: string,
  subscription: { endpoint: string },
  device: WebPushDeviceInfo,
): Promise<boolean> {
  const endpoint = subscription.endpoint;
  const existing = await db
    .selectFrom("user_subscriptions")
    .select("id")
    .where("user_id", "=", userId)
    .where("endpoint", "=", endpoint)
    .limit(1)
    .executeTakeFirst();

  const now = new Date().toISOString();
  const subscriptionInfo = JSON.stringify(subscription);

  if (existing) {
    await db
      .updateTable("user_subscriptions")
      .set({
        subscription_info: subscriptionInfo,
        updated_at: now,
        ...toColumns(device),
      })
      .where("id", "=", existing.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return false;
  }

  await db
    .insertInto("user_subscriptions")
    .values({
      user_id: userId,
      subscription_info: subscriptionInfo,
      endpoint,
      ...toColumns(device),
      created_at: now,
      updated_at: now,
    })
    .execute();
  return true;
}

export async function removeWebPushSubscription(
  userId: string,
  endpoint: string,
) {
  const result = await db
    .deleteFrom("user_subscriptions")
    .where("user_id", "=", userId)
    .where("endpoint", "=", endpoint)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numDeletedRows) };
}

export type ApnsRegistration = {
  deviceToken: string;
  deviceName: string | null;
  osVersion: string | null;
  appVersion: string | null;
  bundleId: string | null;
};

export async function registerApnsDevice(
  userId: string,
  device: ApnsRegistration,
): Promise<void> {
  const data = toColumns({ userId, ...device });
  const updatedAt = new Date();
  // An APNs token identifies an app installation, not an account, so it
  // must belong to exactly one user. Without the delete, signing out and
  // signing in as someone else leaves the previous user's row in place
  // and their notifications keep arriving on a device that now belongs to
  // somebody else.
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("apns_devices")
      .where("device_token", "=", device.deviceToken)
      .where("user_id", "!=", userId)
      .execute();
    await trx
      .insertInto("apns_devices")
      .values({ ...data, updated_at: updatedAt })
      .onConflict((oc) =>
        oc
          .columns(["user_id", "device_token"])
          .doUpdateSet({ ...data, updated_at: updatedAt }),
      )
      .execute();
  });
}

export async function unregisterApnsDevice(
  userId: string,
  deviceToken: string,
) {
  const result = await db
    .deleteFrom("apns_devices")
    .where("user_id", "=", userId)
    .where("device_token", "=", deviceToken)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numDeletedRows) };
}

export async function listApnsDevices(userId: string) {
  const rows = await db
    .selectFrom("apns_devices")
    .selectAll()
    .where("user_id", "=", userId)
    .orderBy("updated_at", "desc")
    .execute();
  return rows.map(camelRow);
}

export async function deleteApnsDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db
    .selectFrom("apns_devices")
    .select("id")
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!device) return "not_found";
  await db
    .deleteFrom("apns_devices")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return "ok";
}

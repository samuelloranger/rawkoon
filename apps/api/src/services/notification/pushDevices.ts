import { db } from "@rawkoon/api/db/kysely";

export async function listWebPushDevices(userId: string) {
  const rows = await db
    .selectFrom("userSubscriptions")
    .selectAll()
    .where("userId", "=", userId)
    .orderBy("createdAt", "desc")
    .execute();
  return rows;
}

export async function deleteWebPushDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db
    .selectFrom("userSubscriptions")
    .select("id")
    .where("id", "=", id)
    .where("userId", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!device) return "not_found";
  await db
    .deleteFrom("userSubscriptions")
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
    .selectFrom("userSubscriptions")
    .select("id")
    .where("userId", "=", userId)
    .where("endpoint", "=", endpoint)
    .limit(1)
    .executeTakeFirst();

  const now = new Date().toISOString();
  const subscriptionInfo = JSON.stringify(subscription);

  if (existing) {
    await db
      .updateTable("userSubscriptions")
      .set({
        subscriptionInfo,
        updatedAt: now,
        ...device,
      })
      .where("id", "=", existing.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return false;
  }

  await db
    .insertInto("userSubscriptions")
    .values({
      userId,
      subscriptionInfo,
      endpoint,
      ...device,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  return true;
}

export async function removeWebPushSubscription(
  userId: string,
  endpoint: string,
) {
  const result = await db
    .deleteFrom("userSubscriptions")
    .where("userId", "=", userId)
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
  const data = { userId, ...device };
  const updatedAt = new Date();
  // An APNs token identifies an app installation, not an account, so it
  // must belong to exactly one user. Without the delete, signing out and
  // signing in as someone else leaves the previous user's row in place
  // and their notifications keep arriving on a device that now belongs to
  // somebody else.
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("apnsDevices")
      .where("deviceToken", "=", device.deviceToken)
      .where("userId", "!=", userId)
      .execute();
    await trx
      .insertInto("apnsDevices")
      .values({ ...data, updatedAt })
      .onConflict((oc) =>
        oc
          .columns(["userId", "deviceToken"])
          .doUpdateSet({ ...data, updatedAt }),
      )
      .execute();
  });
}

export async function unregisterApnsDevice(
  userId: string,
  deviceToken: string,
) {
  const result = await db
    .deleteFrom("apnsDevices")
    .where("userId", "=", userId)
    .where("deviceToken", "=", deviceToken)
    .executeTakeFirstOrThrow();
  return { count: Number(result.numDeletedRows) };
}

export async function listApnsDevices(userId: string) {
  const rows = await db
    .selectFrom("apnsDevices")
    .selectAll()
    .where("userId", "=", userId)
    .orderBy("updatedAt", "desc")
    .execute();
  return rows;
}

export async function deleteApnsDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db
    .selectFrom("apnsDevices")
    .select("id")
    .where("id", "=", id)
    .where("userId", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!device) return "not_found";
  await db
    .deleteFrom("apnsDevices")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return "ok";
}

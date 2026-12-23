import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

export const listWebPushDevices = (userId: string) =>
  db.orm.public.UserSubscription.where({ userId })
    .orderBy((r) => r.createdAt.desc())
    .all();

export async function deleteWebPushDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db.orm.public.UserSubscription.where({
    id,
    userId,
  }).first();
  if (!device) return "not_found";
  requireRow(
    await db.orm.public.UserSubscription.whereUnique({ id }).deleteFirst(),
  );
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
  const existing = await db.orm.public.UserSubscription.where({
    userId,
    endpoint,
  }).first();

  const now = new Date();
  const subscriptionInfo = JSON.stringify(subscription);

  if (existing) {
    requireRow(
      await db.orm.public.UserSubscription.whereUnique({
        id: existing.id,
      }).updateFirst({ subscriptionInfo, updatedAt: now, ...device }),
    );
    return false;
  }

  await db.orm.public.UserSubscription.create({
    userId,
    subscriptionInfo,
    endpoint,
    ...device,
    createdAt: now,
    updatedAt: now,
  });
  return true;
}

export const removeWebPushSubscription = (userId: string, endpoint: string) =>
  db.orm.public.UserSubscription.where({ userId, endpoint }).deleteAndCount();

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
  const data = { userId, ...device, updatedAt: new Date() };
  // An APNs token identifies an app installation, not an account, so it
  // must belong to exactly one user. Without the delete, signing out and
  // signing in as someone else leaves the previous user's row in place
  // and their notifications keep arriving on a device that now belongs to
  // somebody else.
  await db.transaction(async (tx) => {
    await tx.orm.public.ApnsDevice.where({
      deviceToken: device.deviceToken,
    })
      .where((r) => r.userId.neq(userId))
      .deleteAndCount();
    await tx.orm.public.ApnsDevice.upsert({
      conflictOn: ["userId", "deviceToken"],
      create: data,
      update: data,
    });
  });
}

export const unregisterApnsDevice = (userId: string, deviceToken: string) =>
  db.orm.public.ApnsDevice.where({ userId, deviceToken }).deleteAndCount();

export const listApnsDevices = (userId: string) =>
  db.orm.public.ApnsDevice.where({ userId })
    .orderBy((r) => r.updatedAt.desc())
    .all();

export async function deleteApnsDevice(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const device = await db.orm.public.ApnsDevice.where({ id, userId }).first();
  if (!device) return "not_found";
  requireRow(await db.orm.public.ApnsDevice.whereUnique({ id }).deleteFirst());
  return "ok";
}

import { db } from "@rawkoon/api/db/client";

export function listChannels(userId: string) {
  return db.orm.public.NotificationChannel.where({ userId })
    .orderBy((r) => r.createdAt.asc())
    .all();
}

export function createChannel(data: {
  userId: string;
  type: string;
  label: string;
  config: object;
}) {
  return db.orm.public.NotificationChannel.create({
    ...data,
    config: JSON.parse(JSON.stringify(data.config)),
    enabled: true,
  });
}

export function findChannel(id: number, userId: string) {
  return db.orm.public.NotificationChannel.where({ id, userId }).first();
}

export async function updateChannel(
  id: number,
  userId: string,
  patch: { label?: string; enabled?: boolean; config?: object },
) {
  const count = await db.orm.public.NotificationChannel.where({
    id,
    userId,
  }).updateAndCount({
    // Prisma 8 matches nothing for an empty update, so the stamp Prisma 7 set on every update is written here.
    updatedAt: new Date(),
    ...(patch.label !== undefined ? { label: patch.label } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.config !== undefined
      ? { config: JSON.parse(JSON.stringify(patch.config)) }
      : {}),
  });
  if (count === 0) return null;
  return db.orm.public.NotificationChannel.whereUnique({ id }).first();
}

export async function deleteChannel(id: number, userId: string) {
  const count = await db.orm.public.NotificationChannel.where({
    id,
    userId,
  }).deleteAndCount();
  return count > 0;
}

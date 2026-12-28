import { db } from "@rawkoon/api/db/kysely";
import type { JsonObject } from "@rawkoon/api/db/types";
import { jsonb } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";

export async function listChannels(userId: string) {
  const rows = await db
    .selectFrom("notificationChannels")
    .selectAll()
    .where("userId", "=", userId)
    .orderBy("createdAt", "asc")
    .execute();
  return rows;
}

export async function createChannel(data: {
  userId: string;
  type: string;
  label: string;
  config: object;
}) {
  const row = await db
    .insertInto("notificationChannels")
    .values({
      userId: data.userId,
      type: data.type,
      label: data.label,
      config: jsonb(data.config as JsonObject),
      enabled: true,
      updatedAt: new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

export async function findChannel(id: number, userId: string) {
  const row = await db
    .selectFrom("notificationChannels")
    .selectAll()
    .where("id", "=", id)
    .where("userId", "=", userId)
    .executeTakeFirst();
  return row ?? null;
}

export async function updateChannel(
  id: number,
  userId: string,
  patch: { label?: string; enabled?: boolean; config?: object },
) {
  if (
    patch.label === undefined &&
    patch.enabled === undefined &&
    patch.config === undefined
  ) {
    const row = await db
      .selectFrom("notificationChannels")
      .selectAll()
      .where("id", "=", id)
      .where("userId", "=", userId)
      .executeTakeFirst();
    return row ?? null;
  }
  const result = await touch(db, "notificationChannels")
    .set({
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.config !== undefined
        ? { config: jsonb(patch.config as JsonObject) }
        : {}),
    })
    .where("id", "=", id)
    .where("userId", "=", userId)
    .executeTakeFirstOrThrow();
  if (Number(result.numUpdatedRows) === 0) return null;
  const row = await db
    .selectFrom("notificationChannels")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ?? null;
}

export async function deleteChannel(id: number, userId: string) {
  const result = await db
    .deleteFrom("notificationChannels")
    .where("id", "=", id)
    .where("userId", "=", userId)
    .executeTakeFirstOrThrow();
  return Number(result.numDeletedRows) > 0;
}

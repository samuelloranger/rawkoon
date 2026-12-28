import { db } from "@rawkoon/api/db/kysely";
import type { JsonObject } from "@rawkoon/api/db/types";
import { camelRow, jsonb } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";

export async function listChannels(userId: string) {
  const rows = await db
    .selectFrom("notification_channels")
    .selectAll()
    .where("user_id", "=", userId)
    .orderBy("created_at", "asc")
    .execute();
  return rows.map(camelRow);
}

export async function createChannel(data: {
  userId: string;
  type: string;
  label: string;
  config: object;
}) {
  const row = await db
    .insertInto("notification_channels")
    .values({
      user_id: data.userId,
      type: data.type,
      label: data.label,
      config: jsonb(data.config as JsonObject),
      enabled: true,
      updated_at: new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

export async function findChannel(id: number, userId: string) {
  const row = await db
    .selectFrom("notification_channels")
    .selectAll()
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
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
      .selectFrom("notification_channels")
      .selectAll()
      .where("id", "=", id)
      .where("user_id", "=", userId)
      .executeTakeFirst();
    return row ? camelRow(row) : null;
  }
  const result = await touch(db, "notification_channels")
    .set({
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.config !== undefined
        ? { config: jsonb(patch.config as JsonObject) }
        : {}),
    })
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .executeTakeFirstOrThrow();
  if (Number(result.numUpdatedRows) === 0) return null;
  const row = await db
    .selectFrom("notification_channels")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

export async function deleteChannel(id: number, userId: string) {
  const result = await db
    .deleteFrom("notification_channels")
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .executeTakeFirstOrThrow();
  return Number(result.numDeletedRows) > 0;
}

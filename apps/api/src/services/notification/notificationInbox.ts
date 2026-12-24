import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export type ListNotificationsInput = {
  userId: string;
  page: number;
  limit: number;
  read?: string;
};

export async function listNotifications(input: ListNotificationsInput) {
  let read: boolean | undefined;
  if (input.read === "true") {
    read = true;
  } else if (input.read === "false") {
    read = false;
  }
  const inbox = () =>
    db
      .selectFrom("notifications")
      .where("user_id", "=", input.userId)
      .$if(read !== undefined, (qb) => qb.where("read", "=", read === true));

  const { n } = await inbox()
    .select((eb) => eb.fn.countAll().as("n"))
    .executeTakeFirstOrThrow();
  const rows = await inbox()
    .selectAll()
    .orderBy("created_at", "desc")
    .limit(input.limit)
    .offset((input.page - 1) * input.limit)
    .execute();
  return { rows: rows.map(camelRow), total: Number(n) };
}

export async function countUnread(userId: string): Promise<number> {
  const { n } = await db
    .selectFrom("notifications")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("user_id", "=", userId)
    .where("read", "=", false)
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function listUnreadIds(userId: string): Promise<number[]> {
  const unread = await db
    .selectFrom("notifications")
    .select("id")
    .where("user_id", "=", userId)
    .where("read", "=", false)
    .execute();
  return unread.map((n) => n.id);
}

export async function markNotificationRead(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const notification = await db
    .selectFrom("notifications")
    .select("read")
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!notification) return "not_found";

  if (!notification.read) {
    await db
      .updateTable("notifications")
      .set({ read: true, read_at: new Date().toISOString() })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
  return "ok";
}

export async function markAllNotificationsRead(
  userId: string,
): Promise<number> {
  const result = await db
    .updateTable("notifications")
    .set({ read: true, read_at: new Date().toISOString() })
    .where("user_id", "=", userId)
    .where("read", "=", false)
    .executeTakeFirstOrThrow();
  return Number(result.numUpdatedRows);
}

export async function deleteNotification(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const notification = await db
    .selectFrom("notifications")
    .select("id")
    .where("id", "=", id)
    .where("user_id", "=", userId)
    .limit(1)
    .executeTakeFirst();
  if (!notification) return "not_found";
  await db
    .deleteFrom("notifications")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return "ok";
}

import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

export type ListNotificationsInput = {
  userId: string;
  page: number;
  limit: number;
  read?: string;
};

export async function listNotifications(input: ListNotificationsInput) {
  const scoped = db.orm.public.Notification.where({
    userId: input.userId,
  }).with((q) => {
    if (input.read === "true") return q.where({ read: true });
    if (input.read === "false") return q.where({ read: false });
    return false;
  });

  const { n: total } = await scoped.aggregate((a) => ({ n: a.count() }));
  const rows = await scoped
    .orderBy((r) => r.createdAt.desc())
    .limit(input.limit)
    .offset((input.page - 1) * input.limit)
    .all();
  return { rows, total };
}

export const countUnread = async (userId: string) =>
  (
    await db.orm.public.Notification.where({
      userId,
      read: false,
    }).aggregate((a) => ({ n: a.count() }))
  ).n;

export async function listUnreadIds(userId: string): Promise<number[]> {
  const unread = await db.orm.public.Notification.where({
    userId,
    read: false,
  })
    .select("id")
    .all();
  return unread.map((n) => n.id);
}

export async function markNotificationRead(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const notification = await db.orm.public.Notification.where({
    id,
    userId,
  }).first();
  if (!notification) return "not_found";

  if (!notification.read) {
    requireRow(
      await db.orm.public.Notification.whereUnique({ id }).updateFirst({
        read: true,
        readAt: new Date(),
      }),
    );
  }
  return "ok";
}

export async function markAllNotificationsRead(
  userId: string,
): Promise<number> {
  return db.orm.public.Notification.where({
    userId,
    read: false,
  }).updateAndCount({ read: true, readAt: new Date() });
}

export async function deleteNotification(
  userId: string,
  id: number,
): Promise<"not_found" | "ok"> {
  const notification = await db.orm.public.Notification.where({
    id,
    userId,
  }).first();
  if (!notification) return "not_found";
  requireRow(
    await db.orm.public.Notification.whereUnique({ id }).deleteFirst(),
  );
  return "ok";
}

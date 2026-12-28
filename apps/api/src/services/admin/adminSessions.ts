import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

// Only the fields the admin list shows: never the password hash.
const userSummaries = (ids: string[]) =>
  db
    .selectFrom("users")
    .select([
      "id",
      "name",
      "email",
      "first_name as firstName",
      "last_name as lastName",
    ])
    .where("id", "in", ids)
    .execute();

async function withUsers<T extends { user_id: string }>(rows: T[]) {
  const users = await userSummaries(rows.map((row) => row.user_id));
  const byId = new Map(users.map((user) => [user.id, user]));
  return rows.flatMap((row) => {
    const user = byId.get(row.user_id);
    return user ? [{ ...camelRow(row), user }] : [];
  });
}

export async function listActiveSessions() {
  const sessions = await db
    .selectFrom("ba_sessions")
    .selectAll()
    .where("expires_at", ">", new Date())
    .orderBy("created_at", "desc")
    .execute();
  return withUsers(sessions);
}

export async function revokeSession(id: string) {
  await db.deleteFrom("ba_sessions").where("id", "=", id).execute();
}

export async function revokeUserSessions(userId: string) {
  await db.deleteFrom("ba_sessions").where("user_id", "=", userId).execute();
}

export async function listWebPushSubscriptions() {
  const subscriptions = await db
    .selectFrom("user_subscriptions")
    .selectAll()
    .orderBy("created_at", "desc")
    .execute();
  return withUsers(subscriptions);
}

export async function deleteWebPushSubscription(id: number) {
  await db
    .deleteFrom("user_subscriptions")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
}

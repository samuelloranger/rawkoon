import { db } from "@rawkoon/api/db/kysely";

// Only the fields the admin list shows: never the password hash.
const userSummaries = (ids: string[]) =>
  db
    .selectFrom("users")
    .select(["id", "name", "email", "firstName", "lastName"])
    .where("id", "in", ids)
    .execute();

async function withUsers<T extends { userId: string }>(rows: T[]) {
  const users = await userSummaries(rows.map((row) => row.userId));
  const byId = new Map(users.map((user) => [user.id, user]));
  return rows.flatMap((row) => {
    const user = byId.get(row.userId);
    return user ? [{ ...row, user }] : [];
  });
}

export async function listActiveSessions() {
  const sessions = await db
    .selectFrom("baSessions")
    .selectAll()
    .where("expiresAt", ">", new Date())
    .orderBy("createdAt", "desc")
    .execute();
  return withUsers(sessions);
}

export async function revokeSession(id: string) {
  await db.deleteFrom("baSessions").where("id", "=", id).execute();
}

export async function revokeUserSessions(userId: string) {
  await db.deleteFrom("baSessions").where("userId", "=", userId).execute();
}

export async function listWebPushSubscriptions() {
  const subscriptions = await db
    .selectFrom("userSubscriptions")
    .selectAll()
    .orderBy("createdAt", "desc")
    .execute();
  return withUsers(subscriptions);
}

export async function deleteWebPushSubscription(id: number) {
  await db
    .deleteFrom("userSubscriptions")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
}

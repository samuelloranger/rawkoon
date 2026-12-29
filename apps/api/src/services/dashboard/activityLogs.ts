import { db } from "@rawkoon/api/db/kysely";

export async function findRecentActivityLogs(take: number) {
  const logs = await db
    .selectFrom("activityLogs")
    .selectAll()
    .orderBy("createdAt", "desc")
    .limit(take)
    .execute();

  const userIds = [...new Set(logs.flatMap((log) => log.userId ?? []))];
  const users = userIds.length
    ? await db
        .selectFrom("users")
        .select(["id", "name", "firstName", "lastName", "email"])
        .where("id", "in", userIds)
        .execute()
    : [];
  // The user's id keys the lookup only and is not returned.
  const byId = new Map(users.map(({ id, ...user }) => [id, user]));

  return logs.map((log) => ({
    ...log,
    user: (log.userId && byId.get(log.userId)) || null,
  }));
}

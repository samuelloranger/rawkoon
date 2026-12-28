import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export async function findRecentActivityLogs(take: number) {
  const logs = await db
    .selectFrom("activity_logs")
    .selectAll()
    .orderBy("created_at", "desc")
    .limit(take)
    .execute();

  const userIds = [...new Set(logs.flatMap((log) => log.user_id ?? []))];
  const users = userIds.length
    ? await db
        .selectFrom("users")
        .select([
          "id",
          "name",
          "first_name as firstName",
          "last_name as lastName",
          "email",
        ])
        .where("id", "in", userIds)
        .execute()
    : [];
  // The user's id keys the lookup only; Prisma's select never returned it.
  const byId = new Map(users.map(({ id, ...user }) => [id, user]));

  return logs.map((log) => ({
    ...camelRow(log),
    user: (log.user_id && byId.get(log.user_id)) || null,
  }));
}

import { db } from "@rawkoon/api/db/kysely";

export async function listRecentLibraryHealthLogs(limit: number) {
  const rows = await db
    .selectFrom("libraryHealthLog")
    .selectAll()
    .orderBy("startedAt", "desc")
    .limit(limit)
    .execute();
  return rows;
}

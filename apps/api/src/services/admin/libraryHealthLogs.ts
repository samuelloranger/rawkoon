import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";

export async function listRecentLibraryHealthLogs(limit: number) {
  const rows = await db
    .selectFrom("library_health_log")
    .selectAll()
    .orderBy("started_at", "desc")
    .limit(limit)
    .execute();
  return rows.map(camelRow);
}

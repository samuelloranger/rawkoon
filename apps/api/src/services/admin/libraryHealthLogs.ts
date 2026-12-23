import { db } from "@rawkoon/api/db/client";

export function listRecentLibraryHealthLogs(limit: number) {
  return db.orm.public.LibraryHealthLog.orderBy((r) => r.startedAt.desc())
    .limit(limit)
    .all();
}

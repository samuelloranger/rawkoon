import { db } from "@rawkoon/api/db/client";

export const findRecentActivityLogs = (take: number) =>
  db.orm.public.ActivityLog.orderBy((r) => r.createdAt.desc())
    .limit(take)
    .include("user", (u) => u.select("name", "firstName", "lastName", "email"))
    .all();

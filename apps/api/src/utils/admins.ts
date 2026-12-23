import { db } from "@rawkoon/api/db/client";

/**
 * Single source for the admin fan-out list (grab skipped, media downloaded,
 * post-process failed, request created/decided, new GitHub release). Not cached
 * on purpose: `users` is a handful of rows on a self-hosted instance, so the
 * query is far cheaper than the stale-admin-set bugs a process-local cache
 * invites.
 */
export async function getAdminUserIds(): Promise<string[]> {
  const admins = await db.orm.public.User.where({ isAdmin: true })
    .select("id")
    .all();
  return admins.map((u) => u.id);
}

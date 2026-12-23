import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

// The user relation is required (FK with cascade), so a row without one is broken; Prisma 7 threw too.
export async function listActiveSessions() {
  const rows = await db.orm.public.BaSession.where((r) =>
    r.expiresAt.gt(new Date()),
  )
    .include("user", (u) =>
      u.select("id", "name", "email", "firstName", "lastName"),
    )
    .orderBy((r) => r.createdAt.desc())
    .all();
  return rows.map((s) => ({ ...s, user: requireRow(s.user) }));
}

export async function revokeSession(id: string) {
  await db.orm.public.BaSession.where({ id }).deleteAndCount();
}

export async function revokeUserSessions(userId: string) {
  await db.orm.public.BaSession.where({ userId }).deleteAndCount();
}

export async function listWebPushSubscriptions() {
  const rows = await db.orm.public.UserSubscription.include("user", (u) =>
    u.select("id", "name", "email", "firstName", "lastName"),
  )
    .orderBy((r) => r.createdAt.desc())
    .all();
  return rows.map((s) => ({ ...s, user: requireRow(s.user) }));
}

export async function deleteWebPushSubscription(id: number) {
  requireRow(
    await db.orm.public.UserSubscription.whereUnique({ id }).deleteFirst(),
  );
}

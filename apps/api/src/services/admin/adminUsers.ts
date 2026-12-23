import { db } from "@rawkoon/api/db/client";
import { isUniqueViolation, requireRow } from "@rawkoon/api/db/errors";
import { hashPassword } from "@rawkoon/api/utils/password";
import { createCredentialUser } from "@rawkoon/api/services/account/credentialUser";
import { jellyfinSessionsOf } from "@rawkoon/api/services/jellyfin/jellyfinProfileLink";

export const listUsers = () =>
  db.orm.public.User.orderBy((r) => r.createdAt.desc()).all();

export const findUserByEmail = (email: string) =>
  db.orm.public.User.where({ email }).first();

export type NewUserInput = {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  isAdmin?: boolean;
  locale?: string;
};

export async function createUserWithCredential({
  password,
  ...input
}: NewUserInput) {
  const passwordHash = await hashPassword(password);
  return db.transaction((tx) =>
    createCredentialUser(tx, { ...input, passwordHash }),
  );
}

export const findUsersLinkedToJellyfin = (jellyfinUserIds: string[]) =>
  db.orm.public.User.where((r) => r.jellyfinUserId.in([...jellyfinUserIds]))
    .select("id", "jellyfinUserId")
    .all();

export async function isJellyfinUserLinked(
  jellyfinUserId: string,
): Promise<boolean> {
  return Boolean(await db.orm.public.User.where({ jellyfinUserId }).first());
}

export type SetJellyfinLinkResult =
  | { kind: "not_found" }
  | { kind: "unchanged" }
  | { kind: "conflict" }
  | { kind: "linked"; hadAvatar: boolean };

export async function setJellyfinLink(
  userId: string,
  jellyfinUserId: string | null,
): Promise<SetJellyfinLinkResult> {
  const user = await db.orm.public.User.whereUnique({ id: userId }).first();
  if (!user) return { kind: "not_found" };
  if (user.jellyfinUserId === jellyfinUserId) return { kind: "unchanged" };
  if (jellyfinUserId) {
    const owner = await db.orm.public.User.where({ jellyfinUserId }).first();
    if (owner) return { kind: "conflict" };
  }
  // Sessions minted from the old link must not outlive it.
  try {
    await db.transaction(async (tx) => {
      requireRow(
        await tx.orm.public.User.whereUnique({ id: userId }).updateFirst({
          jellyfinUserId,
        }),
      );
      await jellyfinSessionsOf(tx, userId).deleteAndCount();
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { kind: "conflict" };
    }
    throw error;
  }
  return { kind: "linked", hadAvatar: Boolean(user.avatarUrl) };
}

export type SetUserRoleResult =
  | { kind: "not_found" }
  | { kind: "last_admin" }
  | { kind: "updated"; user: { id: string; isAdmin: boolean | null } };

export async function setUserRole(
  userId: string,
  isAdmin: boolean,
): Promise<SetUserRoleResult> {
  // Advisory lock serializes role changes so two concurrent demotions can't each see the other as the remaining admin.
  return db.transaction(async (tx): Promise<SetUserRoleResult> => {
    await tx.execute(
      tx.raw.sql`SELECT pg_advisory_xact_lock(7266001)`.affectedCount().build(),
    );
    const userToUpdate = await tx.orm.public.User.where({ id: userId }).first();
    if (!userToUpdate) return { kind: "not_found" };

    if (isAdmin === false && userToUpdate.isAdmin) {
      const { n: adminCount } = await tx.orm.public.User.where({
        isAdmin: true,
      })
        .where((r) => r.id.neq(userId))
        .aggregate((a) => ({ n: a.count() }));
      if (adminCount === 0) return { kind: "last_admin" };
    }

    const updated = requireRow(
      await tx.orm.public.User.whereUnique({ id: userId }).updateFirst({
        isAdmin,
      }),
    );
    return { kind: "updated", user: updated };
  });
}

export async function resetUserPassword(
  userId: string,
  password: string,
): Promise<"not_found" | "ok"> {
  const userToUpdate = await db.orm.public.User.where({ id: userId }).first();
  if (!userToUpdate) return "not_found";

  const passwordHash = await hashPassword(password);

  await db.transaction(async (tx) => {
    requireRow(
      await tx.orm.public.User.whereUnique({ id: userId }).updateFirst({
        passwordHash,
      }),
    );
    await tx.orm.public.BaAccount.where({
      userId,
      providerId: "credential",
    }).updateAndCount({ password: passwordHash });
    await tx.orm.public.BaSession.where({ userId }).deleteAndCount();
  });
  return "ok";
}

export async function deleteUser(
  userId: string,
): Promise<{ kind: "not_found" } | { kind: "deleted"; email: string }> {
  const userToDelete = await db.orm.public.User.where({ id: userId }).first();
  if (!userToDelete) return { kind: "not_found" };

  const count = await db.orm.public.User.where({ id: userId }).deleteAndCount();
  if (count === 0) return { kind: "not_found" };
  return { kind: "deleted", email: userToDelete.email };
}

import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { replacePassword } from "@rawkoon/api/services/account/credentialPassword";
import {
  findUserById,
  findUserByJellyfinId,
  selectUsers,
  userColumns,
} from "@rawkoon/api/services/account/users";
import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { hashPassword } from "@rawkoon/api/utils/password";
import { createCredentialUser } from "@rawkoon/api/services/account/credentialUser";
import { revokeJellyfinSessions } from "@rawkoon/api/services/jellyfin/jellyfinSessions";

export const listUsers = () =>
  selectUsers().orderBy("created_at", "desc").execute();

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
  return db
    .transaction()
    .execute((trx) => createCredentialUser(trx, { ...input, passwordHash }));
}

export async function findUsersLinkedToJellyfin(jellyfinUserIds: string[]) {
  if (jellyfinUserIds.length === 0) return [];
  return db
    .selectFrom("users")
    .select(["id", "jellyfin_user_id as jellyfinUserId"])
    .where("jellyfin_user_id", "in", jellyfinUserIds)
    .execute();
}

export async function isJellyfinUserLinked(
  jellyfinUserId: string,
): Promise<boolean> {
  return Boolean(await findUserByJellyfinId(jellyfinUserId));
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
  const user = await findUserById(userId);
  if (!user) return { kind: "not_found" };
  if (user.jellyfinUserId === jellyfinUserId) return { kind: "unchanged" };
  if (jellyfinUserId) {
    const owner = await findUserByJellyfinId(jellyfinUserId);
    if (owner) return { kind: "conflict" };
  }
  // Sessions minted from the old link must not outlive it.
  try {
    await db.transaction().execute(async (trx) => {
      await touch(trx, "users")
        .set({ jellyfin_user_id: jellyfinUserId })
        .where("id", "=", userId)
        .returning("id")
        .executeTakeFirstOrThrow();
      await revokeJellyfinSessions(trx, [userId]);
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
  return db.transaction().execute(async (trx): Promise<SetUserRoleResult> => {
    await sql`SELECT pg_advisory_xact_lock(7266001)`.execute(trx);
    const userToUpdate = await selectUsers(trx)
      .where("id", "=", userId)
      .executeTakeFirst();
    if (!userToUpdate) return { kind: "not_found" };

    if (isAdmin === false && userToUpdate.isAdmin) {
      const otherAdmin = await trx
        .selectFrom("users")
        .select("id")
        .where("is_admin", "=", true)
        .where("id", "!=", userId)
        .limit(1)
        .executeTakeFirst();
      if (!otherAdmin) return { kind: "last_admin" };
    }

    const updated = await touch(trx, "users")
      .set({ is_admin: isAdmin })
      .where("id", "=", userId)
      .returning(userColumns)
      .executeTakeFirstOrThrow();
    return { kind: "updated", user: updated };
  });
}

export async function resetUserPassword(
  userId: string,
  password: string,
): Promise<"not_found" | "ok"> {
  const userToUpdate = await findUserById(userId);
  if (!userToUpdate) return "not_found";

  const passwordHash = await hashPassword(password);

  await db
    .transaction()
    .execute((trx) => replacePassword(trx, userId, passwordHash));
  return "ok";
}

export async function deleteUser(
  userId: string,
): Promise<{ kind: "not_found" } | { kind: "deleted"; email: string }> {
  const userToDelete = await findUserById(userId);
  if (!userToDelete) return { kind: "not_found" };

  const deleted = await db
    .deleteFrom("users")
    .where("id", "=", userId)
    .returning("id")
    .executeTakeFirst();
  if (!deleted) return { kind: "not_found" };
  return { kind: "deleted", email: userToDelete.email };
}

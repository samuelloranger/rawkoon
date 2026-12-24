import { db } from "@rawkoon/api/db/kysely";
import { replacePassword } from "@rawkoon/api/services/account/credentialPassword";
import { hashPassword, verifyPassword } from "@rawkoon/api/utils/password";

export type PasswordChangeResult =
  | { ok: true }
  | { ok: false; reason: "user_not_found" | "no_password" | "incorrect" };

export async function changeUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  keepSessionId?: string,
): Promise<PasswordChangeResult> {
  const dbUser = await db
    .selectFrom("users")
    .select("password_hash")
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!dbUser) return { ok: false, reason: "user_not_found" };
  if (!dbUser.password_hash) return { ok: false, reason: "no_password" };

  const isCurrentValid = await verifyPassword(
    currentPassword,
    dbUser.password_hash,
  );
  if (!isCurrentValid) return { ok: false, reason: "incorrect" };

  const passwordHash = await hashPassword(newPassword);
  // Keep the session making the change so the user stays signed in on this device.
  await db
    .transaction()
    .execute((trx) =>
      replacePassword(trx, userId, passwordHash, keepSessionId),
    );
  return { ok: true };
}

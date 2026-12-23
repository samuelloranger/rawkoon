import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
  const dbUser = await db.orm.public.User.where({ id: userId })
    .select("id", "passwordHash")
    .first();
  if (!dbUser) return { ok: false, reason: "user_not_found" };
  if (!dbUser.passwordHash) return { ok: false, reason: "no_password" };

  const isCurrentValid = await verifyPassword(
    currentPassword,
    dbUser.passwordHash,
  );
  if (!isCurrentValid) return { ok: false, reason: "incorrect" };

  const passwordHash = await hashPassword(newPassword);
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
    // Keep the session making the change so the user stays signed in on this device.
    await tx.orm.public.BaSession.where({ userId })
      .with((q) => keepSessionId && q.where((r) => r.id.neq(keepSessionId)))
      .deleteAndCount();
  });
  return { ok: true };
}

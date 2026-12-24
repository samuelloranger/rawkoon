import type { Transaction } from "kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { DB } from "@rawkoon/api/db/types";

/** Stores a new password hash on the user and the credential account, and signs out every session except `keepSessionId`. */
export async function replacePassword(
  trx: Transaction<DB>,
  userId: string,
  passwordHash: string,
  keepSessionId?: string,
): Promise<void> {
  await touch(trx, "users")
    .set({ password_hash: passwordHash })
    .where("id", "=", userId)
    .returning("id")
    .executeTakeFirstOrThrow();
  await touch(trx, "ba_accounts")
    .set({ password: passwordHash })
    .where("user_id", "=", userId)
    .where("provider_id", "=", "credential")
    .execute();
  await trx
    .deleteFrom("ba_sessions")
    .where("user_id", "=", userId)
    .$if(keepSessionId !== undefined, (q) =>
      q.where("id", "!=", keepSessionId!),
    )
    .execute();
}

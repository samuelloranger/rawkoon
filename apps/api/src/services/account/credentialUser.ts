import type { Transaction } from "kysely";
import type { DB } from "@rawkoon/api/db/types";
import { type AppUser, userColumns } from "@rawkoon/api/services/account/users";

export type CredentialUserInput = {
  email: string;
  passwordHash: string;
  firstName?: string;
  lastName?: string;
  isAdmin?: boolean;
  locale?: string;
};

/** Creates a user plus the credential account row that email sign-in requires. */
export async function createCredentialUser(
  trx: Transaction<DB>,
  input: CredentialUserInput,
): Promise<AppUser> {
  const displayName = [input.firstName, input.lastName]
    .filter(Boolean)
    .join(" ");
  const now = new Date();
  const user = await trx
    .insertInto("users")
    .values({
      id: crypto.randomUUID(),
      name: displayName || input.email,
      email: input.email,
      // See `accountLinking` in lib/auth.ts.
      email_verified: true,
      password_hash: input.passwordHash,
      first_name: input.firstName || null,
      last_name: input.lastName || null,
      is_admin: input.isAdmin || false,
      locale: input.locale || "en",
      created_at: now,
      updated_at: now,
    })
    .returning(userColumns)
    .executeTakeFirstOrThrow();

  await trx
    .insertInto("ba_accounts")
    .values({
      id: crypto.randomUUID(),
      // better-auth rejects a credential account whose accountId is not the user id.
      account_id: user.id,
      provider_id: "credential",
      user_id: user.id,
      password: input.passwordHash,
      created_at: now,
      updated_at: now,
    })
    .execute();

  return user;
}

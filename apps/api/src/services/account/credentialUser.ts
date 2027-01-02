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
  seerrUserId?: number;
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
      emailVerified: true,
      passwordHash: input.passwordHash,
      firstName: input.firstName || null,
      lastName: input.lastName || null,
      isAdmin: input.isAdmin || false,
      locale: input.locale || "en",
      seerrUserId: input.seerrUserId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning(userColumns)
    .executeTakeFirstOrThrow();

  await trx
    .insertInto("baAccounts")
    .values({
      id: crypto.randomUUID(),
      // better-auth rejects a credential account whose accountId is not the user id.
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: input.passwordHash,
      createdAt: now,
      updatedAt: now,
    })
    .execute();

  return user;
}

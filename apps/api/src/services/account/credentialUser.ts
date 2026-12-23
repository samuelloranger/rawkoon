import type { Prisma } from "@prisma/client";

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
  tx: Prisma.TransactionClient,
  input: CredentialUserInput,
) {
  const displayName = [input.firstName, input.lastName]
    .filter(Boolean)
    .join(" ");
  const user = await tx.user.create({
    data: {
      name: displayName || input.email,
      email: input.email,
      // See `accountLinking` in lib/auth.ts.
      emailVerified: true,
      passwordHash: input.passwordHash,
      firstName: input.firstName || null,
      lastName: input.lastName || null,
      isAdmin: input.isAdmin || false,
      locale: input.locale || "en",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });

  await tx.baAccount.create({
    data: {
      id: crypto.randomUUID(),
      // better-auth rejects a credential account whose accountId is not the user id.
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: input.passwordHash,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });

  return user;
}

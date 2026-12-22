export interface UserNameParts {
  firstName: string | null;
  lastName: string | null;
}

function normalizeName(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

/** Splits a free-form full name at the first space; the rest stays the last name. */
export function splitFullName(name: string | null | undefined): UserNameParts {
  const normalized = normalizeName(name);
  if (!normalized) return { firstName: null, lastName: null };
  const [firstName, ...rest] = normalized.split(" ");
  return {
    firstName: firstName ?? null,
    lastName: rest.length > 0 ? rest.join(" ") : null,
  };
}

/**
 * Resolves the displayable name parts: stored first/last names win, and a
 * stored full `name` is split only when both are missing (accounts created
 * before first/last were populated, e.g. through first-run setup).
 */
export function resolveUserNameParts(input: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email?: string | null;
}): UserNameParts {
  const firstName = normalizeName(input.firstName);
  const lastName = normalizeName(input.lastName);
  if (firstName || lastName) {
    return {
      firstName: firstName || null,
      lastName: lastName || null,
    };
  }
  const name = normalizeName(input.name);
  // Accounts created without a name store their email in `name`; that is not a name.
  if (
    !name ||
    name.toLowerCase() === normalizeName(input.email).toLowerCase()
  ) {
    return { firstName: null, lastName: null };
  }
  return splitFullName(name);
}

/** The resolved first and last name as one string, or null when the account has no name. */
export function resolveUserFullName(
  input: Parameters<typeof resolveUserNameParts>[0],
): string | null {
  const { firstName, lastName } = resolveUserNameParts(input);
  return [firstName, lastName].filter(Boolean).join(" ") || null;
}

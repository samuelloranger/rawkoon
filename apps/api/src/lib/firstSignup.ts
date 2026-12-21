import { APIError } from "better-auth/api";
import { resolveUserNameParts } from "@rawkoon/shared/utils";

/**
 * Gate for public sign-up.
 *
 * Rawkoon has no open registration. The very first account created through
 * better-auth sign-up becomes the administrator; every later sign-up attempt
 * is rejected. Additional users are created by an administrator (Settings →
 * Users), which writes directly to the database and therefore never reaches
 * this hook.
 *
 * The first account also gets its first/last name split from the entered
 * `name` (the setup screen only asks for one name field), matching the
 * invitation-accept path, which stores first/last directly. A missing or
 * whitespace-only `name` is rejected because the web form trims before
 * submitting and would otherwise store an empty name.
 *
 * Returns the better-auth `{ data }` payload with `isAdmin` and `emailVerified`
 * forced on for the first user, or throws an `APIError` to abort the sign-up
 * otherwise. On `emailVerified`, see `accountLinking` in `lib/auth.ts`.
 *
 * Note: `existingUserCount` is read just before creation, so two simultaneous
 * first sign-ups could each observe zero users and both become admin. That
 * only matters on a brand-new instance and is acceptable for first-run setup.
 */
export function resolveFirstSignup<T extends Record<string, unknown>>(
  user: T,
  existingUserCount: number,
): {
  data: T & {
    isAdmin: boolean;
    emailVerified: boolean;
    firstName: string | null;
    lastName: string | null;
  };
} {
  if (existingUserCount !== 0) {
    throw new APIError("BAD_REQUEST", {
      message:
        "Public sign-up is disabled. The first account created becomes the " +
        "administrator; additional users are created by an administrator.",
    });
  }

  const rawName = typeof user.name === "string" ? user.name : undefined;
  // An absent or non-string name is rejected too: only the public sign-up
  // endpoint reaches this hook (Jellyfin sign-in and admin-created accounts
  // write directly to the database), so a missing name here can only come
  // from a malformed sign-up payload.
  if (!rawName?.trim()) {
    throw new APIError("BAD_REQUEST", { message: "Name is required" });
  }

  const nameParts = resolveUserNameParts({
    firstName: typeof user.firstName === "string" ? user.firstName : null,
    lastName: typeof user.lastName === "string" ? user.lastName : null,
    name: rawName ?? null,
    email: typeof user.email === "string" ? user.email : null,
  });

  return {
    data: {
      ...user,
      name: rawName.trim().replace(/\s+/g, " "),
      isAdmin: true,
      emailVerified: true,
      firstName: nameParts.firstName,
      lastName: nameParts.lastName,
    } as T & {
      isAdmin: boolean;
      emailVerified: boolean;
      firstName: string | null;
      lastName: string | null;
    },
  };
}

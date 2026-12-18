import { resolveUserNameParts } from "@rawkoon/shared/utils";

export type UserLookup = { firstName: string | null; email: string };

export function buildUserMap(
  users: Array<{ id: string; firstName: string | null; email: string }>,
): Map<string, UserLookup> {
  const map = new Map<string, UserLookup>();
  for (const u of users) {
    map.set(u.id, { firstName: u.firstName, email: u.email });
  }
  return map;
}

export function getUserDisplayName(
  userId: string | null | undefined,
  map: Map<string, UserLookup>,
): string | null {
  if (!userId) return null;
  const user = map.get(userId);
  return user?.firstName || user?.email || null;
}

export const mapUser = (
  user: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    // Prisma rows carry `name`; optional so test doubles without it still map.
    name?: string | null;
    isAdmin: boolean | null;
    locale: string | null;
    lastLogin: Date | null;
    createdAt: Date | null;
    lastActivity: Date | null;
    avatarUrl: string | null;
    navPosition: string | null;
    notificationPreferences?: unknown;
  },
  options?: { hasPasskey?: boolean },
) => {
  // Accounts created before first/last were populated only carry `name`.
  const nameParts = resolveUserNameParts({
    firstName: user.firstName,
    lastName: user.lastName,
    name: user.name,
    email: user.email,
  });
  return {
    id: user.id,
    email: user.email,
    first_name: nameParts.firstName,
    last_name: nameParts.lastName,
    is_admin: user.isAdmin || false,
    locale: user.locale ?? null,
    last_login: user.lastLogin?.toISOString() ?? null,
    created_at: user.createdAt?.toISOString() ?? new Date().toISOString(),
    last_activity: user.lastActivity?.toISOString() ?? null,
    avatar_url: user.avatarUrl || null,
    nav_position: user.navPosition ?? null,
    notification_preferences:
      user.notificationPreferences &&
      typeof user.notificationPreferences === "object" &&
      !Array.isArray(user.notificationPreferences)
        ? (user.notificationPreferences as Record<string, boolean>)
        : null,
    has_passkey:
      typeof options === "object" && options
        ? (options.hasPasskey ?? false)
        : false,
  };
};

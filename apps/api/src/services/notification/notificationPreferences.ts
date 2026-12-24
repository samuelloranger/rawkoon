import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import type { Json } from "@rawkoon/api/db/types";
import {
  type NotificationPreferences,
  resolveNotificationPreference,
  type NotificationPreferenceKey,
} from "@rawkoon/shared/types/notificationPreferences";
import { preferenceKeyForNotificationType } from "@rawkoon/api/services/notification/notificationCopy";

export type NotificationTarget = {
  id: string;
  locale: string | null;
  notificationPreferences: NotificationPreferences;
};

function parsePreferences(raw: Json | null): NotificationPreferences {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return raw as NotificationPreferences;
}

export function userNotificationPreferences(
  raw: Json | null | undefined,
): NotificationPreferences {
  return parsePreferences(raw ?? null);
}

export async function getAdminNotificationTargets(): Promise<
  NotificationTarget[]
> {
  const admins = await db
    .selectFrom("users")
    .select(["id", "locale", "notification_preferences"])
    .where("is_admin", "=", true)
    .execute();
  return admins.map((u) => ({
    id: u.id,
    locale: u.locale,
    notificationPreferences: userNotificationPreferences(
      u.notification_preferences,
    ),
  }));
}

export async function getNotificationTarget(
  userId: string,
): Promise<NotificationTarget | null> {
  const user = await db
    .selectFrom("users")
    .select(["id", "locale", "notification_preferences"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!user) return null;
  return {
    id: user.id,
    locale: user.locale,
    notificationPreferences: userNotificationPreferences(
      user.notification_preferences,
    ),
  };
}

export function isNotificationEnabled(
  prefs: NotificationPreferences,
  type: string,
  explicitKey?: NotificationPreferenceKey,
): boolean {
  const key = explicitKey ?? preferenceKeyForNotificationType(type);
  if (!key) return true;
  return resolveNotificationPreference(prefs, key);
}

export async function updateUserNotificationPreferences(
  userId: string,
  prefs: NotificationPreferences,
): Promise<NotificationPreferences> {
  const user = await touch(db, "users")
    .set({ notification_preferences: jsonb(prefs) })
    .where("id", "=", userId)
    .returning("notification_preferences")
    .executeTakeFirstOrThrow();
  return userNotificationPreferences(user.notification_preferences);
}

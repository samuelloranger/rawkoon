import type { InferResult, Kysely } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

export const userColumns = [
  "users.id",
  "users.name",
  "users.email",
  "users.email_verified as emailVerified",
  "users.password_hash as passwordHash",
  "users.is_admin as isAdmin",
  "users.last_login as lastLogin",
  "users.created_at as createdAt",
  "users.updated_at as updatedAt",
  "users.last_activity as lastActivity",
  "users.first_name as firstName",
  "users.last_name as lastName",
  "users.locale",
  "users.avatar_url as avatarUrl",
  "users.nav_position as navPosition",
  "users.dashboard_config as dashboardConfig",
  "users.notification_preferences as notificationPreferences",
  "users.calendar_token as calendarToken",
  "users.jellyfin_user_id as jellyfinUserId",
] as const;

export const selectUsers = (client: Kysely<DB> = db) =>
  client.selectFrom("users").select(userColumns);

export type AppUser = InferResult<ReturnType<typeof selectUsers>>[number];

export const findUserById = (id: string) =>
  selectUsers().where("id", "=", id).executeTakeFirst();

export const findUserByEmail = (email: string) =>
  selectUsers().where("email", "=", email).executeTakeFirst();

export const findUserByJellyfinId = (jellyfinUserId: string) =>
  selectUsers()
    .where("jellyfin_user_id", "=", jellyfinUserId)
    .executeTakeFirst();

export async function countUsers(): Promise<number> {
  const { n } = await db
    .selectFrom("users")
    .select((eb) => eb.fn.countAll().as("n"))
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function countPasskeys(userId: string): Promise<number> {
  const { n } = await db
    .selectFrom("ba_passkeys")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("user_id", "=", userId)
    .executeTakeFirstOrThrow();
  return Number(n);
}

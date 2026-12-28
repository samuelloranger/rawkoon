import type { InferResult, Kysely } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

export const userColumns = [
  "users.id",
  "users.name",
  "users.email",
  "users.emailVerified",
  "users.passwordHash",
  "users.isAdmin",
  "users.lastLogin",
  "users.createdAt",
  "users.updatedAt",
  "users.lastActivity",
  "users.firstName",
  "users.lastName",
  "users.locale",
  "users.avatarUrl",
  "users.navPosition",
  "users.dashboardConfig",
  "users.notificationPreferences",
  "users.calendarToken",
  "users.jellyfinUserId",
] as const;

export const selectUsers = (client: Kysely<DB> = db) =>
  client.selectFrom("users").select(userColumns);

export type AppUser = InferResult<ReturnType<typeof selectUsers>>[number];

export const findUserById = (id: string) =>
  selectUsers().where("id", "=", id).executeTakeFirst();

export const findUserByEmail = (email: string) =>
  selectUsers().where("email", "=", email).executeTakeFirst();

export const findUserByJellyfinId = (jellyfinUserId: string) =>
  selectUsers().where("jellyfinUserId", "=", jellyfinUserId).executeTakeFirst();

export async function countUsers(): Promise<number> {
  const { n } = await db
    .selectFrom("users")
    .select((eb) => eb.fn.countAll().as("n"))
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function countPasskeys(userId: string): Promise<number> {
  const { n } = await db
    .selectFrom("baPasskeys")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("userId", "=", userId)
    .executeTakeFirstOrThrow();
  return Number(n);
}

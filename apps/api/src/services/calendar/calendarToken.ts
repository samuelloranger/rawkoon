import { randomBytes } from "node:crypto";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

const generateCalendarToken = () => randomBytes(32).toString("base64url");

const readToken = async (userId: string) =>
  (
    await db
      .selectFrom("users")
      .select("calendar_token")
      .where("id", "=", userId)
      .executeTakeFirst()
  )?.calendar_token ?? null;

/** Returns the user's calendar token, minting one on first use; null if none could be stored. */
export async function getOrCreateCalendarToken(
  userId: string,
): Promise<string | null> {
  const existing = await readToken(userId);
  if (existing) return existing;
  // Only fills an empty slot, so two first views at once can't each mint a token.
  await touch(db, "users")
    .set({ calendar_token: generateCalendarToken() })
    .where("id", "=", userId)
    .where("calendar_token", "is", null)
    .execute();
  return readToken(userId);
}

export async function regenerateCalendarToken(userId: string): Promise<string> {
  const token = generateCalendarToken();
  await touch(db, "users")
    .set({ calendar_token: token })
    .where("id", "=", userId)
    .returning("id")
    .executeTakeFirstOrThrow();
  return token;
}

export const findLocaleByCalendarToken = (token: string) =>
  db
    .selectFrom("users")
    .select("locale")
    .where("calendar_token", "=", token)
    .executeTakeFirst()
    .then((row) => row ?? null);

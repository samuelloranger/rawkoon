import { randomBytes } from "node:crypto";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

const generateCalendarToken = () => randomBytes(32).toString("base64url");

const readToken = async (userId: string) =>
  (
    await db.orm.public.User.whereUnique({ id: userId })
      .select("calendarToken")
      .first()
  )?.calendarToken ?? null;

/** Returns the user's calendar token, minting one on first use; null if none could be stored. */
export async function getOrCreateCalendarToken(
  userId: string,
): Promise<string | null> {
  const existing = await readToken(userId);
  if (existing) return existing;
  // Only fills an empty slot, so two first views at once can't each mint a token.
  await db.orm.public.User.where({
    id: userId,
    calendarToken: null,
  }).updateAndCount({
    calendarToken: generateCalendarToken(),
  });
  return readToken(userId);
}

export async function regenerateCalendarToken(userId: string): Promise<string> {
  const token = generateCalendarToken();
  requireRow(
    await db.orm.public.User.whereUnique({ id: userId }).updateFirst({
      calendarToken: token,
    }),
  );
  return token;
}

// shortcut: ix_users_calendar_token is a unique index in the contract, which whereUnique rejects; upgrade when the contract marks it unique.
export const findLocaleByCalendarToken = (token: string) =>
  db.orm.public.User.where({ calendarToken: token }).select("locale").first();

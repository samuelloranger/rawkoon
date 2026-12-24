import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { countPasskeys } from "@rawkoon/api/services/account/users";
import { revokeJellyfinSessions } from "@rawkoon/api/services/jellyfin/jellyfinSessions";

export async function canUnlink(userId: string, passwordHash: string | null) {
  if (passwordHash) return true;
  return (await countPasskeys(userId)) > 0;
}

// Sessions minted from a previous link must not outlive it.
const setLink = (
  userId: string,
  jellyfinUserId: string | null,
  keepSessionId?: string | null,
) =>
  db.transaction().execute(async (trx) => {
    await touch(trx, "users")
      .set({ jellyfin_user_id: jellyfinUserId })
      .where("id", "=", userId)
      .returning("id")
      .executeTakeFirstOrThrow();
    await revokeJellyfinSessions(trx, [userId], keepSessionId);
  });

// Returns "conflict" when another account already holds the Jellyfin id.
export async function linkJellyfinUser(
  userId: string,
  jellyfinUserId: string,
  currentSessionId: string | null,
): Promise<"linked" | "conflict"> {
  try {
    await setLink(userId, jellyfinUserId, currentSessionId);
  } catch (error) {
    if (isUniqueViolation(error)) return "conflict";
    throw error;
  }
  return "linked";
}

export const unlinkJellyfinUser = (userId: string) => setLink(userId, null);

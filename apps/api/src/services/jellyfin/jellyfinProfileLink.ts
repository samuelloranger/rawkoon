import { and, or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
import { isUniqueViolation, requireRow } from "@rawkoon/api/db/errors";
import {
  JELLYFIN_PROVIDER_ID,
  JELLYFIN_SESSION_AGENT_PREFIX,
} from "@rawkoon/api/services/jellyfin/jellyfinUsers";

export function findUserById(id: string) {
  return db.orm.public.User.whereUnique({ id }).first();
}

export function findUserByJellyfinId(jellyfinUserId: string) {
  return db.orm.public.User.where({ jellyfinUserId }).first();
}

export async function canUnlink(userId: string, passwordHash: string | null) {
  if (passwordHash) return true;
  const { n } = await db.orm.public.BaPasskey.where({ userId }).aggregate(
    (a) => ({ n: a.count() }),
  );
  return n > 0;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/**
 * The Jellyfin-marked sessions of one or more users, as jellyfinSessionWhere
 * selects them. `source` is `db.orm.public` or a transaction's `tx.orm.public`.
 */
export function jellyfinSessionsOf(
  source: Pick<typeof db, "orm">,
  userIds: string | readonly string[],
) {
  return source.orm.public.BaSession.where((r) =>
    and(
      typeof userIds === "string"
        ? r.userId.eq(userIds)
        : r.userId.in([...userIds]),
      or(
        r.providerId.eq(JELLYFIN_PROVIDER_ID),
        r.userAgent.like(`${escapeLike(JELLYFIN_SESSION_AGENT_PREFIX)}%`),
      ),
    ),
  );
}

// Returns "conflict" when another account already holds the Jellyfin id.
export async function linkJellyfinUser(
  userId: string,
  jellyfinUserId: string,
  currentSessionId: string | null,
): Promise<"linked" | "conflict"> {
  try {
    await db.transaction(async (tx) => {
      requireRow(
        await tx.orm.public.User.whereUnique({ id: userId }).updateFirst({
          jellyfinUserId,
        }),
      );
      // Sessions minted from a previous link must not outlive it.
      await jellyfinSessionsOf(tx, userId)
        .with(
          (q) => currentSessionId && q.where((r) => r.id.neq(currentSessionId)),
        )
        .deleteAndCount();
    });
  } catch (error) {
    if (isUniqueViolation(error)) return "conflict";
    throw error;
  }
  return "linked";
}

export async function unlinkJellyfinUser(userId: string) {
  await db.transaction(async (tx) => {
    requireRow(
      await tx.orm.public.User.whereUnique({ id: userId }).updateFirst({
        jellyfinUserId: null,
      }),
    );
    await jellyfinSessionsOf(tx, userId).deleteAndCount();
  });
}

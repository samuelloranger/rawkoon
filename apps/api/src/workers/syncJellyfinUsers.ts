import { db } from "@rawkoon/api/db/kysely";
import { revokeJellyfinSessions } from "@rawkoon/api/services/jellyfin/jellyfinSessions";
import { copyJellyfinAvatars } from "@rawkoon/api/services/jellyfin/jellyfinSignIn";
import {
  getJellyfinConfig,
  listJellyfinUsers,
} from "@rawkoon/api/services/jellyfin/jellyfinUsers";

type SyncResult = { revoked: number; avatarsChecked: number };

/**
 * Ends the Jellyfin-based sessions of linked users whose Jellyfin user is
 * disabled or gone, and gives active linked users without a picture their
 * Jellyfin one. The link and the account stay, so a re-enabled user can sign
 * in again. A failed or empty user list changes nothing.
 */
export async function syncJellyfinUsers(
  copyAvatars: typeof copyJellyfinAvatars = copyJellyfinAvatars,
): Promise<SyncResult> {
  const nothing: SyncResult = { revoked: 0, avatarsChecked: 0 };
  const config = await getJellyfinConfig();
  if (!config) return nothing;

  const linked = await db
    .selectFrom("users")
    .select([
      "id",
      "jellyfin_user_id as jellyfinUserId",
      "avatar_url as avatarUrl",
    ])
    .where("jellyfin_user_id", "is not", null)
    .execute();
  if (linked.length === 0) return nothing;

  let jellyfinUsers;
  try {
    jellyfinUsers = await listJellyfinUsers(config);
  } catch (error) {
    console.error("[syncJellyfinUsers] could not list Jellyfin users:", error);
    return nothing;
  }
  if (jellyfinUsers.length === 0) {
    console.warn("[syncJellyfinUsers] Jellyfin returned no users; skipping");
    return nothing;
  }

  const active = new Set(
    jellyfinUsers.filter((u) => !u.disabled).map((u) => u.id),
  );
  const withPicture = new Set(
    jellyfinUsers.filter((u) => u.hasPicture).map((u) => u.id),
  );
  // Accounts linked by an admin, or before pictures were copied, never got one.
  const missingAvatars = linked.flatMap((u) =>
    u.jellyfinUserId &&
    active.has(u.jellyfinUserId) &&
    withPicture.has(u.jellyfinUserId) &&
    !u.avatarUrl
      ? [{ jellyfinUserId: u.jellyfinUserId, rawkoonUserId: u.id }]
      : [],
  );

  // Revocation first: a slow picture download must not delay signing anyone out.
  const revokedIds = linked
    .filter((u) => u.jellyfinUserId && !active.has(u.jellyfinUserId))
    .map((u) => u.id);
  const revoked = await revokeJellyfinSessions(db, revokedIds);

  if (missingAvatars.length > 0) await copyAvatars(config, missingAvatars);
  return { revoked, avatarsChecked: missingAvatars.length };
}

import type { Kysely } from "kysely";
import type { DB } from "@rawkoon/api/db/types";
import {
  JELLYFIN_PROVIDER_ID,
  JELLYFIN_SESSION_AGENT_PREFIX,
} from "@rawkoon/api/services/jellyfin/jellyfinUsers";

/** Signs out the sessions minted from Jellyfin credentials or a Jellyfin token. */
export async function revokeJellyfinSessions(
  client: Kysely<DB>,
  userIds: string[],
  keepSessionId?: string | null,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const { numDeletedRows } = await client
    .deleteFrom("baSessions")
    .where("userId", "in", userIds)
    .where((eb) =>
      eb.or([
        eb("providerId", "=", JELLYFIN_PROVIDER_ID),
        eb("userAgent", "like", `${JELLYFIN_SESSION_AGENT_PREFIX}%`),
      ]),
    )
    .$if(Boolean(keepSessionId), (q) => q.where("id", "!=", keepSessionId!))
    .executeTakeFirstOrThrow();
  return Number(numDeletedRows);
}

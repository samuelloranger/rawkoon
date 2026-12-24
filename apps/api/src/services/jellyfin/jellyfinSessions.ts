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
    .deleteFrom("ba_sessions")
    .where("user_id", "in", userIds)
    .where((eb) =>
      eb.or([
        eb("provider_id", "=", JELLYFIN_PROVIDER_ID),
        eb("user_agent", "like", `${JELLYFIN_SESSION_AGENT_PREFIX}%`),
      ]),
    )
    .$if(Boolean(keepSessionId), (q) => q.where("id", "!=", keepSessionId!))
    .executeTakeFirstOrThrow();
  return Number(numDeletedRows);
}

import { type RawBuilder, sql } from "kysely";

import { AIRING_STATE_TMDB_STATUSES } from "@rawkoon/api/utils/medias/libraryAiring";
import type { AiringState } from "@rawkoon/shared/types";

/** Shows whose TMDB status maps to `state`. */
export function airingStateWhere(state: AiringState): {
  type: "show";
  tmdbStatus: { in: string[] };
} {
  return {
    type: "show",
    tmdbStatus: { in: [...AIRING_STATE_TMDB_STATUSES[state]] },
  };
}

/** SQL twin of `airingStateWhere`. `alias` is a table alias such as `m.`, or empty. */
export function airingStateSql(
  alias: string,
  state: AiringState,
): RawBuilder<boolean> {
  return sql<boolean>`(${sql.ref(`${alias}type`)} = 'show' AND ${sql.ref(`${alias}tmdb_status`)} IN (${sql.join([...AIRING_STATE_TMDB_STATUSES[state]])}))`;
}

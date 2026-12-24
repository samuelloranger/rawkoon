import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { CandidateRow } from "@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers";

/**
 * Pre-filter blocklisted titles so we don't waste the grab attempt on them.
 * Scope the query to the candidate titles actually being checked rather
 * than loading the entire blocklist into memory on every search. Match
 * case-insensitively (Postgres `in` is case-sensitive) so an entry that
 * differs only by casing still suppresses the release.
 * Hash-based blocklist is a secondary check inside grabRelease itself.
 */
export async function dropBlocklistedTitles(
  rows: CandidateRow[],
): Promise<CandidateRow[]> {
  const candidateTitles = rows.map((r) => r.title);
  // lower() = lower() rather than ilike, so % and _ in a title stay literal.
  const found =
    candidateTitles.length === 0
      ? []
      : await db
          .selectFrom("grab_blocklist")
          .select("release_title")
          .where((eb) =>
            eb.or(
              candidateTitles.map((title) =>
                eb(
                  sql`lower(${sql.ref("release_title")})`,
                  "=",
                  sql`lower(${title})`,
                ),
              ),
            ),
          )
          .execute();
  const blocklistTitles = new Set(
    found.map((r) => r.release_title.toLowerCase()),
  );

  return rows.filter(
    (r) => !blocklistTitles.has(r.title.toLowerCase()) && r.raw._downloadUrl,
  );
}

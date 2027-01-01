import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
import { parseReleaseSeasonSpan } from "@rawkoon/shared/utils/releaseStructure";
import { HOUR_MS } from "@rawkoon/shared/units";

export const SHOW_GRAB_ACTIVE_PREFIX =
  "A complete-series download is already active";

/** A completed grab that never reports its import is only trusted to be importing this long. */
const IMPORT_WINDOW_MS = 6 * HOUR_MS;

/** Whether a season is carried by an in-flight show-level grab. */
export type SeasonCover = (season: number) => boolean;

/** Without post-processing nothing ever reports an import, so a completed row is done at once. */
export async function importWindowMs(): Promise<number> {
  try {
    const row = await db
      .selectFrom("mediaSettings")
      .select("postProcessingEnabled")
      .where("id", "=", 1)
      .executeTakeFirst();
    return row?.postProcessingEnabled === false ? 0 : IMPORT_WINDOW_MS;
  } catch {
    return IMPORT_WINDOW_MS;
  }
}

/**
 * Grab rows that still own their episodes: the download is running, or it
 * completed and its import hasn't reported yet (no destination, skip or
 * error). Episodes stay "wanted" until the import lands, so season and
 * episode searches must stand down meanwhile. Columns are qualified because
 * callers join library_episodes.
 */
export function inFlightGrab(
  eb: ExpressionBuilder<DB, "downloadHistory">,
  windowMs: number,
): Expression<SqlBool> {
  return eb.and([
    eb("downloadHistory.failed", "=", false),
    eb.or([
      eb("downloadHistory.completedAt", "is", null),
      ...(windowMs > 0
        ? [
            eb.and([
              eb(
                "downloadHistory.completedAt",
                ">=",
                new Date(Date.now() - windowMs),
              ),
              eb("downloadHistory.postProcessDestinationPath", "is", null),
              eb("downloadHistory.postProcessSkipReason", "is", null),
              eb("downloadHistory.postProcessError", "is", null),
            ]),
          ]
        : []),
    ]),
  ]);
}

/** A ranged pack ("S01-S03") carries only its seasons; a complete-series label carries them all. */
function coverOf(releaseTitles: string[]): SeasonCover {
  const spans = releaseTitles.map((t) => parseReleaseSeasonSpan(t));
  return (season) =>
    spans.some((s) => s == null || (season >= s.from && season <= s.to));
}

/** Per show, the seasons its in-flight show-level grabs carry; shows without one are absent. */
export async function activeShowGrabCovers(
  mediaIds: number[],
): Promise<Map<number, SeasonCover>> {
  if (mediaIds.length === 0) return new Map();
  const windowMs = await importWindowMs();
  const rows = await db
    .selectFrom("downloadHistory")
    .select(["mediaId", "releaseTitle"])
    .where((eb) => inFlightGrab(eb, windowMs))
    .where("episodeId", "is", null)
    .where("season", "is", null)
    .where("mediaId", "in", mediaIds)
    .execute();
  const titles = new Map<number, string[]>();
  for (const r of rows) {
    if (r.mediaId == null) continue;
    titles.set(r.mediaId, [...(titles.get(r.mediaId) ?? []), r.releaseTitle]);
  }
  return new Map([...titles].map(([id, t]) => [id, coverOf(t)]));
}

/** The seasons a show's in-flight show-level grab carries, or null when there is none. */
export async function activeShowGrabCover(
  mediaId: number,
): Promise<SeasonCover | null> {
  return (await activeShowGrabCovers([mediaId])).get(mediaId) ?? null;
}

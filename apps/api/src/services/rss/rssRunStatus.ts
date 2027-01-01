import type { Selectable } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { RssRuns } from "@rawkoon/api/db/types";
import { jsonb } from "@rawkoon/api/db/rows";

const HISTORY_MAX = 10;

export interface RssRunStats {
  releases_found: number;
  releases_grabbed: number;
  /** Grabs where AI Provider chose the release (RSS auto-grab only). */
  releases_grabbed_by_ai: number;
  indexers: { name: string; releases_found: number }[];
}

export interface RssRunResult extends RssRunStats {
  status: "success" | "error";
  started_at: string;
  completed_at: string;
  error: string | null;
}

function mapRow(row: Selectable<RssRuns>): RssRunResult {
  return {
    status: row.status as "success" | "error",
    started_at: row.startedAt.toISOString(),
    completed_at: row.completedAt.toISOString(),
    error: row.error,
    releases_found: row.releasesFound,
    releases_grabbed: row.releasesGrabbed,
    releases_grabbed_by_ai: row.releasesGrabbedByAi,
    indexers: row.indexers as { name: string; releases_found: number }[],
  };
}

export async function saveRssRunResult(result: RssRunResult): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("rssRuns")
      .values({
        status: result.status,
        startedAt: new Date(result.started_at),
        completedAt: new Date(result.completed_at),
        error: result.error,
        releasesFound: result.releases_found,
        releasesGrabbed: result.releases_grabbed,
        releasesGrabbedByAi: result.releases_grabbed_by_ai,
        indexers: jsonb(result.indexers),
      })
      .execute();

    // Prune history beyond HISTORY_MAX entries.
    await trx
      .deleteFrom("rssRuns")
      .where("id", "in", (eb) =>
        eb
          .selectFrom("rssRuns")
          .select("id")
          .orderBy("completedAt", "desc")
          .orderBy("id", "desc")
          .offset(HISTORY_MAX),
      )
      .execute();
  });
}

export async function getLastRssRun(): Promise<RssRunResult | null> {
  const row = await db
    .selectFrom("rssRuns")
    .selectAll()
    .orderBy("completedAt", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  return row ? mapRow(row) : null;
}

export async function getRssRunHistory(): Promise<RssRunResult[]> {
  const rows = await db
    .selectFrom("rssRuns")
    .selectAll()
    .orderBy("completedAt", "desc")
    .orderBy("id", "desc")
    .limit(HISTORY_MAX)
    .execute();
  return rows.map(mapRow);
}

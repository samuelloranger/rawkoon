import { statfs } from "node:fs/promises";

import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";
import type { AiringState } from "@rawkoon/shared/types";
import { buildLibraryStatsResponse } from "@rawkoon/api/routes/library/libraryStats";

/**
 * Capacity/free bytes of the volume holding the library, or nulls when no path
 * is configured or it can't be read. Movies and shows usually share one volume,
 * so the movies path (then shows) is enough for a headline figure.
 */
async function readDiskUsage(): Promise<{
  disk_total_bytes: number | null;
  disk_free_bytes: number | null;
}> {
  const settings = await db
    .selectFrom("media_settings")
    .select([
      "movies_library_path as moviesLibraryPath",
      "shows_library_path as showsLibraryPath",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  const path =
    settings?.moviesLibraryPath?.trim() || settings?.showsLibraryPath?.trim();
  if (!path) return { disk_total_bytes: null, disk_free_bytes: null };
  try {
    const fs = await statfs(path);
    return {
      disk_total_bytes: Number(fs.blocks * fs.bsize),
      disk_free_bytes: Number(fs.bavail * fs.bsize),
    };
  } catch {
    return { disk_total_bytes: null, disk_free_bytes: null };
  }
}

/** Counts per type, stored status and airing state. */
function foldAiringStates(
  rows: {
    type: string;
    status: string;
    tmdbStatus: string | null;
    count: number;
  }[],
): {
  type: string;
  status: string;
  airing_state: AiringState | null;
  count: number;
}[] {
  const folded = new Map<
    string,
    {
      type: string;
      status: string;
      airing_state: AiringState | null;
      count: number;
    }
  >();
  for (const r of rows) {
    const airing_state = airingStateOf(r);
    const key = `${r.type}\u0000${r.status}\u0000${airing_state}`;
    const entry = folded.get(key);
    if (entry) entry.count += r.count;
    else
      folded.set(key, {
        type: r.type,
        status: r.status,
        airing_state,
        count: r.count,
      });
  }
  return [...folded.values()];
}

export async function getLibraryStatsWithDisk(): Promise<
  ReturnType<typeof buildLibraryStatsResponse> &
    Awaited<ReturnType<typeof readDiskUsage>>
> {
  const [typeStatusRows, tmdbStatusRows, files, disk] = await Promise.all([
    db
      .selectFrom("library_media")
      .select([
        "type",
        "status",
        "tmdb_status as tmdbStatus",
        (eb) => eb.fn.countAll().as("count"),
      ])
      .groupBy(["type", "status", "tmdb_status"])
      .execute()
      .then((rows) => rows.map((r) => ({ ...r, count: Number(r.count) }))),
    db
      .selectFrom("library_media")
      .select([
        "tmdb_status as tmdbStatus",
        (eb) => eb.fn.countAll().as("count"),
      ])
      .where("type", "=", "show")
      .groupBy("tmdb_status")
      .execute(),
    // ::bigint — SUM(bigint) yields NUMERIC, which would leak into
    // buildLibraryStatsResponse's bigint arithmetic and corrupt the storage total.
    sql<{ resolution: number | null; size_bytes: bigint }>`
      SELECT resolution, SUM(size_bytes)::bigint AS size_bytes
      FROM media_files
      GROUP BY resolution
    `
      .execute(db)
      .then((result) => result.rows),
    readDiskUsage(),
  ]);

  const stats = buildLibraryStatsResponse({
    byTypeStatus: foldAiringStates(typeStatusRows),
    byTmdbStatus: tmdbStatusRows.map((r) => ({
      tmdb_status: r.tmdbStatus,
      count: Number(r.count),
    })),
    files: files.map((f) => ({
      resolution: f.resolution,
      size_bytes: f.size_bytes,
    })),
  });

  return { ...stats, ...disk };
}

export async function listLanguageTags(): Promise<string[]> {
  const { rows } = await sql<{ tag: string }>`
    SELECT DISTINCT UNNEST(language_tags) AS tag FROM media_files
  `.execute(db);
  const tags = rows.map((r) => r.tag).filter(Boolean);
  const order: Record<string, number> = {
    EN: 0,
    VFQ: 1,
    VFF: 2,
    VFI: 3,
    FR: 4,
  };
  tags.sort((a, b) => {
    const ai = order[a] ?? 100;
    const bi = order[b] ?? 100;
    if (ai !== bi) return ai - bi;
    return a.localeCompare(b);
  });
  return tags;
}

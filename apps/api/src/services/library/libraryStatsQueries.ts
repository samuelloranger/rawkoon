import { statfs } from "node:fs/promises";

import { db } from "@rawkoon/api/db/client";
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
  const settings = await db.orm.public.MediaSettings.whereUnique({
    id: 1,
  }).first();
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
    _count: number;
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
    if (entry) entry.count += r._count;
    else
      folded.set(key, {
        type: r.type,
        status: r.status,
        airing_state,
        count: r._count,
      });
  }
  return [...folded.values()];
}

export async function getLibraryStatsWithDisk(): Promise<
  ReturnType<typeof buildLibraryStatsResponse> &
    Awaited<ReturnType<typeof readDiskUsage>>
> {
  const [typeStatusRows, tmdbStatusRows, files, disk] = await Promise.all([
    db.orm.public.LibraryMedia.groupBy("type", "status", "tmdbStatus")
      .aggregate((a) => ({ n: a.count() }))
      .then((rows) =>
        rows.map((r) => ({
          type: r.type,
          status: r.status,
          tmdbStatus: r.tmdbStatus,
          _count: r.n,
        })),
      ),
    db.orm.public.LibraryMedia.where({ type: "show" })
      .groupBy("tmdbStatus")
      .aggregate((a) => ({ n: a.count() }))
      .then((rows) =>
        rows.map((r) => ({ tmdbStatus: r.tmdbStatus, _count: r.n })),
      ),
    // ::bigint — SUM(bigint) yields NUMERIC, which Prisma maps to Decimal;
    // Decimal leaking into buildLibraryStatsResponse's bigint arithmetic
    // corrupts the storage total (digit concatenation, then the
    // MAX_SAFE_INTEGER clamp shows ~8192 TB).
    db.query(
      db.raw.sql`
      SELECT resolution, SUM(size_bytes)::bigint AS size_bytes
      FROM media_files
      GROUP BY resolution
    `
        .returnsRow({
          resolution: db.sql.public.media_files.columns.resolution,
          size_bytes: "pg/int8@1",
        })
        .build(),
    ),
    readDiskUsage(),
  ]);

  const stats = buildLibraryStatsResponse({
    byTypeStatus: foldAiringStates(typeStatusRows),
    byTmdbStatus: tmdbStatusRows.map((r) => ({
      tmdb_status: r.tmdbStatus,
      count: r._count,
    })),
    files: files.map((f) => ({
      resolution: f.resolution,
      size_bytes: f.size_bytes,
    })),
  });

  return { ...stats, ...disk };
}

export async function listLanguageTags(): Promise<string[]> {
  const rows = await db.query(
    db.raw.sql`SELECT DISTINCT UNNEST(language_tags) AS tag FROM media_files`
      .returnsRow({ tag: "pg/text@1" })
      .build(),
  );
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

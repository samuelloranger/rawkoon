import { sql } from "kysely";
import { jsonArrayFrom } from "@rawkoon/api/db/nested";
import { jsonTimestamp } from "@rawkoon/api/db/createKysely";
import { db } from "@rawkoon/api/db/kysely";
import type { ExportLibraryResponse, ExportMedia } from "@rawkoon/shared/types";

export async function buildLibraryExport(
  page: number,
  limit: number,
): Promise<ExportLibraryResponse> {
  const rows = await db
    .selectFrom("libraryMedia as m")
    .select([
      "m.id",
      "m.tmdbId",
      "m.type",
      "m.title",
      "m.originalTitle",
      "m.originalLanguage",
      "m.year",
      "m.overview",
      "m.posterUrl",
      "m.overrides",
      "m.updatedAt",
    ])
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("mediaFiles as f")
          .leftJoin("libraryEpisodes as e", "e.id", "f.episodeId")
          .select((f) => [
            "f.id",
            "f.episodeId as episode_id",
            "e.season",
            "e.episode",
            "f.filePath as file_path",
            "f.fileName as file_name",
            f.cast<string>("f.sizeBytes", "text").as("size_bytes"),
            "f.durationSecs as duration_secs",
            "f.releaseGroup as release_group",
            "f.source",
            "f.resolution",
            "f.videoCodec as video_codec",
            "f.videoProfile as video_profile",
            "f.hdrFormat as hdr_format",
            "f.bitDepth as bit_depth",
            "f.width",
            "f.height",
            "f.frameRate as frame_rate",
            "f.audioFormat as audio_format",
            "f.audioTracks as audio_tracks",
            "f.subtitleTracks as subtitle_tracks",
            f.fn
              .coalesce("f.languageTags", sql<string[]>`'{}'`)
              .as("language_tags"),
          ])
          .whereRef("f.mediaId", "=", "m.id")
          .orderBy("f.id"),
      ).as("files"),
      jsonArrayFrom(
        eb
          .selectFrom("libraryEpisodes as e")
          .select([
            "e.id",
            "e.season",
            "e.episode",
            "e.airDate as air_date",
            "e.status",
          ])
          .whereRef("e.mediaId", "=", "m.id")
          .where("m.type", "=", "show")
          .orderBy("e.season")
          .orderBy("e.episode"),
      ).as("episodes"),
      jsonArrayFrom(
        eb
          .selectFrom("downloadHistory as d")
          .select((d) => [
            "d.releaseTitle as release_title",
            "d.torrentHash as torrent_hash",
            "d.indexer",
            "d.season",
            "d.episodeId as episode_id",
            d.ref("d.completedAt").$notNull().as("completed_at"),
          ])
          .whereRef("d.mediaId", "=", "m.id")
          .where("d.completedAt", "is not", null)
          .where("d.failed", "=", false)
          .orderBy("d.completedAt", "desc"),
      ).as("downloads"),
    ])
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("mediaFiles as f")
          .select("f.id")
          .whereRef("f.mediaId", "=", "m.id"),
      ),
    )
    .orderBy("m.id")
    .offset((page - 1) * limit)
    // One extra row tells us whether another page exists.
    .limit(limit + 1)
    .execute();

  const items: ExportMedia[] = rows.slice(0, limit).map((row) => {
    const ov = (row.overrides ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      tmdb_id: row.tmdbId,
      type: row.type,
      original_title: row.originalTitle,
      original_language: row.originalLanguage,
      title: typeof ov.title === "string" ? ov.title : row.title,
      year: typeof ov.year === "number" ? ov.year : row.year,
      overview: typeof ov.overview === "string" ? ov.overview : row.overview,
      poster_url:
        typeof ov.poster_url === "string" ? ov.poster_url : row.posterUrl,
      updated_at: row.updatedAt.toISOString(),
      files: row.files,
      episodes: row.episodes,
      downloads: row.downloads.map((d) => ({
        ...d,
        completed_at: jsonTimestamp(d.completed_at).toISOString(),
      })),
    };
  });

  return { items, page, limit, has_more: rows.length > limit };
}

import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { jsonTimestamp } from "@rawkoon/api/db/createKysely";
import { db } from "@rawkoon/api/db/kysely";
import type { ExportLibraryResponse, ExportMedia } from "@rawkoon/shared/types";

export async function buildLibraryExport(
  page: number,
  limit: number,
): Promise<ExportLibraryResponse> {
  const rows = await db
    .selectFrom("library_media as m")
    .select([
      "m.id",
      "m.tmdb_id",
      "m.type",
      "m.title",
      "m.original_title",
      "m.original_language",
      "m.year",
      "m.overview",
      "m.poster_url",
      "m.overrides",
      "m.updated_at",
    ])
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("media_files as f")
          .leftJoin("library_episodes as e", "e.id", "f.episode_id")
          .select((f) => [
            "f.id",
            "f.episode_id",
            "e.season",
            "e.episode",
            "f.file_path",
            "f.file_name",
            f.cast<string>("f.size_bytes", "text").as("size_bytes"),
            "f.duration_secs",
            "f.release_group",
            "f.source",
            "f.resolution",
            "f.video_codec",
            "f.video_profile",
            "f.hdr_format",
            "f.bit_depth",
            "f.width",
            "f.height",
            "f.frame_rate",
            "f.audio_format",
            "f.audio_tracks",
            "f.subtitle_tracks",
            f.fn
              .coalesce("f.language_tags", sql<string[]>`'{}'`)
              .as("language_tags"),
          ])
          .whereRef("f.media_id", "=", "m.id")
          .orderBy("f.id"),
      ).as("files"),
      jsonArrayFrom(
        eb
          .selectFrom("library_episodes as e")
          .select(["e.id", "e.season", "e.episode", "e.air_date", "e.status"])
          .whereRef("e.media_id", "=", "m.id")
          .where("m.type", "=", "show")
          .orderBy("e.season")
          .orderBy("e.episode"),
      ).as("episodes"),
      jsonArrayFrom(
        eb
          .selectFrom("download_history as d")
          .select((d) => [
            "d.release_title",
            "d.torrent_hash",
            "d.indexer",
            "d.season",
            "d.episode_id",
            d.ref("d.completed_at").$notNull().as("completed_at"),
          ])
          .whereRef("d.media_id", "=", "m.id")
          .where("d.completed_at", "is not", null)
          .where("d.failed", "=", false)
          .orderBy("d.completed_at", "desc"),
      ).as("downloads"),
    ])
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("media_files as f")
          .select("f.id")
          .whereRef("f.media_id", "=", "m.id"),
      ),
    )
    .orderBy("m.id")
    .offset((page - 1) * limit)
    // One extra row tells us whether another page exists.
    .limit(limit + 1)
    .execute();

  const items: ExportMedia[] = rows
    .slice(0, limit)
    .map(({ overrides, ...row }) => {
      const ov = (overrides ?? {}) as Record<string, unknown>;
      return {
        ...row,
        title: typeof ov.title === "string" ? ov.title : row.title,
        year: typeof ov.year === "number" ? ov.year : row.year,
        overview: typeof ov.overview === "string" ? ov.overview : row.overview,
        poster_url:
          typeof ov.poster_url === "string" ? ov.poster_url : row.poster_url,
        updated_at: row.updated_at.toISOString(),
        downloads: row.downloads.map((d) => ({
          ...d,
          completed_at: jsonTimestamp(d.completed_at).toISOString(),
        })),
      };
    });

  return { items, page, limit, has_more: rows.length > limit };
}

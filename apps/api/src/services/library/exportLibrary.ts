import { db } from "@rawkoon/api/db/client";
import type { ExportLibraryResponse, ExportMedia } from "@rawkoon/shared/types";

export async function buildLibraryExport(
  page: number,
  limit: number,
): Promise<ExportLibraryResponse> {
  const rows = await db.orm.public.LibraryMedia.where((m) => m.files.some())
    .orderBy((m) => m.id.asc())
    .offset((page - 1) * limit)
    // One extra row tells us whether another page exists.
    .limit(limit + 1)
    .select(
      "id",
      "tmdbId",
      "type",
      "title",
      "originalTitle",
      "originalLanguage",
      "year",
      "overview",
      "posterUrl",
      "overrides",
      "updatedAt",
    )
    .include("files", (f) =>
      f
        .orderBy((x) => x.id.asc())
        .select(
          "id",
          "episodeId",
          "filePath",
          "fileName",
          "sizeBytes",
          "durationSecs",
          "releaseGroup",
          "source",
          "resolution",
          "videoCodec",
          "videoProfile",
          "hdrFormat",
          "bitDepth",
          "width",
          "height",
          "frameRate",
          "audioFormat",
          "audioTracks",
          "subtitleTracks",
          "languageTags",
        )
        .include("episode", (e) => e.select("season", "episode")),
    )
    .include("episodes", (e) =>
      e
        .orderBy((x) => x.season.asc())
        .orderBy((x) => x.episode.asc())
        .select("id", "season", "episode", "airDate", "status"),
    )
    .include("downloadHistories", (d) =>
      d
        .where((x) => x.completedAt.isNotNull())
        .where({ failed: false })
        .orderBy((x) => x.completedAt.desc())
        .select(
          "releaseTitle",
          "torrentHash",
          "indexer",
          "season",
          "episodeId",
          "completedAt",
        ),
    )
    .all();

  const hasMore = rows.length > limit;
  const items: ExportMedia[] = rows.slice(0, limit).map((row) => {
    const ov = (row.overrides ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      tmdb_id: row.tmdbId,
      type: row.type,
      title: typeof ov.title === "string" ? ov.title : row.title,
      original_title: row.originalTitle,
      original_language: row.originalLanguage,
      year: typeof ov.year === "number" ? ov.year : row.year,
      overview: typeof ov.overview === "string" ? ov.overview : row.overview,
      poster_url:
        typeof ov.poster_url === "string" ? ov.poster_url : row.posterUrl,
      updated_at: row.updatedAt.toISOString(),
      files: row.files.map((f) => ({
        id: f.id,
        episode_id: f.episodeId,
        season: f.episode?.season ?? null,
        episode: f.episode?.episode ?? null,
        file_path: f.filePath,
        file_name: f.fileName,
        size_bytes: f.sizeBytes.toString(),
        duration_secs: f.durationSecs,
        release_group: f.releaseGroup,
        source: f.source,
        resolution: f.resolution,
        video_codec: f.videoCodec,
        video_profile: f.videoProfile,
        hdr_format: f.hdrFormat,
        bit_depth: f.bitDepth,
        width: f.width,
        height: f.height,
        frame_rate: f.frameRate,
        audio_format: f.audioFormat,
        audio_tracks: f.audioTracks,
        subtitle_tracks: f.subtitleTracks,
        language_tags: [...f.languageTags],
      })),
      episodes:
        row.type === "show"
          ? row.episodes.map((e) => ({
              id: e.id,
              season: e.season,
              episode: e.episode,
              air_date: e.airDate,
              status: e.status,
            }))
          : [],
      downloads: row.downloadHistories.flatMap((d) =>
        d.completedAt
          ? [
              {
                release_title: d.releaseTitle,
                torrent_hash: d.torrentHash,
                indexer: d.indexer,
                season: d.season,
                episode_id: d.episodeId,
                completed_at: d.completedAt.toISOString(),
              },
            ]
          : [],
      ),
    };
  });

  return { items, page, limit, has_more: hasMore };
}

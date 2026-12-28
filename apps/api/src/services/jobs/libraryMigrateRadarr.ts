import { classifyLanguageTags, type LibraryAudioTrack } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb, toColumns } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";
import {
  scanMediaInfo,
  remapPath,
} from "@rawkoon/api/utils/medias/mediainfoScanner";
import { parseFilenameMetadata } from "@rawkoon/api/utils/medias/filenameParser";
import {
  pickDigitalRelease,
  sortTitleFromName,
} from "@rawkoon/api/utils/medias/libraryHelpers";
import {
  buildAudioTracksFromArr,
  buildSubtitleTracksFromArr,
  fileQualityScore,
  normalizeHdrFormat,
  normalizeVideoCodec,
  tmdbFetch,
} from "@rawkoon/api/services/jobs/libraryMigrateArrHelpers";
import type {
  LibraryMigrateContext,
  RadarrMovie,
} from "@rawkoon/api/services/jobs/libraryMigrateTypes";

export async function migrateFromRadarr(
  radarrUrl: string,
  radarrApiKey: string,
  ctx: LibraryMigrateContext,
): Promise<void> {
  const {
    tmdbConfig,
    defaultMovieQualityProfileId,
    region,
    progress,
    result,
    push,
  } = ctx;
  const radarrErrors: string[] = [];
  result.radarr = {
    imported: 0,
    already_existed: 0,
    skipped: 0,
    files_scanned: 0,
    errors: radarrErrors,
  };

  try {
    const moviesRes = await fetch(`${radarrUrl}/api/v3/movie`, {
      headers: { "X-Api-Key": radarrApiKey },
      signal: AbortSignal.timeout(30_000),
    });
    if (!moviesRes.ok) throw new Error(`Radarr responded ${moviesRes.status}`);
    const movies = (await moviesRes.json()) as RadarrMovie[];

    progress.total = movies.length;
    await push();

    for (const movie of movies) {
      progress.current++;
      progress.current_title = movie.title;
      await push();

      try {
        if (!movie.tmdbId) {
          progress.radarr.skipped++;
          result.radarr!.skipped++;
          continue;
        }

        const poster =
          movie.images.find((i) => i.coverType === "poster")?.remoteUrl ?? null;

        const existing = await db
          .selectFrom("library_media")
          .select(["id", "status"])
          .where("tmdb_id", "=", movie.tmdbId)
          .where("type", "=", "movie")
          .executeTakeFirst();

        let digitalReleaseDate: Date | null = null;
        if (tmdbConfig) {
          try {
            const rd = await tmdbFetch<{
              results: Array<{
                iso_3166_1: string;
                release_dates: Array<{
                  type: number;
                  release_date: string;
                }>;
              }>;
            }>(`movie/${movie.tmdbId}/release_dates`, tmdbConfig.api_key);
            digitalReleaseDate = pickDigitalRelease(rd.results, region);
          } catch (e) {
            console.warn(
              `[libraryMigrate] TMDB release_dates movie=${movie.tmdbId}:`,
              e,
            );
          }
        }

        const mediaRow = await db
          .insertInto("library_media")
          .values({
            tmdb_id: movie.tmdbId,
            type: "movie",
            title: movie.title,
            sort_title: sortTitleFromName(movie.title),
            year: movie.year || null,
            status: movie.hasFile ? "downloaded" : "wanted",
            poster_url: poster,
            overview: movie.overview || null,
            digital_release_date: digitalReleaseDate,
            ...(movie.added ? { added_at: new Date(movie.added) } : {}),
            ...(defaultMovieQualityProfileId != null
              ? { quality_profile_id: defaultMovieQualityProfileId }
              : {}),
            updated_at: new Date(),
          })
          .onConflict((oc) =>
            oc.columns(["tmdb_id", "type"]).doUpdateSet({
              title: movie.title,
              year: movie.year || null,
              poster_url: poster,
              status: existing
                ? existing.status === "wanted" ||
                  existing.status === "downloaded"
                  ? movie.hasFile
                    ? "downloaded"
                    : "wanted"
                  : existing.status
                : movie.hasFile
                  ? "downloaded"
                  : "wanted",
              digital_release_date: digitalReleaseDate,
              updated_at: new Date(),
            }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();

        if (existing) {
          progress.radarr.already_existed++;
          result.radarr!.already_existed++;
        } else {
          progress.radarr.imported++;
          result.radarr!.imported++;
        }

        if (movie.hasFile && movie.movieFile) {
          const mf = movie.movieFile;
          const filePath = remapPath(mf.path ?? "");
          const fileName = filePath.split("/").pop() ?? "";
          const fnData = parseFilenameMetadata(fileName);

          const existingFile = await db
            .selectFrom("media_files")
            .select([
              "id",
              "resolution",
              "hdr_format as hdrFormat",
              "bit_depth as bitDepth",
            ])
            .where("media_id", "=", mediaRow.id)
            .limit(1)
            .executeTakeFirst();

          const mi = filePath ? await scanMediaInfo(filePath) : null;

          if (mi) {
            progress.radarr.files_scanned++;
            result.radarr!.files_scanned++;
            const miData = {
              filePath,
              fileName,
              sizeBytes: mi.sizeBytes,
              durationSecs: mi.durationSecs,
              releaseGroup: mf.releaseGroup ?? mi.releaseGroup,
              videoCodec: mi.videoCodec,
              videoProfile: mi.videoProfile,
              width: mi.width,
              height: mi.height,
              frameRate: mi.frameRate,
              bitDepth: mi.bitDepth,
              videoBitrate: mi.videoBitrate,
              hdrFormat: mi.hdrFormat ?? fnData.hdrFormat,
              resolution: mi.resolution ?? fnData.resolution,
              source: mi.source ?? fnData.source,
              audioTracks: mi.audioTracks as object[],
              subtitleTracks: mi.subtitleTracks as object[],
              languageTags: classifyLanguageTags(
                mi.audioTracks as LibraryAudioTrack[],
                null,
              ),
            };
            const columns = toColumns({
              ...miData,
              audioTracks: jsonb(miData.audioTracks as Json),
              subtitleTracks: jsonb(miData.subtitleTracks as Json),
            });
            if (existingFile) {
              if (fileQualityScore(miData) >= fileQualityScore(existingFile)) {
                await db
                  .updateTable("media_files")
                  .set(columns)
                  .where("id", "=", existingFile.id)
                  .returning("id")
                  .executeTakeFirstOrThrow();
              }
            } else {
              await db
                .insertInto("media_files")
                .values({ media_id: mediaRow.id, ...columns })
                .execute();
            }
          } else {
            const arrMi = mf.mediaInfo ?? {};
            const arrAudioTracks = buildAudioTracksFromArr(
              arrMi,
              fileName,
              mf.languages,
            );
            const arrData = {
              filePath,
              fileName,
              sizeBytes: BigInt(mf.size ?? 0),
              releaseGroup: mf.releaseGroup ?? null,
              videoCodec: normalizeVideoCodec(arrMi.videoCodec),
              width: arrMi.width ?? null,
              height: arrMi.height ?? null,
              bitDepth: arrMi.videoBitDepth ?? null,
              hdrFormat:
                normalizeHdrFormat(arrMi.videoDynamicRangeType) ??
                fnData.hdrFormat,
              resolution: fnData.resolution,
              source: fnData.source,
              audioTracks: arrAudioTracks,
              subtitleTracks: buildSubtitleTracksFromArr(arrMi),
              languageTags: classifyLanguageTags(
                arrAudioTracks as LibraryAudioTrack[],
                null,
              ),
            };
            const columns = toColumns({
              ...arrData,
              audioTracks: jsonb(arrData.audioTracks as Json),
              subtitleTracks: jsonb(arrData.subtitleTracks as Json),
            });
            if (existingFile) {
              if (fileQualityScore(arrData) >= fileQualityScore(existingFile)) {
                await db
                  .updateTable("media_files")
                  .set(columns)
                  .where("id", "=", existingFile.id)
                  .returning("id")
                  .executeTakeFirstOrThrow();
              }
            } else {
              await db
                .insertInto("media_files")
                .values({ media_id: mediaRow.id, ...columns })
                .execute();
            }
          }
        }
      } catch (err) {
        progress.radarr.errors++;
        result.radarr!.errors.push(
          `Movie ${movie.title}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } catch (err) {
    result.radarr!.errors.push(
      `Radarr import failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

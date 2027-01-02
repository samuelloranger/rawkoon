import { db } from "@rawkoon/api/db/kysely";
import { setManualMediaStatus } from "@rawkoon/api/services/library/libraryStatus";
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
  tmdbFetch,
  upsertArrMediaFile,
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
          .selectFrom("libraryMedia")
          .select(["id", "status"])
          .where("tmdbId", "=", movie.tmdbId)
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
          .insertInto("libraryMedia")
          .values({
            tmdbId: movie.tmdbId,
            type: "movie",
            title: movie.title,
            sortTitle: sortTitleFromName(movie.title),
            year: movie.year || null,
            status: movie.hasFile ? "downloaded" : "wanted",
            posterUrl: poster,
            overview: movie.overview || null,
            digitalReleaseDate,
            ...(movie.added ? { addedAt: new Date(movie.added) } : {}),
            ...(defaultMovieQualityProfileId != null
              ? { qualityProfileId: defaultMovieQualityProfileId }
              : {}),
            updatedAt: new Date(),
          })
          .onConflict((oc) =>
            oc.columns(["tmdbId", "type"]).doUpdateSet({
              title: movie.title,
              year: movie.year || null,
              posterUrl: poster,
              digitalReleaseDate,
              updatedAt: new Date(),
            }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();

        if (existing) {
          const nextStatus =
            existing.status === "wanted" || existing.status === "downloaded"
              ? movie.hasFile
                ? "downloaded"
                : "wanted"
              : null;
          if (nextStatus && nextStatus !== existing.status) {
            await setManualMediaStatus(mediaRow.id, nextStatus, {
              resolveWanted: false,
              resetSearchAttempts: false,
            });
          }
        }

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
            .selectFrom("mediaFiles")
            .select(["id", "resolution", "hdrFormat", "bitDepth"])
            .where("mediaId", "=", mediaRow.id)
            .limit(1)
            .executeTakeFirst();

          const mi = filePath ? await scanMediaInfo(filePath) : null;

          if (mi) {
            progress.radarr.files_scanned++;
            result.radarr!.files_scanned++;
          }
          await upsertArrMediaFile({
            existingFile,
            mediaId: mediaRow.id,
            filePath,
            fileName,
            releaseGroup: mf.releaseGroup ?? null,
            fnData,
            mi,
            arrFile: mf,
          });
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

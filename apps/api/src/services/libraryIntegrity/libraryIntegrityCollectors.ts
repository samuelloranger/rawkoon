import { mediaFileCount } from "@rawkoon/api/services/library/fileCounts";
import { access } from "node:fs/promises";
import type { LibraryHealthIssue } from "@rawkoon/shared";
import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
import { collectEpisodeNumberMismatches } from "@rawkoon/api/services/libraryIntegrity/libraryIntegrityEpisodeCollectors";

const STALE_TMDB_STATUS_MS = 7 * 24 * 60 * 60 * 1000;
const FILE_CHECK_BATCH = 20;
/** Rows loaded per DB page for large-table scans */
const DB_PAGE_SIZE = 500;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function collectDownloadedMediaWithoutFiles(): Promise<
  LibraryHealthIssue[]
> {
  const issues: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const rows = await db
      .selectFrom("libraryMedia")
      .select([
        "id",
        "tmdbId",
        "type",
        "title",
        (eb) => mediaFileCount(eb).as("fileCount"),
      ])
      .where("status", "=", "downloaded")
      .$if(cursor !== undefined, (q) => q.where("id", ">", cursor!.id))
      .orderBy("id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (rows.length === 0) break;

    for (const row of rows) {
      if (Number(row.fileCount) === 0) {
        issues.push({
          kind: "downloaded_media_without_files",
          media_id: row.id,
          tmdb_id: row.tmdbId,
          title: row.title,
          media_type: row.type,
          detail: `${row.type} "${row.title}" is downloaded but has no MediaFile records.`,
        });
      }
    }

    cursor = { id: rows[rows.length - 1]!.id };
  }

  return issues;
}

async function collectDownloadedEpisodesWithoutFiles(): Promise<
  LibraryHealthIssue[]
> {
  const issues: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const rows = await db
      .selectFrom("libraryEpisodes as e")
      .innerJoin("libraryMedia as m", "m.id", "e.mediaId")
      .select([
        "e.id",
        "e.season",
        "e.episode",
        "e.tmdbEpisodeId",
        "m.id as mediaId",
        "m.tmdbId as mediaTmdbId",
        "m.title as mediaTitle",
        (eb) =>
          eb
            .selectFrom("mediaFiles")
            .select((e) => e.fn.countAll().as("n"))
            .whereRef("mediaFiles.episodeId", "=", "e.id")
            .as("fileCount"),
      ])
      .where("e.status", "=", "downloaded")
      .$if(cursor !== undefined, (q) => q.where("e.id", ">", cursor!.id))
      .orderBy("e.id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (rows.length === 0) break;

    for (const row of rows) {
      if (Number(row.fileCount) === 0) {
        issues.push({
          kind: "downloaded_episode_without_files",
          media_id: row.mediaId,
          episode_id: row.id,
          tmdb_id: row.mediaTmdbId,
          tmdb_episode_id: row.tmdbEpisodeId ?? undefined,
          title: row.mediaTitle,
          media_type: "show",
          season: row.season,
          episode: row.episode,
          detail: `"${row.mediaTitle}" S${row.season}E${row.episode} is downloaded but has no MediaFile records.`,
        });
      }
    }

    cursor = { id: rows[rows.length - 1]!.id };
  }

  return issues;
}

async function collectMissingFilePaths(): Promise<LibraryHealthIssue[]> {
  const missing: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const files = await db
      .selectFrom("mediaFiles as f")
      .leftJoin("libraryMedia as m", "m.id", "f.mediaId")
      .leftJoin("libraryEpisodes as e", "e.id", "f.episodeId")
      .select([
        "f.id",
        "f.filePath",
        "m.id as mediaId",
        "m.tmdbId as mediaTmdbId",
        "m.title as mediaTitle",
        "m.type as mediaType",
        "e.id as episodeId",
        "e.season as episodeSeason",
        "e.episode as episodeNumber",
        "e.tmdbEpisodeId as episodeTmdbEpisodeId",
      ])
      .$if(cursor !== undefined, (q) => q.where("f.id", ">", cursor!.id))
      .orderBy("f.id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (files.length === 0) break;

    for (let i = 0; i < files.length; i += FILE_CHECK_BATCH) {
      const batch = files.slice(i, i + FILE_CHECK_BATCH);
      const results = await Promise.all(
        batch.map(async (file) => ({
          file,
          exists: await fileExists(file.filePath),
        })),
      );
      for (const { file, exists } of results) {
        if (!exists) {
          missing.push({
            kind: "missing_file_path",
            media_id: file.mediaId ?? undefined,
            episode_id: file.episodeId ?? undefined,
            media_file_id: file.id,
            tmdb_id: file.mediaTmdbId ?? undefined,
            tmdb_episode_id: file.episodeTmdbEpisodeId ?? undefined,
            title: file.mediaTitle ?? undefined,
            media_type: file.mediaType ?? undefined,
            season: file.episodeSeason ?? undefined,
            episode: file.episodeNumber ?? undefined,
            path: file.filePath,
            detail: `MediaFile ${file.id} points to a missing path: ${file.filePath}`,
          });
        }
      }
    }

    cursor = { id: files[files.length - 1]!.id };
  }

  return missing;
}

async function collectStaleTmdbStatuses(): Promise<LibraryHealthIssue[]> {
  const cutoff = new Date(Date.now() - STALE_TMDB_STATUS_MS);
  const issues: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const rows = await db
      .selectFrom("libraryMedia")
      .select([
        "id",
        "tmdbId",
        "title",
        "type",
        "tmdbStatus",
        "tmdbStatusRefreshedAt",
      ])
      .where("type", "=", "show")
      .where((eb) =>
        eb.or([
          eb("tmdbStatusRefreshedAt", "is", null),
          eb("tmdbStatusRefreshedAt", "<", cutoff),
        ]),
      )
      .$if(cursor !== undefined, (q) => q.where("id", ">", cursor!.id))
      .orderBy("id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (rows.length === 0) break;

    for (const row of rows) {
      issues.push({
        kind: "stale_tmdb_status",
        media_id: row.id,
        tmdb_id: row.tmdbId,
        title: row.title,
        media_type: row.type,
        tmdb_status: row.tmdbStatus,
        tmdb_status_refreshed_at:
          row.tmdbStatusRefreshedAt?.toISOString() ?? null,
        detail: `"${row.title}" TMDB status has not been refreshed in more than 7 days.`,
      });
    }

    cursor = { id: rows[rows.length - 1]!.id };
  }

  return issues;
}

/**
 * Books are gated on the feature flag rather than on row counts: a movies-only
 * install should neither pay for these scans nor be shown book rows it has no
 * pages for.
 */
async function booksEnabled(): Promise<boolean> {
  const settings = await db
    .selectFrom("appSettings")
    .select("booksEnabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  return settings?.booksEnabled === true;
}

/**
 * An edition marked downloaded with no BookFile rows — the book analogue of
 * collectDownloadedMediaWithoutFiles. Usually means an import reported success
 * but wrote nothing, which the library UI cannot show on its own.
 */
export async function collectDownloadedBookEditionsWithoutFiles(): Promise<
  LibraryHealthIssue[]
> {
  if (!(await booksEnabled())) return [];

  const issues: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const rows = await db
      .selectFrom("bookEditions as be")
      .innerJoin("libraryBooks as b", "b.id", "be.bookId")
      .select([
        "be.id",
        "be.kind",
        "b.id as bookId",
        "b.title as bookTitle",
        (eb) =>
          eb
            .selectFrom("bookFiles")
            .select((e) => e.fn.countAll().as("n"))
            .whereRef("bookFiles.editionId", "=", "be.id")
            .as("fileCount"),
      ])
      .where("be.status", "=", "downloaded")
      .$if(cursor !== undefined, (q) => q.where("be.id", ">", cursor!.id))
      .orderBy("be.id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (rows.length === 0) break;

    for (const row of rows) {
      if (Number(row.fileCount) === 0) {
        issues.push({
          kind: "downloaded_book_edition_without_files",
          book_id: row.bookId,
          book_edition_id: row.id,
          edition_kind: row.kind,
          title: row.bookTitle,
          detail: `${row.kind} "${row.bookTitle}" is downloaded but has no BookFile records.`,
        });
      }
    }

    cursor = { id: rows[rows.length - 1]!.id };
  }

  return issues;
}

/** BookFile rows whose path has vanished from disk. */
export async function collectMissingBookFilePaths(): Promise<
  LibraryHealthIssue[]
> {
  if (!(await booksEnabled())) return [];

  const missing: LibraryHealthIssue[] = [];
  let cursor: { id: number } | undefined;

  for (;;) {
    const files = await db
      .selectFrom("bookFiles as f")
      .innerJoin("bookEditions as be", "be.id", "f.editionId")
      .innerJoin("libraryBooks as b", "b.id", "be.bookId")
      .select([
        "f.id",
        "f.filePath",
        "be.id as editionId",
        "be.kind as editionKind",
        "b.id as bookId",
        "b.title as bookTitle",
      ])
      .$if(cursor !== undefined, (q) => q.where("f.id", ">", cursor!.id))
      .orderBy("f.id", "asc")
      .limit(DB_PAGE_SIZE)
      .execute();

    if (files.length === 0) break;

    for (let i = 0; i < files.length; i += FILE_CHECK_BATCH) {
      const batch = files.slice(i, i + FILE_CHECK_BATCH);
      const results = await Promise.all(
        batch.map(async (file) => ({
          file,
          exists: await fileExists(file.filePath),
        })),
      );
      for (const { file, exists } of results) {
        if (!exists) {
          missing.push({
            kind: "missing_book_file_path",
            book_id: file.bookId,
            book_edition_id: file.editionId,
            book_file_id: file.id,
            edition_kind: file.editionKind,
            title: file.bookTitle,
            path: file.filePath,
            detail: `BookFile ${file.id} points to a missing path: ${file.filePath}`,
          });
        }
      }
    }

    cursor = { id: files[files.length - 1]!.id };
  }

  return missing;
}

export async function collectLibraryIntegrityIssues(): Promise<{
  issues: LibraryHealthIssue[];
  warnings: string[];
}> {
  const warnings: string[] = [];
  const [
    downloadedMediaWithoutFiles,
    downloadedEpisodesWithoutFiles,
    missingFilePaths,
    staleTmdbStatuses,
    episodeNumberMismatches,
    downloadedBookEditionsWithoutFiles,
    missingBookFilePaths,
  ] = await Promise.all([
    collectDownloadedMediaWithoutFiles(),
    collectDownloadedEpisodesWithoutFiles(),
    collectMissingFilePaths(),
    collectStaleTmdbStatuses(),
    collectEpisodeNumberMismatches(warnings),
    collectDownloadedBookEditionsWithoutFiles(),
    collectMissingBookFilePaths(),
  ]);

  return {
    issues: [
      ...downloadedMediaWithoutFiles,
      ...downloadedEpisodesWithoutFiles,
      ...missingFilePaths,
      ...staleTmdbStatuses,
      ...episodeNumberMismatches,
      ...downloadedBookEditionsWithoutFiles,
      ...missingBookFilePaths,
    ],
    warnings,
  };
}

import { readdir, stat, unlink } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { isAudiobookFormat } from "@rawkoon/api/utils/books/bookReleaseParser";
import {
  formatForPath,
  readEbookMetadata,
} from "@rawkoon/api/utils/books/ebookMetadata";
import { scanMediaInfo } from "@rawkoon/api/utils/medias/mediainfoScanner";
import type { BookEditionKind, BookFormat } from "@rawkoon/shared/types";

/** Junk that ships alongside real book files and must never be imported. */
export const DISCARD_EXT = new Set([
  ".nfo",
  ".txt",
  ".cue",
  ".sfv",
  ".md5",
  ".url",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
]);

export const SAMPLE_RE = /\bsample\b/i;

const MAX_WALK_ENTRIES = 5000;

export type BookKeeper = { path: string; format: BookFormat };

/** Recursively collect candidate book files under a path. */
export async function collectFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const queue: string[] = [root];

  let visited = 0;
  while (queue.length > 0 && visited < MAX_WALK_ENTRIES) {
    const current = queue.shift();
    if (!current) break;
    visited++;

    let st: Awaited<ReturnType<typeof stat>>;
    try {
      st = await stat(current);
    } catch {
      continue;
    }

    if (st.isFile()) {
      found.push(current);
      continue;
    }
    if (!st.isDirectory()) continue;

    let entries: string[];
    try {
      entries = await readdir(current);
    } catch {
      continue;
    }
    for (const e of entries) queue.push(join(current, e));
  }

  return found;
}

/**
 * Load an edition with the settings and library root its kind imports into.
 * `error` is set when either is missing, mirroring what both import and
 * rescan report to their callers.
 */
export async function loadEditionContext(editionId: number) {
  const row = await db
    .selectFrom("book_editions")
    .selectAll()
    .where("id", "=", editionId)
    .executeTakeFirst();
  if (!row) return { error: "Edition not found" as const };
  const book = await db
    .selectFrom("library_books")
    .select(["title", "authors", "language", "published_year as publishedYear"])
    .where("id", "=", row.book_id)
    .executeTakeFirstOrThrow();
  const profile =
    row.book_quality_profile_id == null
      ? null
      : await db
          .selectFrom("book_quality_profiles")
          .select("allowed_formats as allowedFormats")
          .where("id", "=", row.book_quality_profile_id)
          .executeTakeFirst();
  const edition = {
    ...camelRow(row),
    book,
    bookQualityProfile: profile ?? null,
  };

  const kind = edition.kind as BookEditionKind;
  // Creates the singleton row on first use; the update is a no-op.
  const settingsRow = await db
    .insertInto("media_settings")
    .values({ id: 1, updated_at: new Date() })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        id: (eb) => eb.ref("excluded.id"),
        updated_at: (eb) => eb.ref("media_settings.updated_at"),
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  const settings = camelRow(settingsRow);
  const libraryRoot =
    kind === "audiobook"
      ? settings.audiobooksLibraryPath
      : settings.booksLibraryPath;
  if (!libraryRoot) {
    return { error: `No ${kind} library path configured` };
  }

  const template =
    kind === "audiobook" ? settings.audiobookTemplate : settings.bookTemplate;
  return { edition, kind, settings, libraryRoot, template };
}

/** Container metadata for one book file: audio probe or ebook language. */
export async function probeBookFile(path: string, format: BookFormat) {
  let durationSecs: number | null = null;
  let audioBitrate: number | null = null;
  let audioCodec: string | null = null;
  let languageTags: string[] = [];

  if (isAudiobookFormat(format)) {
    // Audiobooks reuse mediainfoScanner: MediaInfo handles audio containers
    // properly, and this is the only source of duration and narrator tags,
    // since Google Books exposes neither.
    const info = await scanMediaInfo(path);
    if (info) {
      durationSecs = info.durationSecs;
      const track = info.audioTracks[0];
      if (track) {
        audioBitrate = track.bitrate_kbps;
        audioCodec = track.codec;
      }
      languageTags = info.audioTracks
        .map((t) => t.language)
        .filter((l): l is string => !!l);
    }
  } else {
    const meta = await readEbookMetadata(path);
    if (meta.language) languageTags = [meta.language];
  }

  return { durationSecs, audioBitrate, audioCodec, languageTags };
}

/** A file is a candidate unless it is junk, a sample, or not a book format. */
export function candidateFormat(
  filePath: string,
  kind: BookEditionKind,
): BookFormat | null {
  if (DISCARD_EXT.has(extname(filePath).toLowerCase())) return null;
  // macOS AppleDouble sidecars (._x.epub) carry the real extension but are not books.
  if (basename(filePath).startsWith(".")) return null;
  if (SAMPLE_RE.test(basename(filePath))) return null;
  const format = formatForPath(filePath);
  if (!format) return null;
  if (isAudiobookFormat(format) !== (kind === "audiobook")) return null;
  return format;
}

/**
 * Delete what an upgrade replaced.
 *
 * An upgrade that leaves the old copy in place is not an upgrade: the edition
 * would hold both formats, its aggregated size and duration would count both,
 * and the library would keep growing on every improvement. Mirrors the
 * upgrade cleanup in postProcessorSingle, with one difference — a book edition
 * legitimately holds many files, so the paths just imported are the keep list
 * rather than a single id.
 *
 * A file that cannot be deleted keeps its row: a row with no file is worse
 * than a file with no row, because rescan can find the second and nothing can
 * explain the first.
 */
export async function removeSupersededFiles(
  editionId: number,
  keepPaths: string[],
): Promise<void> {
  const old = await db
    .selectFrom("book_files")
    .select(["id", "file_path as filePath"])
    .where("edition_id", "=", editionId)
    .where("file_path", "not in", keepPaths)
    .execute();

  const removable: number[] = [];
  for (const file of old) {
    try {
      await unlink(file.filePath);
      removable.push(file.id);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        removable.push(file.id);
      } else {
        console.warn(
          `[postProcessBook/upgrade] could not delete superseded file ${file.filePath}:`,
          e,
        );
      }
    }
  }

  if (removable.length > 0) {
    await db.deleteFrom("book_files").where("id", "in", removable).execute();
    console.log(
      `[postProcessBook/upgrade] removed ${removable.length} superseded file(s) from edition ${editionId}`,
    );
  }
}

/**
 * Audiobook narrators as recorded in the files' audio track titles. Best
 * effort: many releases carry nothing, and that is fine — the field stays empty
 * rather than being invented.
 */
export async function collectNarrators(editionId: number): Promise<string[]> {
  const files = await db
    .selectFrom("book_files")
    .select(["file_path as filePath", "format"])
    .where("edition_id", "=", editionId)
    .limit(1)
    .execute();
  const first = files[0];
  if (!first) return [];
  const format = first.format as BookFormat;
  if (!isAudiobookFormat(format)) return [];

  const info = await scanMediaInfo(first.filePath);
  if (!info) return [];
  const titles = info.audioTracks
    .map((t) => t.title)
    .filter((t): t is string => !!t && t.length < 120);
  return [...new Set(titles)];
}

export interface BookFileUpsert {
  editionId: number;
  filePath: string;
  fileName: string;
  sizeBytes: bigint;
  format: BookFormat;
  durationSecs: number | null;
  audioBitrate: number | null;
  audioCodec: string | null;
  languageTags: string[];
  fileDev: string | null;
  fileIno: string | null;
  fileMtimeMs: bigint;
  sha256: string | null;
}

/**
 * Keep BookFile ids stable on repeated scans keyed by path.
 * Chapters and clients reference the id, so rescan must update in place.
 */
export async function upsertBookFile(
  data: BookFileUpsert,
): Promise<{ id: number; existed: boolean }> {
  // Scoped to the edition, not the path alone. The update below writes
  // `editionId`, so a path-only lookup let two editions that point at the same
  // file steal the row from each other: rescanning a duplicate edition moved
  // the row off the real one, and rescanning the real one moved
  // it back. Whichever ran last owned the file and the other looked empty.
  const existing = await db
    .selectFrom("book_files")
    .select("id")
    .where("edition_id", "=", data.editionId)
    .where("file_path", "=", data.filePath)
    .limit(1)
    .executeTakeFirst();

  if (existing) {
    await db
      .updateTable("book_files")
      .set({
        ...toColumns(data),
        scanned_at: new Date(),
        // A scan has no release title to judge, so retail stays unknown.
        is_retail: false,
      })
      .where("id", "=", existing.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: existing.id, existed: true };
  }

  const created = await db
    .insertInto("book_files")
    .values({
      ...toColumns(data),
      // A scan has no release title to judge, so retail stays unknown.
      is_retail: false,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: created.id, existed: false };
}

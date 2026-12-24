import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { listVideoFilesUnder } from "@rawkoon/api/utils/medias/fileIdentifier";
import {
  fingerprintDbFields,
  fingerprintFromStats,
  type FileFingerprint,
  normalizeInode,
  mapPool,
} from "@rawkoon/api/utils/medias/fileFingerprint";
import { parseReleaseTitle } from "@rawkoon/api/utils/medias/filenameParser";
import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";
import { PERF_TIMING_ENABLED } from "@rawkoon/api/services/perf/perfStore";

export const DOWNLOADS_MIN_BYTES = 100 * 1024 * 1024;
const MIN_BYTES = DOWNLOADS_MIN_BYTES;
const CACHE_MS = 30_000;
/** Bound concurrent stat() calls when building the library inode index / downloads walk. */
const FS_STAT_CONCURRENCY = 16;
const DB_WRITE_CONCURRENCY = 8;
/** Cursor page size for full-table media_file sweeps. */
const DB_PAGE_SIZE = 500;

let cachedInodeKeySet: Set<string> | null = null;
let cachedInodeExpiresAt = 0;

/** A stored inode written from a plain (non-bigint) stat: past 2^53 it is a rounded double that matches no file. */
export function isLossyInode(stored: string): boolean {
  const n = Number(stored);
  return Math.abs(n) > Number.MAX_SAFE_INTEGER && String(n) === stored;
}

type InodeRow = { id: number; filePath: string; fileIno: string | null };

/**
 * Library inodes (media and book files) for hardlink detection, cached 30s; stats only rows without a trustworthy
 * persisted inode and backfills them. Inodes only: a remount (mergerfs and other FUSE pools) changes st_dev.
 */
export async function buildLibraryInodeKeySet(
  refresh = false,
): Promise<Set<string>> {
  const now = Date.now();
  if (!refresh && cachedInodeKeySet && cachedInodeExpiresAt > now) {
    return cachedInodeKeySet;
  }

  const keys = new Set<string>();
  const select = [
    "id",
    "file_path as filePath",
    "file_ino as fileIno",
  ] as const;
  const tables = [
    {
      page: (cursor?: { id: number }) =>
        db
          .selectFrom("media_files")
          .select(select)
          .$if(cursor != null, (q) => q.where("id", ">", cursor!.id))
          .orderBy("id", "asc")
          .limit(DB_PAGE_SIZE)
          .execute(),
      backfill: async (id: number, fp: FileFingerprint) => {
        await db
          .updateTable("media_files")
          .set(toColumns(fingerprintDbFields(fp)))
          .where("id", "=", id)
          .returning("id")
          .executeTakeFirstOrThrow();
      },
    },
    {
      page: (cursor?: { id: number }) =>
        db
          .selectFrom("book_files")
          .select(select)
          .$if(cursor != null, (q) => q.where("id", ">", cursor!.id))
          .orderBy("id", "asc")
          .limit(DB_PAGE_SIZE)
          .execute(),
      // Identity only: size/mtime drive the book rescan's changed-file check, so they must not move here.
      backfill: async (id: number, fp: FileFingerprint) => {
        await db
          .updateTable("book_files")
          .set({ file_dev: fp.dev, file_ino: fp.ino })
          .where("id", "=", id)
          .returning("id")
          .executeTakeFirstOrThrow();
      },
    },
  ];

  for (const table of tables) {
    const needStat: InodeRow[] = [];
    // Cursor batches folded into the key set so a large library never materializes every row at once.
    let cursor: { id: number } | undefined;
    for (;;) {
      const batch: InodeRow[] = await table.page(cursor);
      if (batch.length === 0) break;

      for (const row of batch) {
        // Stored values can be bad (Bun 1.3.11 persisted INT64_MAX on pooled filesystems; old book rows were rounded); re-stat rather than poison the key set.
        const storedIno =
          row.fileIno != null && !isLossyInode(row.fileIno)
            ? normalizeInode(BigInt(row.fileIno))
            : null;
        if (storedIno != null) keys.add(storedIno);
        else needStat.push(row);
      }

      if (batch.length < DB_PAGE_SIZE) break;
      cursor = { id: batch[batch.length - 1]!.id };
    }

    const backfills = (
      await mapPool(needStat, FS_STAT_CONCURRENCY, async (row) => {
        try {
          const st = await stat(remapPath(row.filePath), { bigint: true });
          if (!st.isFile()) return null;
          const fp = fingerprintFromStats(st);
          // Null when the inode is untrustworthy; a placeholder key would match every such file.
          if (fp.ino !== null) keys.add(fp.ino);
          return { id: row.id, fp };
        } catch {
          return null;
        }
      })
    ).filter((b): b is NonNullable<typeof b> => b != null);

    if (backfills.length > 0) {
      await mapPool(backfills, DB_WRITE_CONCURRENCY, (b) =>
        table.backfill(b.id, b.fp),
      );
    }
  }

  cachedInodeKeySet = keys;
  cachedInodeExpiresAt = now + CACHE_MS;
  return keys;
}

/**
 * Key of a file that may be hardlinked into the library: its normalized inode, or "?" (never matches) when it has no
 * other link or no usable inode. Requiring a second link narrows, but cannot rule out, an inode-number clash with a
 * library on another disk; that setup cannot hardlink-import anyway, and pooled filesystems use 64-bit inodes.
 */
export function linkedInodeKey(st: {
  nlink: bigint | number;
  ino: bigint;
}): string {
  if (BigInt(st.nlink) < 2n) return "?";
  return normalizeInode(st.ino) ?? "?";
}

export function deriveDownloadsScanRoots(media: {
  moviesLibraryPath: string | null;
  showsLibraryPath: string | null;
  downloadsPath?: string | null;
}): string[] {
  const configured = media.downloadsPath?.trim();
  if (configured) return [resolve(configured.replace(/\/+$/, ""))];

  const roots = new Set<string>();
  const m = media.moviesLibraryPath?.trim();
  const s = media.showsLibraryPath?.trim();
  if (m) roots.add(dirname(resolve(m.replace(/\/+$/, ""))));
  if (s) roots.add(dirname(resolve(s.replace(/\/+$/, ""))));
  return [...roots];
}

/** Library subtrees to exclude from the Downloads walk: the root is `dirname(libraryPath)`, so it contains the library and would flag every library file as imported. */
export function deriveLibraryExcludeRoots(media: {
  moviesLibraryPath: string | null;
  showsLibraryPath: string | null;
}): string[] {
  const out: string[] = [];
  const m = media.moviesLibraryPath?.trim();
  const s = media.showsLibraryPath?.trim();
  if (m) out.push(resolve(m.replace(/\/+$/, "")));
  if (s) out.push(resolve(s.replace(/\/+$/, "")));
  return out;
}

/** True when `candidate` resolves under `root`. */
export function pathIsInsideRoot(candidate: string, root: string): boolean {
  const c = resolve(candidate);
  const r = resolve(root);
  const prefix = r.endsWith("/") ? r : `${r}/`;
  return c === r || c.startsWith(prefix);
}

export function invalidateDownloadsScannerCache(): void {
  // No-op when already cleared, so repeated assigns during a Submit run cost nothing.
  if (cache === undefined) return;
  cache = undefined;
}

export function invalidateLibraryInodeKeySetCache(): void {
  cachedInodeKeySet = null;
  cachedInodeExpiresAt = 0;
}

export type ScanResult = {
  entries: RawDownloadRow[];
  file_operation: "hardlink" | "move";
};

type Cached = ScanResult & { expiresAt: number };
let cache: Cached | undefined;

export type DownloadParsed = {
  title: string | null;
  year: number | null;
  season: number | null;
  episode: number | null;
  quality: string | null;
  codec: string | null;
  release_group: string | null;
  hdr: string | null;
  audio: string[];
  subtitles: string[];
  kind: "movie" | "tv";
};

export type RawDownloadRow = {
  file_path: string;
  file_name: string;
  size_bytes: number;
  modified_at: string;
  dev: number;
  ino: number;
  /** Shares an inode with a library `MediaFile` (hardlink mode only; move mode can't produce it); name is mode-agnostic. */
  is_imported: boolean;
  parsed: DownloadParsed;
};

export function buildParsed(fileNameWithExt: string): DownloadParsed {
  const stem = fileNameWithExt.replace(
    /\.(mkv|mp4|avi|m4v|wmv|ts|m2ts|mov)$/i,
    "",
  );
  const rel = parseReleaseTitle(stem);
  const structure = parseReleaseStructure(stem);

  const season = structure.season;
  const episodeNum = structure.episodes[0] ?? null;
  // Assigning needs an exact episode, so packs stay on the movie flow as before.
  const kind: "movie" | "tv" =
    season != null && episodeNum != null ? "tv" : "movie";
  const title = structure.title.length >= 2 ? structure.title : null;
  const year = structure.year;

  const quality = rel.resolution != null ? `${rel.resolution}p` : null;
  const audio = rel.audio ? [rel.audio] : [];

  return {
    title,
    year,
    season,
    episode: episodeNum,
    quality,
    codec: rel.codec,
    release_group: rel.group,
    hdr: rel.hdr,
    audio,
    subtitles: [],
    kind,
  };
}

async function walkDownloadsOnce(
  roots: string[],
  excludeRoots: string[],
  inodeKeySet: Set<string>,
): Promise<RawDownloadRow[]> {
  const seenPaths = new Set<string>();
  const candidatePaths: string[] = [];

  for (const rootRaw of roots) {
    let videos: string[];
    try {
      videos = await listVideoFilesUnder(remapPath(resolve(rootRaw)));
    } catch {
      continue;
    }

    for (const relPathRaw of videos) {
      const filePath = resolve(relPathRaw);
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);

      // Skip library subtrees: they are the library, not Downloads files.
      if (excludeRoots.some((ex) => pathIsInsideRoot(filePath, ex))) continue;
      candidatePaths.push(filePath);
    }
  }

  const out = (
    await mapPool(candidatePaths, FS_STAT_CONCURRENCY, async (filePath) => {
      let st;
      try {
        // bigint stats: a plain stat rounds inodes over 2^53, so keys wouldn't match the library's and hardlinks would read as not imported.
        st = await stat(remapPath(filePath), { bigint: true });
      } catch {
        return null;
      }

      if (!st.isFile() || BigInt(st.size) < BigInt(MIN_BYTES)) return null;
      if (st.dev === undefined || st.ino === undefined) return null;

      const fileName = basename(filePath);
      const keyStr = linkedInodeKey(st);

      return {
        file_path: filePath,
        file_name: fileName,
        size_bytes:
          typeof st.size === "bigint"
            ? Number(st.size)
            : Math.trunc(Number(st.size)),
        modified_at: st.mtime.toISOString(),
        dev: Number(st.dev),
        ino: Number(st.ino),
        is_imported: inodeKeySet.has(keyStr),
        parsed: buildParsed(fileName),
      } satisfies RawDownloadRow;
    })
  ).filter((row): row is RawDownloadRow => row != null);

  out.sort((a, b) => b.size_bytes - a.size_bytes);
  return out;
}

/** Recursive scan under both Downloads roots (`dirname(library_paths)`), cached 30s unless `refresh`. */
export async function scanDownloads(
  opts: { refresh?: boolean } = {},
): Promise<ScanResult> {
  const now = Date.now();
  if (!opts.refresh && cache && cache.expiresAt > now) {
    return { entries: cache.entries, file_operation: cache.file_operation };
  }

  const settingsRow = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  const settings = settingsRow ? camelRow(settingsRow) : null;
  if (!settings)
    throw new Error("Media settings missing (expected singleton id = 1)");

  const fileOperation: "hardlink" | "move" =
    settings.fileOperation === "move" ? "move" : "hardlink";

  const roots = deriveDownloadsScanRoots(settings);
  if (roots.length === 0) {
    cache = {
      entries: [],
      file_operation: fileOperation,
      expiresAt: now + CACHE_MS,
    };
    return { entries: [], file_operation: fileOperation };
  }

  const excludeRoots = deriveLibraryExcludeRoots(settings);
  const inodeKeySet = await buildLibraryInodeKeySet(opts.refresh);
  // Perf baseline: gated wall-clock log like scheduledTasksWorker's job-duration line.
  const scanStartedAt = PERF_TIMING_ENABLED ? Date.now() : 0;
  const entries = await walkDownloadsOnce(roots, excludeRoots, inodeKeySet);
  if (PERF_TIMING_ENABLED) {
    console.log(
      `[perf] walkDownloadsOnce scanned ${entries.length} files in ${Date.now() - scanStartedAt}ms`,
    );
  }
  cache = {
    entries,
    file_operation: fileOperation,
    expiresAt: now + CACHE_MS,
  };

  return { entries, file_operation: fileOperation };
}

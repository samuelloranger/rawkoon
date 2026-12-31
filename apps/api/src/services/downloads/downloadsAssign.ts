import { link, mkdir, rename, stat, unlink } from "node:fs/promises";
import { copyFileAtomic } from "@rawkoon/api/services/postProcessor/postProcessorHelpers";
import { basename, dirname, extname, join, resolve } from "node:path";

import { db } from "@rawkoon/api/db/kysely";
import { persistMediaAndStatuses } from "@rawkoon/api/services/downloads/downloadsAssignPersist";
import {
  invalidateDownloadsScannerCache,
  invalidateLibraryInodeKeySetCache,
  deriveDownloadsScanRoots,
  pathIsInsideRoot,
  buildLibraryInodeKeySet,
  DOWNLOADS_MIN_BYTES,
  linkedInodeKey,
} from "@rawkoon/api/services/downloads/downloadsScanner";
import { addOrUpdateLibraryFromTmdb } from "@rawkoon/api/services/libraryFromTmdb";
import { emitLibraryUpdate } from "@rawkoon/api/services/libraryEvents";
import { triggerJellyfinLibraryScan } from "@rawkoon/api/services/jellyfin/jellyfinLibraryRefresh";
import {
  parseReleaseSeasonEpisode,
  parseReleaseTitle,
} from "@rawkoon/api/utils/medias/filenameParser";
import {
  renderEpisodeTemplate,
  renderMovieTemplate,
  sanitizeFilenamePart,
  sanitizePathTemplateOutput,
} from "@rawkoon/api/utils/medias/fileTemplate";
import { withKeyedLock } from "@rawkoon/api/utils/keyedLock";
import { normalizeInode } from "@rawkoon/api/utils/medias/fileFingerprint";
import {
  classifyDestination,
  judgePlacement,
  judgeTrackedFile,
  type DestinationClass,
  type FileIdentity,
  type InodeParts,
  type PlacementMethod,
} from "@rawkoon/api/services/downloads/downloadsAssignRules";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";
import { importSubtitleSidecars } from "@rawkoon/api/services/library/importSidecars";

export type AssignDownloadInput = {
  file_path: string;
  tmdb_id: number;
  kind: "movie" | "tv";
  season?: number;
  episode?: number;
};

export type AssignDownloadSuccess = {
  library_media_id: number;
  media_file_id: number;
};

/**
 * Inode identity as exact unsigned decimal strings, normalized the same way as
 * the library side so the two can be compared. Null when the runtime cannot
 * report a trustworthy inode — see normalizeInode.
 */
function asInodeParts(st: import("node:fs").BigIntStats): InodeParts | null {
  const ino = normalizeInode(st.ino);
  if (ino === null) return null;
  return { dev: BigInt.asUintN(64, st.dev).toString(), ino };
}

function qualityFromVideoBasename(videoBase: string) {
  const stem = basename(videoBase, extname(videoBase));
  const pr = parseReleaseTitle(stem);
  return {
    resolution: pr.resolution != null ? `${pr.resolution}p` : null,
    source: pr.source,
    codec: pr.codec,
  };
}

async function mkdirForFile(dstMapped: string): Promise<void> {
  await mkdir(dirname(dstMapped), { recursive: true });
}

/**
 * Returns how the file was placed. The EXDEV fallback copies rather than
 * links, so the destination gets its own inode — the caller needs to know that
 * to avoid reading the expected mismatch as a collision.
 */
async function placeSourceToDestination(
  srcMapped: string,
  dstMapped: string,
  op: "hardlink" | "move",
): Promise<PlacementMethod> {
  if (op === "move") {
    await mkdirForFile(dstMapped);
    try {
      await rename(srcMapped, dstMapped);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EXDEV") {
        await copyFileAtomic(srcMapped, dstMapped);
        await unlink(srcMapped);
        return "copied";
      }
      throw e;
    }
    return "linked";
  }

  await mkdirForFile(dstMapped);
  try {
    await link(srcMapped, dstMapped);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      await copyFileAtomic(srcMapped, dstMapped);
      return "copied";
    }
    throw e;
  }
  return "linked";
}

/**
 * Existence and identity are reported separately on purpose. An unusable inode
 * must not read as "no file here": treating an existing file as absent would
 * let the caller place over it, and then classify the file it just wrote as
 * missing.
 */
async function statFileForAssign(mappedPath: string): Promise<FileIdentity> {
  try {
    const st = await stat(mappedPath, { bigint: true });
    if (!st.isFile()) return { exists: false, ino: null };
    return { exists: true, ino: asInodeParts(st) };
  } catch {
    return { exists: false, ino: null };
  }
}

/** Classify what's at `destination` before we mutate it */
async function classifyDestForAssign(
  destMapped: string,
  srcIno: InodeParts | null,
): Promise<DestinationClass> {
  return classifyDestination(await statFileForAssign(destMapped), srcIno);
}

export async function assignDownloadFromDisk(
  input: AssignDownloadInput,
): Promise<AssignDownloadSuccess | { error: string; status: number }> {
  const settings = await db
    .selectFrom("mediaSettings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  if (!settings) return { status: 500, error: "Media settings missing" };
  if (!settings.postProcessingEnabled)
    return { status: 400, error: "Post-processing is disabled in settings" };

  const abs = resolve(input.file_path);
  const srcMapped = remapPath(abs);
  let srcStat;
  try {
    srcStat = await stat(srcMapped, { bigint: true });
  } catch {
    return { status: 404, error: "File not found" };
  }

  if (!srcStat.isFile()) return { status: 400, error: "Path is not a file" };

  const sz =
    typeof srcStat.size === "bigint"
      ? Number(srcStat.size)
      : Math.trunc(Number(srcStat.size));
  if (sz < DOWNLOADS_MIN_BYTES)
    return { status: 400, error: "File is below minimum size threshold" };

  const downloadsRootsHost = deriveDownloadsScanRoots(settings);
  if (
    downloadsRootsHost.length === 0 ||
    !downloadsRootsHost.some((r) => pathIsInsideRoot(abs, r))
  ) {
    return { status: 400, error: "file_path must be inside a downloads root" };
  }

  const inodeSet = await buildLibraryInodeKeySet();
  const srcIno = asInodeParts(srcStat);
  // A null inode means the runtime could not identify the file. Skip the
  // already-linked guard rather than assume either answer.
  if (srcIno !== null && inodeSet.has(linkedInodeKey(srcStat)))
    return {
      status: 409,
      error: "File is already linked in the library (inode match)",
    };

  let season =
    typeof input.season === "number" && Number.isFinite(input.season)
      ? Math.trunc(input.season)
      : null;
  let episodeNum =
    typeof input.episode === "number" && Number.isFinite(input.episode)
      ? Math.trunc(input.episode)
      : null;
  const stemForSe = basename(abs).replace(/\.[^.]+$/, "");
  const seEp = parseReleaseSeasonEpisode(stemForSe);
  if (season == null && seEp?.season != null) season = seEp.season;
  if (episodeNum == null && seEp?.episode != null) episodeNum = seEp.episode;

  let library;
  try {
    library = await addOrUpdateLibraryFromTmdb({
      tmdb_id: input.tmdb_id,
      type: input.kind === "movie" ? "movie" : "show",
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "TMDB lookup failed";
    return { status: 422, error: msg };
  }

  if (input.kind === "movie" && library.type !== "movie") {
    return { status: 422, error: "TMDB id is not a movie" };
  }
  if (input.kind === "tv" && library.type !== "show") {
    return { status: 422, error: "TMDB id is not a TV show" };
  }

  let episodeRow: { id: number; title: string | null } | null = null;
  if (input.kind === "tv") {
    if (season == null || episodeNum == null) {
      return {
        status: 422,
        error: "Season and episode are required for television assignments",
      };
    }
    episodeRow =
      (await db
        .selectFrom("libraryEpisodes")
        .select(["id", "title"])
        .where("mediaId", "=", library.id)
        .where("season", "=", season)
        .where("episode", "=", episodeNum)
        .executeTakeFirst()) ?? null;
    if (!episodeRow)
      return {
        status: 422,
        error: "Episode is not listed for this show after TMDB refresh",
      };
  }

  const moviesRootConfigured = settings.moviesLibraryPath?.trim();
  const showsRootConfigured = settings.showsLibraryPath?.trim();
  const op = settings.fileOperation === "move" ? "move" : "hardlink";
  const ext = extname(abs) || ".mkv";
  const q = qualityFromVideoBasename(basename(abs));

  let destinationHost: string;

  if (input.kind === "movie") {
    if (!moviesRootConfigured)
      return { status: 400, error: "Movies library path is not configured" };

    const existingTracked = await db
      .selectFrom("mediaFiles")
      .select("filePath")
      .where("mediaId", "=", library.id)
      .where("episodeId", "is", null)
      .limit(1)
      .executeTakeFirst();

    const moviesLibRoot = moviesRootConfigured.replace(/\/+$/, "");
    const stem =
      renderMovieTemplate(settings.movieTemplate, {
        title: library.title,
        year: library.year,
        resolution: q.resolution,
        source: q.source,
        codec: q.codec,
        ext,
      }) || sanitizeFilenamePart(library.title);
    destinationHost = join(moviesLibRoot, `${stem}${ext}`);

    if (existingTracked) {
      const verdict = judgeTrackedFile(
        await statFileForAssign(remapPath(existingTracked.filePath)),
        srcIno,
        resolve(existingTracked.filePath) === resolve(destinationHost),
      );
      if (verdict === "already_linked_elsewhere") {
        return {
          status: 409,
          error:
            "This download is already hardlinked elsewhere for this library movie",
        };
      }
      if (verdict === "different_tracked_file") {
        return {
          status: 409,
          error:
            "This movie already has a different tracked file — remove it before replacing",
        };
      }
    }
  } else {
    if (!showsRootConfigured)
      return { status: 400, error: "Shows library path is not configured" };

    const epId = episodeRow!.id;
    const existingEpisodeFile = await db
      .selectFrom("mediaFiles")
      .select("filePath")
      .where("episodeId", "=", epId)
      .limit(1)
      .executeTakeFirst();

    const showsLibRoot = showsRootConfigured.replace(/\/+$/, "");
    const epStem =
      renderEpisodeTemplate(settings.episodeTemplate, {
        show: library.title,
        season: season!,
        episode: episodeNum!,
        title: episodeRow!.title ?? "Episode",
        resolution: q.resolution,
        source: q.source,
        ext,
      }) ||
      sanitizePathTemplateOutput(
        `${library.title}/Season ${season}/${library.title} - S${String(season).padStart(2, "0")}E${String(episodeNum).padStart(2, "0")}`,
      );
    destinationHost = join(showsLibRoot, `${epStem}${ext}`);

    if (existingEpisodeFile) {
      const verdict = judgeTrackedFile(
        await statFileForAssign(remapPath(existingEpisodeFile.filePath)),
        srcIno,
        resolve(existingEpisodeFile.filePath) === resolve(destinationHost),
      );
      if (verdict === "already_linked_elsewhere") {
        return {
          status: 409,
          error: "This download is already linked for this episode",
        };
      }
      if (verdict === "different_tracked_file") {
        return {
          status: 409,
          error:
            "This episode already has a different tracked file — remove it before replacing",
        };
      }
    }
  }

  const dstMapped = remapPath(destinationHost);

  // Serialize placement per destination so the classify -> rename/link window
  // can't be raced by a concurrent assign clobbering a file at the same path.
  return withKeyedLock(`assign:${dstMapped}`, async () => {
    const destClass = await classifyDestForAssign(dstMapped, srcIno);

    if (destClass === "collision_other_file") {
      return {
        status: 409,
        error: "Destination path is occupied by a different file",
      };
    }

    try {
      const placedHere = destClass === "absent";
      /** `same_hardlink_as_source`: destination already aliases the download file */
      const method: PlacementMethod = placedHere
        ? await placeSourceToDestination(srcMapped, dstMapped, op)
        : "found";

      const postIdentity = await statFileForAssign(dstMapped);
      const verdict = judgePlacement(
        classifyDestination(postIdentity, srcIno),
        method,
        srcIno !== null && postIdentity.ino !== null,
      );
      if (verdict === "missing") {
        return { status: 500, error: "Destination missing after placement" };
      }
      if (verdict === "collision") {
        return { status: 409, error: "Destination collision during placement" };
      }

      const mfRow = await persistMediaAndStatuses({
        destinationPathHost: destinationHost,
        mediaId: library.id,
        episodeId: input.kind === "tv" ? episodeRow!.id : null,
        releaseStemForLanguages: basename(abs),
        libraryRow: {
          id: library.id,
          type: library.type,
          tmdbStatus: library.tmdbStatus ?? null,
        },
      });

      // A manually assigned file can complete the title a request is waiting on.
      const { recheckRequestAvailable } = await import(
        "@rawkoon/api/services/mediaRequestNotifications"
      );
      await recheckRequestAvailable(library.id);

      invalidateDownloadsScannerCache();
      // The just-created MediaFile adds a new inode to the library; drop the
      // cached inode set so the next scan/assignment sees it (hardlink dedup).
      invalidateLibraryInodeKeySetCache();
      emitLibraryUpdate(library.id);
      void triggerJellyfinLibraryScan();

      await importSubtitleSidecars({
        sourceVideo: srcMapped,
        destinationVideo: dstMapped,
        operation: op,
        searchRoot: dirname(srcMapped),
      }).catch((e) =>
        console.warn("[downloads/assign] Subtitle import failed:", e),
      );

      return {
        library_media_id: library.id,
        media_file_id: mfRow.id,
      };
    } catch (e) {
      try {
        if (destClass === "absent") await unlink(dstMapped);
      } catch {
        /* ignore */
      }
      const msg = e instanceof Error ? e.message : "Assignment failed";
      return { status: 500, error: msg };
    }
  });
}

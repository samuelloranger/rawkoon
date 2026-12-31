import {
  constants,
  copyFile,
  link,
  mkdir,
  readdir,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  VOBSUB_EXTENSIONS,
  collectOtherVideos,
  isClaimedByOtherVideo,
  isSubtitleFile,
  isSubtitleSuffix,
  isSubtitleToken,
  isTaken,
  stemOf,
} from "@rawkoon/api/services/library/renameSidecars";
import { VIDEO_EXTENSIONS } from "@rawkoon/api/services/transcode/selection";
import { isLanguageToken } from "@rawkoon/api/utils/medias/audioLanguageLabels";
import {
  normalizeTitleForMatch,
  parseSeasonEpisode,
} from "@rawkoon/api/utils/medias/filenameParser";
import { listVideoFilesUnder } from "@rawkoon/api/utils/medias/fileIdentifier";
import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";

const SUBTITLE_DIR = /^(?:subs?|subtitles)$/i;
const MAX_WALK_ENTRIES = 5_000;

type ImportSidecar = {
  from: string;
  suffix: string;
  ext: string;
  group: string;
};

async function findSubtitleDirs(root: string): Promise<string[]> {
  const found: string[] = [];
  const pending = [root];
  let seen = 0;
  while (pending.length > 0 && seen < MAX_WALK_ENTRIES) {
    const dir = pending.shift()!;
    seen++;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (SUBTITLE_DIR.test(entry.name)) found.push(full);
      else pending.push(full);
    }
  }
  return found;
}

async function listSubtitleFiles(
  root: string,
): Promise<Array<{ path: string; relDirs: string[] }>> {
  const found: Array<{ path: string; relDirs: string[] }> = [];
  const pending: Array<{ dir: string; relDirs: string[] }> = [
    { dir: root, relDirs: [] },
  ];
  let seen = 0;
  while (pending.length > 0 && seen < MAX_WALK_ENTRIES) {
    const { dir, relDirs } = pending.shift()!;
    seen++;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith("."))
          pending.push({ dir: full, relDirs: [...relDirs, entry.name] });
      } else if (entry.isFile() && isSubtitleFile(entry.name)) {
        found.push({ path: full, relDirs });
      }
    }
  }
  return found;
}

function subtitleDirTokens(relDirs: string[]): string[] {
  const tokens: string[] = [];
  for (const segment of relDirs) {
    const lower = segment.toLowerCase();
    if (isSubtitleToken(lower)) {
      tokens.push(lower);
      continue;
    }
    const parts = lower.split(/[._\s]+/).filter(Boolean);
    if (parts.length > 0 && parts.every((p) => isSubtitleToken(p)))
      tokens.push(parts.join("."));
  }
  return tokens;
}

function hasLanguageToken(suffix: string): boolean {
  return suffix
    .split(/[._-]+/)
    .filter(Boolean)
    .some((token) => isLanguageToken(token));
}

/** Split a subtitle stem into its episode/base part and trailing language suffix. */
function splitTrailingSubtitleSuffix(stem: string): {
  base: string;
  suffix: string;
} {
  for (let i = 1; i < stem.length; i++) {
    if (!/[._-]/.test(stem[i])) continue;
    const suffix = stem.slice(i);
    if (isSubtitleSuffix(suffix)) return { base: stem.slice(0, i), suffix };
  }
  return { base: stem, suffix: "" };
}

type EpisodeInfo = {
  season: number | null;
  episode: number;
  title: string;
  titleWithYear: string | null;
};

/** Drop a leading release group and separators before an absolute episode marker. */
function titleBeforeAbsoluteEpisode(stem: string): string {
  const match =
    /\b(?:E|Ep|Episode)[\s._-]?(\d{1,4})\b/i.exec(stem) ??
    /\s-\s(\d{1,4})(?:v\d)?(?=[\s.[(]|$)/.exec(stem);
  if (!match) return "";
  return stem
    .slice(0, match.index)
    .replace(/^\[[^\]]*\]\s*/, "")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function episodeOfStem(stem: string): EpisodeInfo | null {
  const se = parseSeasonEpisode(stem);
  if (!se) return null;
  const structure = parseReleaseStructure(stem);
  const parsedEpisode = structure.episodes[0] ?? null;
  const sameEpisode =
    structure.season === se.season && parsedEpisode === se.episode;
  const title =
    sameEpisode || parsedEpisode === se.episode
      ? structure.title
      : titleBeforeAbsoluteEpisode(stem);
  return {
    season: se.season,
    episode: se.episode,
    title,
    titleWithYear: sameEpisode ? structure.titleWithYear : null,
  };
}

/** A subtitle with no title is bare episode-only; otherwise its show title must match. */
function titleMatchesEpisode(video: EpisodeInfo, sub: EpisodeInfo): boolean {
  const subTitles = [sub.title, sub.titleWithYear]
    .filter((title): title is string => Boolean(title))
    .map(normalizeTitleForMatch)
    .filter(Boolean);
  if (subTitles.length === 0) return true;
  const videoTitles = new Set(
    [video.title, video.titleWithYear]
      .filter((title): title is string => Boolean(title))
      .map(normalizeTitleForMatch)
      .filter(Boolean),
  );
  return subTitles.some((title) => videoTitles.has(title));
}

function genericSubtitleSuffix(stem: string): string | null {
  const parts = stem.split(/[._\s-]+/).filter(Boolean);
  if (parts.length === 0 || !parts.every((p) => isSubtitleToken(p)))
    return null;
  return `.${parts.join(".").toLowerCase()}`;
}

/** Put one sidecar copy at its destination without overwriting anything. */
async function placeSidecar(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (
      code !== "EXDEV" &&
      code !== "EPERM" &&
      code !== "ENOTSUP" &&
      code !== "EOPNOTSUPP"
    )
      throw e;
    await copyFile(from, to, constants.COPYFILE_EXCL);
  }
}

async function placeImportGroup(
  group: Array<{ from: string; to: string }>,
  operation: "hardlink" | "move",
): Promise<void> {
  const placed: Array<{ from: string; to: string }> = [];
  try {
    for (const { from, to } of group) {
      if (await isTaken(to)) {
        console.warn(
          `[postProcess] Subtitle left in place, target taken: ${from}`,
        );
        return;
      }
    }
    await mkdir(dirname(group[0].to), { recursive: true });
    for (const item of group) {
      await placeSidecar(item.from, item.to);
      placed.push(item);
    }
  } catch (e) {
    console.warn(
      `[postProcess] Could not import subtitle ${group[0].from}:`,
      e,
    );
    await Promise.all(placed.map((item) => unlink(item.to).catch(() => {})));
    return;
  }
  if (operation !== "move") return;
  for (const { from } of group) {
    await unlink(from).catch((e) =>
      console.warn(`[postProcess] Could not remove moved subtitle ${from}:`, e),
    );
  }
}

/**
 * Place the subtitle files shipped with an imported video next to it, applying
 * the same matching rules as the rescan rename. Subtitles in a `Subs/` folder
 * are matched by video stem, by episode, or (for a single video) by language
 * name. Nothing is overwritten, another video's subtitles stay, and failures
 * never fail the video import.
 */
export async function importSubtitleSidecars({
  sourceVideo,
  destinationVideo,
  operation,
  otherVideos,
  searchRoot,
}: {
  sourceVideo: string;
  destinationVideo: string;
  operation: "hardlink" | "move";
  /** Every video in the download tree, including sourceVideo. */
  otherVideos?: string[];
  /** Download root to search for `Subs/` folders; skipped when not a directory. */
  searchRoot?: string;
}): Promise<void> {
  try {
    const sourceDir = dirname(sourceVideo);
    const destDir = dirname(destinationVideo);
    const sourceStem = stemOf(basename(sourceVideo));
    const destStem = stemOf(basename(destinationVideo));
    const rootStat = searchRoot
      ? await stat(searchRoot).catch(() => null)
      : null;
    const treeRoot = rootStat?.isDirectory() ? searchRoot : null;
    let allVideos = otherVideos;
    if (!allVideos) {
      if (treeRoot) {
        allVideos = await listVideoFilesUnder(treeRoot).catch(() => []);
      } else {
        const entries = await readdir(sourceDir, {
          withFileTypes: true,
        }).catch(() => []);
        allVideos = entries
          .filter(
            (entry) =>
              entry.isFile() &&
              VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase()),
          )
          .map((entry) => join(sourceDir, entry.name));
      }
    }
    allVideos = [...new Set([sourceVideo, ...(allVideos ?? [])])];

    const sourceEntries = await readdir(sourceDir, {
      withFileTypes: true,
    }).catch(() => []);
    const otherVideosInDir = collectOtherVideos({
      entries: sourceEntries,
      trackedPaths: allVideos,
      dir: sourceDir,
      excludeNames: new Set([
        basename(sourceVideo),
        basename(destinationVideo),
      ]),
      excludePaths: [sourceVideo, destinationVideo],
    });
    const otherVideoStems = allVideos
      .filter(
        (path) =>
          resolve(path) !== resolve(sourceVideo) &&
          resolve(path) !== resolve(destinationVideo),
      )
      .map((path) => ({
        name: basename(path),
        stem: stemOf(basename(path)).toLowerCase(),
      }));

    const direct: ImportSidecar[] = sourceEntries.flatMap((entry) => {
      if (!entry.isFile() || !isSubtitleFile(entry.name)) return [];
      const ext = extname(entry.name);
      const stem = stemOf(entry.name);
      if (!stem.startsWith(sourceStem)) return [];
      const suffix = stem.slice(sourceStem.length);
      if (!isSubtitleSuffix(suffix)) return [];
      if (
        isClaimedByOtherVideo({
          lower: stem.toLowerCase(),
          suffix,
          oldStem: sourceStem,
          otherVideos: otherVideosInDir,
          ownVideoName: basename(sourceVideo),
        })
      )
        return [];
      const from = join(sourceDir, entry.name);
      return [
        {
          from,
          suffix,
          ext,
          group: VOBSUB_EXTENSIONS.has(ext.toLowerCase())
            ? `vob:${resolve(sourceDir)}:${suffix.toLowerCase()}`
            : from,
        },
      ];
    });

    const sourceEp = episodeOfStem(sourceStem);
    const fromSubs: ImportSidecar[] = [];
    if (treeRoot) {
      for (const subsDir of await findSubtitleDirs(treeRoot)) {
        for (const file of await listSubtitleFiles(subsDir)) {
          const name = basename(file.path);
          const ext = extname(name);
          const stem = stemOf(name);
          let suffix: string | null = null;

          const stemSuffix = stem.startsWith(sourceStem)
            ? stem.slice(sourceStem.length)
            : null;
          if (stemSuffix != null && isSubtitleSuffix(stemSuffix)) {
            if (
              !isClaimedByOtherVideo({
                lower: stem.toLowerCase(),
                suffix: stemSuffix,
                oldStem: sourceStem,
                otherVideos: otherVideoStems,
                ownVideoName: basename(sourceVideo),
              })
            )
              suffix = stemSuffix;
          }

          if (suffix === null && sourceEp) {
            const split = splitTrailingSubtitleSuffix(stem);
            const ep = episodeOfStem(split.base);
            if (
              ep &&
              ep.season === sourceEp.season &&
              ep.episode === sourceEp.episode &&
              titleMatchesEpisode(sourceEp, ep)
            ) {
              const owners = allVideos.filter((path) => {
                const videoEp = episodeOfStem(stemOf(basename(path)));
                return (
                  videoEp?.season === ep.season &&
                  videoEp?.episode === ep.episode &&
                  titleMatchesEpisode(videoEp, ep)
                );
              });
              if (
                owners.length === 1 &&
                resolve(owners[0]) === resolve(sourceVideo)
              )
                suffix = split.suffix;
            }
          }

          if (suffix === null && allVideos.length === 1)
            suffix = genericSubtitleSuffix(stem);
          if (suffix === null) continue;

          const dirTokens = subtitleDirTokens(file.relDirs);
          const finalSuffix =
            dirTokens.length > 0 && !hasLanguageToken(suffix)
              ? `.${dirTokens.join(".")}${suffix}`
              : suffix;
          fromSubs.push({
            from: file.path,
            suffix: finalSuffix,
            ext,
            group: VOBSUB_EXTENSIONS.has(ext.toLowerCase())
              ? `vob:${resolve(dirname(file.path))}:${finalSuffix.toLowerCase()}`
              : file.path,
          });
        }
      }
    }

    const groups = new Map<string, Array<{ from: string; to: string }>>();
    for (const sidecar of [...direct, ...fromSubs]) {
      const to = join(destDir, destStem + sidecar.suffix + sidecar.ext);
      if (resolve(sidecar.from) === resolve(to)) continue;
      groups.set(sidecar.group, [
        ...(groups.get(sidecar.group) ?? []),
        { from: sidecar.from, to },
      ]);
    }
    for (const group of groups.values())
      await placeImportGroup(group, operation);
  } catch (e) {
    console.warn(
      `[postProcess] Could not import subtitles for ${sourceVideo}:`,
      e,
    );
  }
}

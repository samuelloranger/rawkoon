import type { Dirent } from "node:fs";
import { lstat, readdir, readlink, rename } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { VIDEO_EXTENSIONS } from "@rawkoon/api/services/transcode/selection";
import { isLanguageToken } from "@rawkoon/api/utils/medias/audioLanguageLabels";

const SUBTITLE_EXTENSIONS = new Set(
  ".srt .ass .ssa .sub .idx .vtt .sup .smi".split(" "),
);
// VobSub is an index plus its data file; one is useless without the other.
export const VOBSUB_EXTENSIONS = new Set([".idx", ".sub"]);
const SUBTITLE_FLAGS = new Set(
  "forced sdh cc default foreign full vo vf vff vfq vfi vost vostfr".split(" "),
);
const REGION_OR_SCRIPT = /^([a-z]{2}|\d{3}|hans|hant|latn|cyrl)$/;
// Appended after the extension so players ignore the old release's subtitles.
const SET_ASIDE_SUFFIX = ".rawkoon-old";

export const stemOf = (name: string) =>
  name.slice(0, name.length - extname(name).length);

/** Whether `name` is `stem`, or `stem` followed by a separator and more. */
const follows = (name: string, stem: string) =>
  name === stem ||
  (name.startsWith(stem) && /^[._-]/.test(name.slice(stem.length)));

/** A language or flag, such as "fr", "forced", "pt-BR" or "en-forced". */
export function isSubtitleToken(token: string): boolean {
  const [first, ...rest] = token.toLowerCase().split(/[-_]/);
  return (
    (SUBTITLE_FLAGS.has(first) || isLanguageToken(first)) &&
    rest.every((p) => SUBTITLE_FLAGS.has(p) || REGION_OR_SCRIPT.test(p))
  );
}

/** ".fr.forced", "_en" and ".en.2" describe a subtitle; ".Part.2" names another title. */
export function isSubtitleSuffix(suffix: string): boolean {
  if (!suffix) return true;
  return (
    /^[._-]/.test(suffix) &&
    suffix
      .slice(1)
      .split(".")
      // A number only tells copies apart, so it never comes first.
      .every((t, i) => (i > 0 && /^\d{1,2}$/.test(t)) || isSubtitleToken(t))
  );
}

export const isSubtitleFile = (name: string) =>
  SUBTITLE_EXTENSIONS.has(extname(name).toLowerCase());

export const isTaken = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    // Anything but "not there" counts as taken, so nothing is overwritten.
    (e: NodeJS.ErrnoException) => e.code !== "ENOENT",
  );

type Sidecar = { from: string; to: string; group: string };
export type VideoStem = { name: string; stem: string };

/** Move every file of a group or none of them, never over an existing file. */
async function moveGroup(group: Sidecar[], label = "rescan"): Promise<boolean> {
  const moved: Sidecar[] = [];
  try {
    for (const { from, to } of group) {
      if (await isTaken(to)) {
        console.warn(
          `[${label}] Subtitle left in place, target taken: ${from}`,
        );
        return false;
      }
    }
    for (const sidecar of group) {
      await rename(sidecar.from, sidecar.to);
      moved.push(sidecar);
    }
    return true;
  } catch (e) {
    console.warn(`[${label}] Could not rename subtitle ${group[0].from}:`, e);
    for (const { from, to } of moved) {
      if (await isTaken(from)) continue;
      await rename(to, from).catch((undoError) =>
        console.warn(`[${label}] Could not restore subtitle ${to}:`, undoError),
      );
    }
    return false;
  }
}

export function collectOtherVideos({
  entries,
  trackedPaths,
  dir,
  excludeNames = new Set<string>(),
  excludePaths = [],
}: {
  entries: Dirent[];
  trackedPaths: string[];
  dir: string;
  excludeNames?: Set<string>;
  excludePaths?: string[];
}): VideoStem[] {
  const dirKey = resolve(dir);
  const excluded = new Set(excludePaths.map((path) => resolve(path)));
  return [
    ...entries
      .map((entry) => entry.name)
      .filter((name) => !excludeNames.has(name)),
    ...trackedPaths
      .filter(
        (path) =>
          resolve(dirname(path)) === dirKey && !excluded.has(resolve(path)),
      )
      .map((path) => basename(path)),
  ]
    .filter((name) => VIDEO_EXTENSIONS.has(extname(name).toLowerCase()))
    .map((name) => ({ name, stem: stemOf(name).toLowerCase() }));
}

export function isClaimedByOtherVideo({
  lower,
  suffix,
  oldStem,
  otherVideos,
  ownVideoName,
}: {
  lower: string;
  suffix: string;
  oldStem: string;
  otherVideos: VideoStem[];
  ownVideoName: string;
}): boolean {
  // "_en" and "-en" also appear in video names, so any video named like that wins.
  const loose = /^[_-]/.test(suffix);
  return otherVideos.some(
    (other) =>
      (other.stem.length >= oldStem.length && follows(lower, other.stem)) ||
      (loose &&
        other.name !== ownVideoName &&
        follows(other.stem, oldStem.toLowerCase())),
  );
}

/** Any link in the folder to a moving subtitle would dangle, so that one stays. */
async function linkedGroupsToKeep({
  entries,
  sidecars,
  dir,
}: {
  entries: Dirent[];
  sidecars: Sidecar[];
  dir: string;
}): Promise<Set<string>> {
  const kept = new Set<string>();
  for (const entry of entries.filter((e) => e.isSymbolicLink?.())) {
    const from = join(dir, entry.name);
    const target = resolve(dir, await readlink(from));
    const linked = sidecars.find((s) => s.from === target);
    if (!linked) continue;
    kept.add(linked.group);
    // A link that was going to move stays with its target.
    const link = sidecars.find((s) => s.from === from);
    if (link) kept.add(link.group);
  }
  return kept;
}

/**
 * Move the subtitle files named after a renamed video. A file another video
 * could claim stays, nothing is overwritten, and failures are only logged.
 */
export async function renameSubtitleSidecars({
  videoFrom,
  videoTo,
  trackedPaths,
}: {
  videoFrom: string;
  videoTo: string;
  /** Tracked videos, including ones already renamed or gone from disk. */
  trackedPaths: string[];
}): Promise<void> {
  const dir = dirname(videoFrom);
  const oldStem = stemOf(basename(videoFrom));
  const newStem = stemOf(basename(videoTo));
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    // After a case-only rename the new name would otherwise claim its own subtitles.
    const ownName =
      newStem.toLowerCase() === oldStem.toLowerCase() ? basename(videoTo) : "";
    const otherVideos = collectOtherVideos({
      entries,
      trackedPaths,
      dir,
      excludeNames: new Set(ownName ? [ownName] : []),
      excludePaths: [videoFrom],
    });

    const sidecars: Sidecar[] = entries.flatMap((entry) => {
      const ext = extname(entry.name);
      const stem = stemOf(entry.name);
      const suffix = stem.slice(oldStem.length);
      if (
        !(entry.isFile() || entry.isSymbolicLink()) ||
        !isSubtitleFile(entry.name) ||
        !stem.startsWith(oldStem) ||
        !isSubtitleSuffix(suffix)
      )
        return [];
      const lower = stem.toLowerCase();
      if (
        isClaimedByOtherVideo({
          lower,
          suffix,
          oldStem,
          otherVideos,
          ownVideoName: basename(videoTo),
        })
      )
        return [];
      const from = join(dir, entry.name);
      return {
        from,
        to: join(dir, newStem + suffix + ext),
        group: VOBSUB_EXTENSIONS.has(ext.toLowerCase()) ? suffix : from,
      };
    });

    const kept = await linkedGroupsToKeep({ entries, sidecars, dir });
    const groups = new Map<string, Sidecar[]>();
    for (const sidecar of sidecars) {
      if (kept.has(sidecar.group)) continue;
      groups.set(sidecar.group, [
        ...(groups.get(sidecar.group) ?? []),
        sidecar,
      ]);
    }
    for (const group of groups.values()) await moveGroup(group);
  } catch (e) {
    console.warn(`[rescan] Could not look for subtitles in ${dir}:`, e);
  }
}

/**
 * Rename a replaced video's subtitles to a suffix players ignore, so the old
 * release's subtitles never attach to the new file. Nothing is deleted and
 * another video's subtitles stay put.
 */
export async function detachSubtitleSidecars({
  videoPath,
  ignorePaths = [],
}: {
  videoPath: string;
  /** Replaced videos that must not shield the old subtitles. */
  ignorePaths?: string[];
}): Promise<void> {
  const dir = dirname(videoPath);
  const stem = stemOf(basename(videoPath));
  const ownName = basename(videoPath);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    // Only videos in this folder can shield its subtitles.
    const dirKey = resolve(dir);
    const ignoredPaths = ignorePaths.filter(
      (path) => resolve(dirname(path)) === dirKey,
    );
    const ignoredNames = new Set([
      ownName,
      ...ignoredPaths.map((path) => basename(path)),
    ]);
    const otherVideos = collectOtherVideos({
      entries,
      trackedPaths: [],
      dir,
      excludeNames: ignoredNames,
      excludePaths: [videoPath, ...ignoredPaths],
    });

    const sidecars: Sidecar[] = entries.flatMap((entry) => {
      const ext = extname(entry.name);
      const subStem = stemOf(entry.name);
      const suffix = subStem.slice(stem.length);
      if (
        !(entry.isFile() || entry.isSymbolicLink()) ||
        !isSubtitleFile(entry.name) ||
        !subStem.startsWith(stem) ||
        !isSubtitleSuffix(suffix)
      )
        return [];
      const lower = subStem.toLowerCase();
      if (
        isClaimedByOtherVideo({
          lower,
          suffix,
          oldStem: stem,
          otherVideos,
          ownVideoName: ownName,
        })
      )
        return [];
      const from = join(dir, entry.name);
      return {
        from,
        to: from,
        group: VOBSUB_EXTENSIONS.has(ext.toLowerCase()) ? suffix : from,
      };
    });

    const kept = await linkedGroupsToKeep({ entries, sidecars, dir });
    const groups = new Map<string, Sidecar[]>();
    for (const sidecar of sidecars) {
      if (kept.has(sidecar.group)) continue;
      groups.set(sidecar.group, [
        ...(groups.get(sidecar.group) ?? []),
        sidecar,
      ]);
    }
    for (const group of groups.values()) {
      let targets: Sidecar[] | null = null;
      for (let n = 1; n <= 100; n++) {
        const tail = n === 1 ? "" : `.${n}`;
        const candidate = group.map((sidecar) => ({
          ...sidecar,
          to: sidecar.from + SET_ASIDE_SUFFIX + tail,
        }));
        const taken = await Promise.all(candidate.map((s) => isTaken(s.to)));
        if (!taken.some(Boolean)) {
          targets = candidate;
          break;
        }
      }
      if (!targets) {
        console.warn(
          `[postProcess] Could not set aside subtitle ${group[0].from}: target taken`,
        );
        continue;
      }
      await moveGroup(targets, "postProcess");
    }
  } catch (e) {
    console.warn(`[postProcess] Could not look for subtitles in ${dir}:`, e);
  }
}

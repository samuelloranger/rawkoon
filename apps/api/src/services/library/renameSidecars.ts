import { lstat, readdir, rename } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { VIDEO_EXTENSIONS } from "@rawkoon/api/services/transcode/selection";
import { isLanguageToken } from "@rawkoon/api/utils/medias/audioLanguageLabels";

const SUBTITLE_EXTENSIONS = new Set(
  ".srt .ass .ssa .sub .idx .vtt .sup .smi".split(" "),
);
// VobSub is an index plus its data file; one is useless without the other.
const VOBSUB_EXTENSIONS = new Set([".idx", ".sub"]);
const SUBTITLE_FLAGS = new Set(
  "forced sdh cc default foreign full vo vf vff vfq vfi vost vostfr".split(" "),
);

const stemOf = (name: string) =>
  name.slice(0, name.length - extname(name).length);

/** ".fr.forced" and ".pt-BR" describe a subtitle; ".Part.2" names another title. */
function isSubtitleSuffix(suffix: string): boolean {
  if (!suffix) return true;
  return suffix
    .slice(1)
    .split(".")
    .every((token) => {
      if (SUBTITLE_FLAGS.has(token.toLowerCase())) return true;
      const tag = token.match(/^([a-z]+)(?:[-_][a-z0-9]{2,4})?$/i);
      return tag != null && isLanguageToken(tag[1]);
    });
}

const isTaken = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    // Anything but "not there" counts as taken, so nothing is overwritten.
    (e: NodeJS.ErrnoException) => e.code !== "ENOENT",
  );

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
    const otherVideoStems = [
      ...entries.map((entry) => entry.name).filter((name) => name !== ownName),
      ...trackedPaths
        .filter((path) => dirname(path) === dir && path !== videoFrom)
        .map((path) => basename(path)),
    ]
      .filter((name) => VIDEO_EXTENSIONS.has(extname(name).toLowerCase()))
      .map((name) => stemOf(name).toLowerCase());

    const sidecars = entries.flatMap((entry) => {
      const ext = extname(entry.name);
      const stem = stemOf(entry.name);
      const suffix = stem.slice(oldStem.length);
      if (
        !entry.isFile() ||
        !SUBTITLE_EXTENSIONS.has(ext.toLowerCase()) ||
        (stem !== oldStem && !stem.startsWith(`${oldStem}.`)) ||
        !isSubtitleSuffix(suffix)
      )
        return [];
      const lower = stem.toLowerCase();
      const claimed = otherVideoStems.some(
        (other) =>
          other.length >= oldStem.length &&
          (lower === other || lower.startsWith(`${other}.`)),
      );
      if (claimed) return [];
      return {
        suffix,
        vobsub: VOBSUB_EXTENSIONS.has(ext.toLowerCase()),
        from: join(dir, entry.name),
        to: join(dir, newStem + suffix + ext),
      };
    });

    const blockedPairs = new Set<string>();
    for (const sidecar of sidecars) {
      if (sidecar.vobsub && (await isTaken(sidecar.to)))
        blockedPairs.add(sidecar.suffix);
    }

    for (const { from, to, suffix, vobsub } of sidecars) {
      try {
        if ((vobsub && blockedPairs.has(suffix)) || (await isTaken(to))) {
          console.warn(
            `[rescan] Subtitle left in place, target taken: ${from}`,
          );
          continue;
        }
        await rename(from, to);
      } catch (e) {
        console.warn(`[rescan] Could not rename subtitle ${from}:`, e);
      }
    }
  } catch (e) {
    console.warn(`[rescan] Could not look for subtitles in ${dir}:`, e);
  }
}

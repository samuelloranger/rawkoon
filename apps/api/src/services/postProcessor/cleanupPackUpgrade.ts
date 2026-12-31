import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { db } from "@rawkoon/api/db/kysely";
import { detachSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";

/** Include configured host-path aliases when checking who still owns a disk file. */
function pathAliases(stored: string, disk: string): string[] {
  const aliases = new Set([stored, disk]);
  const mappings = [
    [Bun.env.MEDIA_PATH_FROM, Bun.env.MEDIA_PATH_TO],
    ...(Bun.env.MEDIA_PATH_REMAP ?? "")
      .split(",")
      .map((pair) => pair.split(":")),
  ];
  for (const [from, to] of mappings) {
    if (!from || !to || !disk.startsWith(to)) continue;
    const candidate = from + disk.slice(to.length);
    if (resolve(remapPath(candidate)) === disk) aliases.add(candidate);
  }
  return [...aliases];
}

/** Remove replaced episode files only after the upgraded file has been recorded. */
export async function cleanupPackUpgrade(opts: {
  mediaId: number;
  episodeId: number;
  destinationPath: string;
}): Promise<void> {
  const oldFiles = await db
    .selectFrom("mediaFiles")
    .select(["id", "filePath"])
    .where("mediaId", "=", opts.mediaId)
    .where("episodeId", "=", opts.episodeId)
    .where("filePath", "<>", opts.destinationPath)
    .execute();
  const removed: number[] = [];
  const destination = resolve(remapPath(opts.destinationPath));
  const oldDiskPaths = oldFiles.map((old) => resolve(remapPath(old.filePath)));
  // The new video may reuse the old file's name; its pre-existing subtitles are the old release's.
  await detachSubtitleSidecars({
    videoPath: destination,
    ignorePaths: oldDiskPaths,
  });
  for (const old of oldFiles) {
    const diskPath = resolve(remapPath(old.filePath));
    const owners = await db
      .selectFrom("mediaFiles")
      .select(["mediaId", "episodeId"])
      .where("filePath", "in", pathAliases(old.filePath, diskPath))
      .execute();
    const shared = owners.some(
      (owner) =>
        owner.mediaId !== opts.mediaId || owner.episodeId !== opts.episodeId,
    );
    if (!shared && diskPath !== destination) {
      try {
        await unlink(diskPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(
            `[postProcess/pack] Could not remove replaced file ${old.filePath}:`,
            error,
          );
          continue;
        }
      }
      await detachSubtitleSidecars({
        videoPath: diskPath,
        ignorePaths: [destination],
      });
    }
    // A shared file stays on disk for its other owner; only this episode's row goes.
    removed.push(old.id);
  }
  if (removed.length) {
    await db.deleteFrom("mediaFiles").where("id", "in", removed).execute();
  }
}

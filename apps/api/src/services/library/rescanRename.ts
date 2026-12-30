import { stat as statFile, rename as renameFile } from "node:fs/promises";
import { join, dirname, extname } from "node:path";
import { db } from "@rawkoon/api/db/kysely";
import { remapPath } from "@rawkoon/api/utils/medias/mediainfoScanner";
import { renderMovieTemplate } from "@rawkoon/api/utils/medias/fileTemplate";
import { renameSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";
import { withKeyedLock } from "@rawkoon/api/utils/keyedLock";

export type FreshFileMeta = {
  resolution: number | null;
  source: string | null;
  videoCodec: string | null;
};

type RenameFile = {
  id: number;
  fileName: string;
  filePath: string;
  resolution: number | null;
  source: string | null;
  videoCodec: string | null;
};

/** Rename movie files (and their subtitles) to the configured template; returns how many. */
export async function renameFilesToTemplate({
  media,
  mediaSettings,
  mediaId,
  files,
  toDeleteIds,
  freshMeta,
}: {
  media: { type: string; title: string; year: number | null };
  mediaSettings: {
    fileOperation: string;
    movieTemplate: string;
  } | null;
  mediaId: number;
  files: RenameFile[];
  toDeleteIds: number[];
  freshMeta: Map<number, FreshFileMeta>;
}): Promise<number> {
  let renamed = 0;
  if (
    mediaSettings &&
    media.type === "movie" &&
    mediaSettings.fileOperation !== "none" &&
    media.title
  ) {
    const { n } = await db
      .selectFrom("downloadHistory")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("mediaId", "=", mediaId)
      .where("completedAt", "is", null)
      .where("failed", "=", false)
      .executeTakeFirstOrThrow();
    if (Number(n) === 0) {
      const survivingFiles = files.filter((f) => !toDeleteIds.includes(f.id));
      // Track destination paths claimed within this loop so two files
      // resolving to the same template stem don't clobber each other.
      const claimedTargets = new Set<string>();
      for (const file of survivingFiles) {
        const ext = extname(file.fileName);
        // Prefer post-rescan MediaInfo over the pre-update row, which may
        // hold stale or null values for resolution/source/codec.
        const fresh = freshMeta.get(file.id);
        const resolution = fresh?.resolution ?? file.resolution;
        const source = fresh?.source ?? file.source;
        const codec = fresh?.videoCodec ?? file.videoCodec;
        const res = resolution != null ? `${resolution}p` : null;
        const expectedStem = renderMovieTemplate(mediaSettings.movieTemplate, {
          title: media.title,
          year: media.year ?? null,
          resolution: res,
          source: source ?? null,
          codec: codec ?? null,
          ext: ext.slice(1),
        });
        const currentStem = file.fileName.slice(0, -ext.length);
        if (expectedStem === currentStem) continue;

        const newFileName = expectedStem + ext;
        const diskFrom = remapPath(file.filePath);
        const diskTo = join(dirname(diskFrom), newFileName);

        // Skip if another file in this same rescan already claimed the target.
        if (claimedTargets.has(diskTo)) continue;
        // One folder at a time: another item's rescan could pass the same check.
        const moved = await withKeyedLock(
          `rename:${dirname(diskTo)}`,
          async () => {
            try {
              await statFile(diskTo);
              // fs.rename on POSIX silently overwrites and we'd lose data.
              return false;
            } catch {
              // ENOENT — safe to proceed.
            }
            await renameFile(diskFrom, diskTo);
            await renameSubtitleSidecars({
              videoFrom: diskFrom,
              videoTo: diskTo,
              trackedPaths: files.map((f) => remapPath(f.filePath)),
            });
            return true;
          },
        );
        if (!moved) continue;
        claimedTargets.add(diskTo);
        await db
          .updateTable("mediaFiles")
          .set({
            filePath: join(dirname(file.filePath), newFileName),
            fileName: newFileName,
          })
          .where("id", "=", file.id)
          .returning("id")
          .executeTakeFirstOrThrow();
        renamed++;
      }
    }
  }
  return renamed;
}

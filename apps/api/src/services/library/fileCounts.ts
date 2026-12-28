import type { ExpressionBuilder } from "kysely";
import type { DB } from "@rawkoon/api/db/types";

/** Files of the media row being selected. */
export const mediaFileCount = (eb: ExpressionBuilder<DB, "libraryMedia">) =>
  eb
    .selectFrom("mediaFiles")
    .select((e) => e.fn.countAll().as("n"))
    .whereRef("mediaFiles.mediaId", "=", "libraryMedia.id");

/** Files of the episode row being selected. */
export const episodeFileCount = (
  eb: ExpressionBuilder<DB, "libraryEpisodes">,
) =>
  eb
    .selectFrom("mediaFiles")
    .select((e) => e.fn.countAll().as("n"))
    .whereRef("mediaFiles.episodeId", "=", "libraryEpisodes.id");

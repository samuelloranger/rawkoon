import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import {
  DEFAULT_RELEASE_CHECK_CRON,
  type RssPollIntervalMinutes,
} from "@rawkoon/shared/utils";
import { rescheduleThenPersist } from "@rawkoon/api/services/releaseCheckSchedule";
import {
  loadRssPollInterval,
  rescheduleRssPollThenPersist,
} from "@rawkoon/api/services/rss/rssPollSchedule";

export type MediaSettingsUpdate = {
  moviesLibraryPath?: string | null;
  showsLibraryPath?: string | null;
  downloadsPath?: string | null;
  fileOperation?: string;
  movieTemplate?: string;
  episodeTemplate?: string;
  minSeedRatio?: number;
  postProcessingEnabled?: boolean;
  defaultMovieQualityProfileId?: number | null;
  defaultShowQualityProfileId?: number | null;
  searchOnAdd?: boolean;
  askBeforeAdding?: boolean;
  requestersChooseSeasons?: boolean;
  defaultSeasonMode?: string;
  defaultMonitorNewSeasons?: boolean;
  releaseCheckCron?: string;
  rssPollIntervalMinutes?: number;
  activeIndexerManager?: string | null;
  booksLibraryPath?: string | null;
  audiobooksLibraryPath?: string | null;
  bookTemplate?: string;
  audiobookTemplate?: string;
  defaultBookQualityProfileId?: number | null;
  publicSeedTimeMins?: number | null;
  privateSeedRatio?: number | null;
  privateSeedTimeMins?: number | null;
  seedSweepEnabled?: boolean;
  blockedExtensions?: string[];
  minFreeSpaceGb?: number;
};

export async function loadOrCreateMediaSettings() {
  const row = await loadMediaSettingsRow();
  if (row) return row;
  return camelRow(
    await db
      .insertInto("media_settings")
      .values({ id: 1, updated_at: new Date() })
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

async function loadMediaSettingsRow() {
  const row = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

/** Persists the update, rescheduling cron/RSS jobs first so a rejected schedule is never stored. */
export async function saveMediaSettings(
  update: MediaSettingsUpdate,
  rssPollInterval: RssPollIntervalMinutes | undefined,
) {
  let row = await loadMediaSettingsRow();
  const previousCron = row?.releaseCheckCron ?? DEFAULT_RELEASE_CHECK_CRON;
  const existing = row;
  const persist = async () => {
    if (!existing) {
      row = camelRow(
        await db
          .insertInto("media_settings")
          .values({ id: 1, ...toColumns(update), updated_at: new Date() })
          .returningAll()
          .executeTakeFirstOrThrow(),
      );
    } else if (Object.values(update).some((value) => value !== undefined)) {
      row = camelRow(
        await touch(db, "media_settings")
          .set(toColumns(update))
          .where("id", "=", 1)
          .returningAll()
          .executeTakeFirstOrThrow(),
      );
    }
  };
  let save = persist;
  if (
    update.releaseCheckCron !== undefined &&
    update.releaseCheckCron !== previousCron
  ) {
    const cron = update.releaseCheckCron;
    // Schedule before saving so a cron BullMQ rejects is never stored.
    save = () => rescheduleThenPersist(cron, previousCron, persist);
  }
  if (rssPollInterval !== undefined) {
    const previousInterval = await loadRssPollInterval(
      async () => existing?.rssPollIntervalMinutes,
    );
    if (rssPollInterval !== previousInterval) {
      const inner = save;
      save = () =>
        rescheduleRssPollThenPersist(rssPollInterval, previousInterval, inner);
    }
  }
  await save();
  return row!;
}

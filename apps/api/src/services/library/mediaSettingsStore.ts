import type { Selectable } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { MediaSettings } from "@rawkoon/api/db/types";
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

/** Stored media settings row read by the settings mapper. */
export type MediaSettingsRow = Selectable<MediaSettings>;

export async function loadOrCreateMediaSettings() {
  const row = await loadMediaSettingsRow();
  if (row) return row;
  return await db
    .insertInto("mediaSettings")
    .values({ id: 1, updatedAt: new Date() })
    .returningAll()
    .executeTakeFirstOrThrow();
}

async function loadMediaSettingsRow() {
  const row = await db
    .selectFrom("mediaSettings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  return row ?? null;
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
      row = await db
        .insertInto("mediaSettings")
        .values({ id: 1, ...update, updatedAt: new Date() })
        .returningAll()
        .executeTakeFirstOrThrow();
    } else if (Object.values(update).some((value) => value !== undefined)) {
      row = await touch(db, "mediaSettings")
        .set(update)
        .where("id", "=", 1)
        .returningAll()
        .executeTakeFirstOrThrow();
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

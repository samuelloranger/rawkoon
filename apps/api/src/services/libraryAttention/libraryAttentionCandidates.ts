import { REPLACED_FAIL_REASON } from "@rawkoon/api/services/replacedDownload";
import { db } from "@rawkoon/api/db/kysely";
import {
  LIBRARY_ATTENTION_ISSUE_LOOKBACK_DAYS,
  LIBRARY_ATTENTION_MAX_ITEMS,
  LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE,
  LIBRARY_ATTENTION_PER_SOURCE_EPISODE_TAKE,
  LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE,
  LIBRARY_ATTENTION_STUCK_PENDING_HOURS,
  LIBRARY_ATTENTION_WARN_ATTEMPTS,
} from "@rawkoon/api/constants/libraryGrab";
import {
  type AttentionCandidate,
  type LibraryAttentionScopeType,
  attentionKindPriority,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";
import {
  inferSeasonFromReleaseTitle,
  pushEpisodePackOrIndividuals,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionCandidatesSeason";

type DhRow = ReturnType<typeof toDhRow>;

function dhScopeFromRow(dh: DhRow): {
  scope_type: LibraryAttentionScopeType;
  episode_id: number | null;
  season: number | null;
  episode_number: number | null;
  media_id: number;
  media_title: string;
  media_type: "movie" | "show";
  library_status: string;
} | null {
  if (dh.media) {
    const mt = dh.media.type as "movie" | "show";
    if (mt === "movie") {
      return {
        scope_type: "movie",
        episode_id: null,
        season: null,
        episode_number: null,
        media_id: dh.media.id,
        media_title: dh.media.title,
        media_type: "movie",
        library_status: dh.media.status,
      };
    }
    if (dh.episodeId != null && dh.episode) {
      return {
        scope_type: "episode",
        episode_id: dh.episode.id,
        season: dh.episode.season,
        episode_number: dh.episode.episode,
        media_id: dh.media.id,
        media_title: dh.media.title,
        media_type: "show",
        library_status: dh.episode.status,
      };
    }
    const inferred = inferSeasonFromReleaseTitle(dh.releaseTitle);
    if (inferred == null) {
      console.warn(
        `[libraryAttention] skipping show-level DH ${dh.id}: no season parseable from "${dh.releaseTitle}"`,
      );
      return null;
    }
    return {
      scope_type: "season_pack",
      episode_id: null,
      season: inferred,
      episode_number: null,
      media_id: dh.media.id,
      media_title: dh.media.title,
      media_type: "show",
      library_status: dh.media.status,
    };
  }
  if (dh.episode?.media) {
    return {
      scope_type: "episode",
      episode_id: dh.episode.id,
      season: dh.episode.season,
      episode_number: dh.episode.episode,
      media_id: dh.episode.media.id,
      media_title: dh.episode.media.title,
      media_type: "show",
      library_status: dh.episode.status,
    };
  }
  return null;
}

/** Download rows with their media and episode (and the episode's show). */
function downloadRows() {
  return db
    .selectFrom("downloadHistory as dh")
    .leftJoin("libraryMedia as m", "m.id", "dh.mediaId")
    .leftJoin("libraryEpisodes as e", "e.id", "dh.episodeId")
    .leftJoin("libraryMedia as em", "em.id", "e.mediaId")
    .select([
      "dh.id",
      "dh.mediaId",
      "dh.episodeId",
      "dh.releaseTitle",
      "dh.grabbedAt",
      "dh.failReason",
      "dh.postProcessError",
      "dh.failed",
      "dh.completedAt",
      "m.id as mId",
      "m.title as mTitle",
      "m.type as mType",
      "m.status as mStatus",
      "e.id as eId",
      "e.season as eSeason",
      "e.episode as eEpisode",
      "e.status as eStatus",
      "em.id as emId",
      "em.title as emTitle",
      "em.type as emType",
      "em.status as emStatus",
    ]);
}

type DownloadRow = Awaited<
  ReturnType<ReturnType<typeof downloadRows>["execute"]>
>[number];

function toDhRow({
  mId,
  mTitle,
  mType,
  mStatus,
  eId,
  eSeason,
  eEpisode,
  eStatus,
  emId,
  emTitle,
  emType,
  emStatus,
  ...row
}: DownloadRow) {
  return {
    ...row,
    media:
      mId == null
        ? null
        : { id: mId, title: mTitle!, type: mType!, status: mStatus! },
    episode:
      eId == null || emId == null
        ? null
        : {
            id: eId,
            season: eSeason!,
            episode: eEpisode!,
            status: eStatus!,
            media: {
              id: emId,
              title: emTitle!,
              type: emType!,
              status: emStatus!,
            },
          },
  };
}

const issueCutoff = () =>
  new Date(
    Date.now() - LIBRARY_ATTENTION_ISSUE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );

/** The downloads that raise each kind of download alert. */
const problemDownloads = {
  download_failed: () =>
    downloadRows()
      .where("dh.failed", "=", true)
      .where("dh.grabbedAt", ">=", issueCutoff())
      // A row stopped on purpose by a replace is not a failure.
      .where((eb) =>
        eb.or([
          eb("dh.failReason", "is", null),
          eb("dh.failReason", "<>", REPLACED_FAIL_REASON),
        ]),
      ),
  post_process_error: () =>
    downloadRows()
      .where("dh.failed", "=", false)
      .where("dh.postProcessError", "is not", null)
      .where((eb) => eb.not(eb("dh.postProcessError", "=", "")))
      .where("dh.grabbedAt", ">=", issueCutoff()),
  download_stuck: () =>
    downloadRows()
      .where("dh.completedAt", "is", null)
      .where("dh.failed", "=", false)
      .where(
        "dh.grabbedAt",
        "<",
        new Date(
          Date.now() - LIBRARY_ATTENTION_STUCK_PENDING_HOURS * 60 * 60 * 1000,
        ),
      ),
};

/** Every download that would raise this alert again; an alert stores only one of them. */
export async function findDownloadsBehindAlert(alert: {
  kind: string;
  scopeType: string;
  mediaId: number;
  episodeId: number | null;
  season: number | null;
}): Promise<number[]> {
  if (!Object.hasOwn(problemDownloads, alert.kind)) return [];
  const rows = await problemDownloads[
    alert.kind as keyof typeof problemDownloads
  ]()
    .where("dh.mediaId", "=", alert.mediaId)
    .orderBy("dh.id")
    .execute();
  return rows.map(toDhRow).flatMap((dh) => {
    const scope = dhScopeFromRow(dh);
    return scope?.scope_type === alert.scopeType &&
      scope.episode_id === alert.episodeId &&
      scope.season === alert.season
      ? [dh.id]
      : [];
  });
}

const movieRows = () =>
  db
    .selectFrom("libraryMedia")
    .select(["id", "title", "searchAttempts", "status"])
    .where("type", "=", "movie");

/** A monitored movie nothing has been found for. */
const movieCandidate = (
  m: Awaited<ReturnType<ReturnType<typeof movieRows>["execute"]>>[number],
  kind: AttentionCandidate["kind"],
): AttentionCandidate => ({
  media_id: m.id,
  media_title: m.title,
  media_type: "movie",
  scope_type: "movie",
  episode_id: null,
  season: null,
  episode_number: null,
  kind,
  detail: null,
  search_attempts: m.searchAttempts,
  library_status: m.status,
  download_history_id: null,
  grabbed_at: null,
});

/** Episodes of monitored shows with their media, as the episode sources need. */
function episodeRows() {
  return db
    .selectFrom("libraryEpisodes as e")
    .innerJoin("libraryMedia as m", "m.id", "e.mediaId")
    .select([
      "e.id",
      "e.mediaId",
      "e.season",
      "e.episode",
      "e.searchAttempts",
      "e.status",
      "m.id as mId",
      "m.title as mTitle",
      "m.type as mType",
      "m.status as mStatus",
    ]);
}

type EpisodeRow = Awaited<
  ReturnType<ReturnType<typeof episodeRows>["execute"]>
>[number];

function toEpisodeRow({ mId, mTitle, mType, mStatus, ...row }: EpisodeRow) {
  return {
    ...row,
    media: { id: mId, title: mTitle, type: mType, status: mStatus },
  };
}

export async function buildAttentionCandidates(): Promise<
  AttentionCandidate[]
> {
  const [
    failedRows,
    postProcessRows,
    stuckRows,
    skippedMovies,
    skippedEpisodes,
    stalledMovies,
    stalledEpisodes,
  ] = await Promise.all([
    problemDownloads
      .download_failed()
      .orderBy("dh.grabbedAt", "desc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    problemDownloads
      .post_process_error()
      .orderBy("dh.grabbedAt", "desc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    problemDownloads
      .download_stuck()
      .orderBy("dh.grabbedAt", "asc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    movieRows()
      .where("status", "=", "skipped")
      .where("monitored", "=", true)
      .limit(LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE)
      .execute(),
    episodeRows()
      .where("e.status", "=", "skipped")
      .where("e.monitored", "=", true)
      .where("m.monitored", "=", true)
      .limit(LIBRARY_ATTENTION_PER_SOURCE_EPISODE_TAKE)
      .execute()
      .then((rows) => rows.map(toEpisodeRow)),
    movieRows()
      .where("status", "=", "wanted")
      .where("monitored", "=", true)
      .where("searchAttempts", ">=", LIBRARY_ATTENTION_WARN_ATTEMPTS)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("mediaFiles")
              .select("mediaFiles.id")
              .whereRef("mediaFiles.mediaId", "=", "libraryMedia.id"),
          ),
        ),
      )
      .limit(LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE)
      .execute(),
    episodeRows()
      .where("e.status", "=", "wanted")
      .where("e.monitored", "=", true)
      .where("e.searchAttempts", ">=", LIBRARY_ATTENTION_WARN_ATTEMPTS)
      .where("m.type", "=", "show")
      .where("m.monitored", "=", true)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("mediaFiles")
              .select("mediaFiles.id")
              .whereRef("mediaFiles.episodeId", "=", "e.id"),
          ),
        ),
      )
      .limit(LIBRARY_ATTENTION_PER_SOURCE_EPISODE_TAKE)
      .execute()
      .then((rows) => rows.map(toEpisodeRow)),
  ]);

  const packCache = new Map<string, boolean>();
  const out: AttentionCandidate[] = [];

  for (const dh of failedRows) {
    const meta = dhScopeFromRow(dh);
    if (!meta) continue;
    out.push({
      ...meta,
      kind: "download_failed",
      detail: dh.failReason,
      search_attempts: null,
      download_history_id: dh.id,
      grabbed_at: dh.grabbedAt,
    });
  }

  for (const dh of postProcessRows) {
    const meta = dhScopeFromRow(dh);
    if (!meta) continue;
    out.push({
      ...meta,
      kind: "post_process_error",
      detail: dh.postProcessError,
      search_attempts: null,
      download_history_id: dh.id,
      grabbed_at: dh.grabbedAt,
    });
  }

  for (const dh of stuckRows) {
    const meta = dhScopeFromRow(dh);
    if (!meta) continue;
    out.push({
      ...meta,
      kind: "download_stuck",
      detail: null,
      search_attempts: null,
      download_history_id: dh.id,
      grabbed_at: dh.grabbedAt,
    });
  }

  out.push(...skippedMovies.map((m) => movieCandidate(m, "grab_skipped")));

  await pushEpisodePackOrIndividuals(
    skippedEpisodes,
    "grab_skipped",
    packCache,
    out,
  );

  out.push(...stalledMovies.map((m) => movieCandidate(m, "auto_grab_stalled")));

  await pushEpisodePackOrIndividuals(
    stalledEpisodes,
    "auto_grab_stalled",
    packCache,
    out,
  );

  out.sort((a, b) => {
    const p = attentionKindPriority(a.kind) - attentionKindPriority(b.kind);
    if (p !== 0) return p;
    return (b.grabbed_at?.getTime() ?? 0) - (a.grabbed_at?.getTime() ?? 0);
  });

  return out.slice(0, LIBRARY_ATTENTION_MAX_ITEMS);
}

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

type DhRow = {
  id: number;
  mediaId: number | null;
  episodeId: number | null;
  releaseTitle: string;
  grabbedAt: Date;
  failReason: string | null;
  postProcessError: string | null;
  failed: boolean;
  completedAt: Date | null;
  media: {
    id: number;
    title: string;
    type: string;
    status: string;
  } | null;
  episode: {
    id: number;
    season: number;
    episode: number;
    status: string;
    media: { id: number; title: string; type: string; status: string };
  } | null;
};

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

/** Download rows with their media and episode (and the episode's show), as Prisma's include did. */
function downloadRows() {
  return db
    .selectFrom("download_history as dh")
    .leftJoin("library_media as m", "m.id", "dh.media_id")
    .leftJoin("library_episodes as e", "e.id", "dh.episode_id")
    .leftJoin("library_media as em", "em.id", "e.media_id")
    .select([
      "dh.id",
      "dh.media_id",
      "dh.episode_id",
      "dh.release_title",
      "dh.grabbed_at",
      "dh.fail_reason",
      "dh.post_process_error",
      "dh.failed",
      "dh.completed_at",
      "m.id as m_id",
      "m.title as m_title",
      "m.type as m_type",
      "m.status as m_status",
      "e.id as e_id",
      "e.season as e_season",
      "e.episode as e_episode",
      "e.status as e_status",
      "em.id as em_id",
      "em.title as em_title",
      "em.type as em_type",
      "em.status as em_status",
    ]);
}

type DownloadRow = {
  id: number;
  media_id: number | null;
  episode_id: number | null;
  release_title: string;
  grabbed_at: Date;
  fail_reason: string | null;
  post_process_error: string | null;
  failed: boolean;
  completed_at: Date | null;
  m_id: number | null;
  m_title: string | null;
  m_type: string | null;
  m_status: string | null;
  e_id: number | null;
  e_season: number | null;
  e_episode: number | null;
  e_status: string | null;
  em_id: number | null;
  em_title: string | null;
  em_type: string | null;
  em_status: string | null;
};

function toDhRow(r: DownloadRow): DhRow {
  return {
    id: r.id,
    mediaId: r.media_id,
    episodeId: r.episode_id,
    releaseTitle: r.release_title,
    grabbedAt: r.grabbed_at,
    failReason: r.fail_reason,
    postProcessError: r.post_process_error,
    failed: r.failed,
    completedAt: r.completed_at,
    media:
      r.m_id == null
        ? null
        : {
            id: r.m_id,
            title: r.m_title!,
            type: r.m_type!,
            status: r.m_status!,
          },
    episode:
      r.e_id == null || r.em_id == null
        ? null
        : {
            id: r.e_id,
            season: r.e_season!,
            episode: r.e_episode!,
            status: r.e_status!,
            media: {
              id: r.em_id,
              title: r.em_title!,
              type: r.em_type!,
              status: r.em_status!,
            },
          },
  };
}

/** Episodes of monitored shows with their media, as the episode sources need. */
function episodeRows() {
  return db
    .selectFrom("library_episodes as e")
    .innerJoin("library_media as m", "m.id", "e.media_id")
    .select([
      "e.id",
      "e.media_id",
      "e.season",
      "e.episode",
      "e.search_attempts",
      "e.status",
      "m.id as m_id",
      "m.title as m_title",
      "m.type as m_type",
      "m.status as m_status",
    ]);
}

type EpisodeRow = {
  id: number;
  media_id: number;
  season: number;
  episode: number;
  search_attempts: number;
  status: string;
  m_id: number;
  m_title: string;
  m_type: string;
  m_status: string;
};

function toEpisodeRow(r: EpisodeRow) {
  return {
    id: r.id,
    mediaId: r.media_id,
    season: r.season,
    episode: r.episode,
    searchAttempts: r.search_attempts,
    status: r.status,
    media: { id: r.m_id, title: r.m_title, type: r.m_type, status: r.m_status },
  };
}

export async function buildAttentionCandidates(): Promise<
  AttentionCandidate[]
> {
  const lookbackMs =
    LIBRARY_ATTENTION_ISSUE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
  const issueCutoff = new Date(Date.now() - lookbackMs);
  const staleCutoff = new Date(
    Date.now() - LIBRARY_ATTENTION_STUCK_PENDING_HOURS * 60 * 60 * 1000,
  );

  const [
    failedRows,
    postProcessRows,
    stuckRows,
    skippedMovies,
    skippedEpisodes,
    stalledMovies,
    stalledEpisodes,
  ] = await Promise.all([
    downloadRows()
      .where("dh.failed", "=", true)
      .where("dh.grabbed_at", ">=", issueCutoff)
      // A row stopped on purpose by a replace is not a failure.
      .where((eb) =>
        eb.or([
          eb("dh.fail_reason", "is", null),
          eb("dh.fail_reason", "<>", REPLACED_FAIL_REASON),
        ]),
      )
      .orderBy("dh.grabbed_at", "desc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    downloadRows()
      .where("dh.failed", "=", false)
      .where("dh.post_process_error", "is not", null)
      .where((eb) => eb.not(eb("dh.post_process_error", "=", "")))
      .where("dh.grabbed_at", ">=", issueCutoff)
      .orderBy("dh.grabbed_at", "desc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    downloadRows()
      .where("dh.completed_at", "is", null)
      .where("dh.failed", "=", false)
      .where("dh.grabbed_at", "<", staleCutoff)
      .orderBy("dh.grabbed_at", "asc")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .execute()
      .then((rows) => rows.map(toDhRow)),
    db
      .selectFrom("library_media")
      .select([
        "id",
        "title",
        "type",
        "search_attempts as searchAttempts",
        "status",
      ])
      .where("type", "=", "movie")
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
    db
      .selectFrom("library_media")
      .select([
        "id",
        "title",
        "type",
        "search_attempts as searchAttempts",
        "status",
      ])
      .where("type", "=", "movie")
      .where("status", "=", "wanted")
      .where("monitored", "=", true)
      .where("search_attempts", ">=", LIBRARY_ATTENTION_WARN_ATTEMPTS)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("media_files")
              .select("media_files.id")
              .whereRef("media_files.media_id", "=", "library_media.id"),
          ),
        ),
      )
      .limit(LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE)
      .execute(),
    episodeRows()
      .where("e.status", "=", "wanted")
      .where("e.monitored", "=", true)
      .where("e.search_attempts", ">=", LIBRARY_ATTENTION_WARN_ATTEMPTS)
      .where("m.type", "=", "show")
      .where("m.monitored", "=", true)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("media_files")
              .select("media_files.id")
              .whereRef("media_files.episode_id", "=", "e.id"),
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
    const meta = dhScopeFromRow(dh as DhRow);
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
    const meta = dhScopeFromRow(dh as DhRow);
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
    const meta = dhScopeFromRow(dh as DhRow);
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

  for (const m of skippedMovies) {
    if (m.type === "movie") {
      out.push({
        media_id: m.id,
        media_title: m.title,
        media_type: "movie",
        scope_type: "movie",
        episode_id: null,
        season: null,
        episode_number: null,
        kind: "grab_skipped",
        detail: null,
        search_attempts: m.searchAttempts,
        library_status: m.status,
        download_history_id: null,
        grabbed_at: null,
      });
    }
  }

  await pushEpisodePackOrIndividuals(
    skippedEpisodes.map((ep) => ({
      id: ep.id,
      mediaId: ep.mediaId,
      season: ep.season,
      episode: ep.episode,
      searchAttempts: ep.searchAttempts,
      status: ep.status,
      media: ep.media,
    })),
    "grab_skipped",
    packCache,
    out,
  );

  for (const m of stalledMovies) {
    out.push({
      media_id: m.id,
      media_title: m.title,
      media_type: "movie",
      scope_type: "movie",
      episode_id: null,
      season: null,
      episode_number: null,
      kind: "auto_grab_stalled",
      detail: null,
      search_attempts: m.searchAttempts,
      library_status: m.status,
      download_history_id: null,
      grabbed_at: null,
    });
  }

  await pushEpisodePackOrIndividuals(
    stalledEpisodes.map((ep) => ({
      id: ep.id,
      mediaId: ep.mediaId,
      season: ep.season,
      episode: ep.episode,
      searchAttempts: ep.searchAttempts,
      status: ep.status,
      media: ep.media,
    })),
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

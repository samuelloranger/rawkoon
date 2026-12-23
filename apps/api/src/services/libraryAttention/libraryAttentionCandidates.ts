import { REPLACED_FAIL_REASON } from "@rawkoon/api/services/replacedDownload";
import { or } from "@prisma/orm-postgres/orm-client";
import { db } from "@rawkoon/api/db/client";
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
    db.orm.public.DownloadHistory.where({ failed: true })
      .where((d) => d.grabbedAt.gte(issueCutoff))
      // A row stopped on purpose by a replace is not a failure.
      .where((d) =>
        or(d.failReason.isNull(), d.failReason.neq(REPLACED_FAIL_REASON)),
      )
      .orderBy((d) => d.grabbedAt.desc())
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .include("media", (m) => m.select("id", "title", "type", "status"))
      .include("episode", (e) =>
        e
          .select("id", "season", "episode", "status")
          .include("media", (m) => m.select("id", "title", "type", "status")),
      )
      .all(),
    db.orm.public.DownloadHistory.where({ failed: false })
      .where((d) => d.postProcessError.isNotNull())
      .where((d) => d.postProcessError.neq(""))
      .where((d) => d.grabbedAt.gte(issueCutoff))
      .orderBy((d) => d.grabbedAt.desc())
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .include("media", (m) => m.select("id", "title", "type", "status"))
      .include("episode", (e) =>
        e
          .select("id", "season", "episode", "status")
          .include("media", (m) => m.select("id", "title", "type", "status")),
      )
      .all(),
    db.orm.public.DownloadHistory.where({ completedAt: null, failed: false })
      .where((d) => d.grabbedAt.lt(staleCutoff))
      .orderBy((d) => d.grabbedAt.asc())
      .limit(LIBRARY_ATTENTION_PER_SOURCE_DH_TAKE)
      .include("media", (m) => m.select("id", "title", "type", "status"))
      .include("episode", (e) =>
        e
          .select("id", "season", "episode", "status")
          .include("media", (m) => m.select("id", "title", "type", "status")),
      )
      .all(),
    db.orm.public.LibraryMedia.where({
      type: "movie",
      status: "skipped",
      monitored: true,
    })
      .select("id", "title", "type", "searchAttempts", "status")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE)
      .all(),
    db.orm.public.LibraryEpisode.where({ status: "skipped", monitored: true })
      .where((e) => e.media.some({ monitored: true }))
      .include("media", (m) => m.select("id", "title", "type", "status"))
      .limit(LIBRARY_ATTENTION_PER_SOURCE_EPISODE_TAKE)
      .all(),
    db.orm.public.LibraryMedia.where({
      type: "movie",
      status: "wanted",
      monitored: true,
    })
      .where((m) => m.searchAttempts.gte(LIBRARY_ATTENTION_WARN_ATTEMPTS))
      .where((m) => m.files.none())
      .select("id", "title", "type", "searchAttempts", "status")
      .limit(LIBRARY_ATTENTION_PER_SOURCE_MOVIE_TAKE)
      .all(),
    db.orm.public.LibraryEpisode.where({ status: "wanted", monitored: true })
      .where((e) => e.searchAttempts.gte(LIBRARY_ATTENTION_WARN_ATTEMPTS))
      .where((e) => e.files.none())
      .where((e) => e.media.some({ type: "show", monitored: true }))
      .include("media", (m) => m.select("id", "title", "type", "status"))
      .limit(LIBRARY_ATTENTION_PER_SOURCE_EPISODE_TAKE)
      .all(),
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
    // media is required and the some() filter guarantees a row; the check only narrows the type.
    skippedEpisodes.flatMap((ep) =>
      ep.media
        ? [
            {
              id: ep.id,
              mediaId: ep.mediaId,
              season: ep.season,
              episode: ep.episode,
              searchAttempts: ep.searchAttempts,
              status: ep.status,
              media: ep.media,
            },
          ]
        : [],
    ),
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
    // media is required and the some() filter guarantees a row; the check only narrows the type.
    stalledEpisodes.flatMap((ep) =>
      ep.media
        ? [
            {
              id: ep.id,
              mediaId: ep.mediaId,
              season: ep.season,
              episode: ep.episode,
              searchAttempts: ep.searchAttempts,
              status: ep.status,
              media: ep.media,
            },
          ]
        : [],
    ),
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

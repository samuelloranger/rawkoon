import { db } from "@rawkoon/api/db/kysely";
import {
  formatSeason,
  formatSeasonEpisode,
  showLabel,
} from "@rawkoon/api/services/notification/notificationCopy";

type MediaContext = {
  mediaId: number;
  title: string;
  year: number | null;
  type: "movie" | "show";
  posterUrl: string | null;
  label: string;
};

type EpisodeContext = {
  season: number;
  episode: number;
  title: string | null;
  code: string;
};

export async function loadMediaContext(
  mediaId: number,
): Promise<MediaContext | null> {
  const media = await db
    .selectFrom("library_media")
    .select(["id", "title", "year", "type", "poster_url"])
    .where("id", "=", mediaId)
    .executeTakeFirst();
  if (!media) return null;
  return {
    mediaId: media.id,
    title: media.title,
    year: media.year,
    type: media.type as "movie" | "show",
    posterUrl: media.poster_url,
    label: showLabel(media.title, media.year),
  };
}

export async function loadEpisodeContext(
  episodeId: number,
): Promise<EpisodeContext | null> {
  const episode = await db
    .selectFrom("library_episodes")
    .select(["season", "episode", "title"])
    .where("id", "=", episodeId)
    .executeTakeFirst();
  if (!episode) return null;
  return {
    season: episode.season,
    episode: episode.episode,
    title: episode.title,
    code: formatSeasonEpisode(episode.season, episode.episode),
  };
}

export function seasonCode(season: number | null | undefined): string | null {
  return season != null ? formatSeason(season) : null;
}

/** Structured fields a client can lay out itself instead of parsing the localized title and body. */
export function subjectMetadata(
  media: MediaContext,
  opts: {
    code?: string | null;
    detail?: string | null;
    isUpgrade?: boolean;
  },
): Record<string, unknown> {
  return {
    media_id: media.mediaId,
    subject: media.title,
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.detail ? { detail: opts.detail } : {}),
    ...(opts.isUpgrade ? { is_upgrade: true } : {}),
  };
}

import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";
import type { ExpressionBuilder, SelectQueryBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { singleSeasonNamed } from "@rawkoon/api/utils/medias/completeSeries";
import type { DB } from "@rawkoon/api/db/types";
import { LIBRARY_ATTENTION_WARN_ATTEMPTS } from "@rawkoon/api/constants/libraryGrab";
import {
  APP_DISPLAY_TIMEZONE,
  localDateYmd,
  toUtcMidnightDate,
} from "@rawkoon/shared/utils/date";
import type { AttentionCandidate } from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";

/** Season named by a release (pack or single episode), or null. */
export function inferSeasonFromReleaseTitle(title: string): number | null {
  // A French "L'Intégrale Saison 2" parses as a whole series; its season is still named.
  return parseReleaseStructure(title).season ?? singleSeasonNamed(title);
}

type SeasonKey = { mediaId: number; season: number };

type EpisodeQuery = SelectQueryBuilder<DB, "libraryEpisodes", {}>;

/** Extra predicate that the whole monitored season must satisfy to group as a pack. */
function packMemberFilter(
  query: EpisodeQuery,
  kind: "grab_skipped" | "auto_grab_stalled",
): EpisodeQuery {
  if (kind === "grab_skipped") return query.where("status", "=", "skipped");

  const nowMinusGrace = new Date(Date.now() - 60 * 60 * 1000);
  const cutoff = toUtcMidnightDate(
    localDateYmd(APP_DISPLAY_TIMEZONE, nowMinusGrace),
  );
  // Match the auto_grab_stalled candidate query (this scope's only caller):
  // stalled = attempts at/over the warn threshold with no upper bound, so a
  // season with some cron-exhausted episodes still groups as one pack alert
  // instead of fragmenting into per-episode alerts.
  return query
    .where("status", "=", "wanted")
    .where("airDate", "<=", cutoff)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("mediaFiles")
            .select("mediaFiles.id")
            .whereRef("mediaFiles.episodeId", "=", "libraryEpisodes.id"),
        ),
      ),
    )
    .where("searchAttempts", ">=", LIBRARY_ATTENTION_WARN_ATTEMPTS);
}

/**
 * A season is "pack scope" when every monitored episode in it matches the
 * kind's predicate. Resolved for all seasons at once: two groupBy queries
 * total, instead of two counts per season.
 */
export async function resolveSeasonPackScopes(
  seasons: SeasonKey[],
  kind: "grab_skipped" | "auto_grab_stalled",
  cache: Map<string, boolean> = new Map(),
): Promise<Map<string, boolean>> {
  const prefix = kind === "grab_skipped" ? "skip" : "wanted";
  const pending = seasons.filter(
    (s) => cache.get(`${prefix}:${s.mediaId}:${s.season}`) === undefined,
  );
  if (pending.length === 0) return cache;

  const inScope = (eb: ExpressionBuilder<DB, "libraryEpisodes">) =>
    eb.or(
      pending.map((s) =>
        eb.and([eb("mediaId", "=", s.mediaId), eb("season", "=", s.season)]),
      ),
    );
  const monitoredInScope = () =>
    db
      .selectFrom("libraryEpisodes")
      .where(inScope)
      .where("monitored", "=", true);
  const countBySeason = (query: EpisodeQuery) =>
    query
      .select(["mediaId", "season", (eb) => eb.fn.countAll().as("count")])
      .groupBy(["mediaId", "season"])
      .execute();
  const [totals, matching] = await Promise.all([
    countBySeason(monitoredInScope()),
    countBySeason(packMemberFilter(monitoredInScope(), kind)),
  ]);

  const matchedCounts = new Map(
    matching.map((r) => [`${r.mediaId}:${r.season}`, Number(r.count)]),
  );
  const totalCounts = new Map(
    totals.map((r) => [`${r.mediaId}:${r.season}`, Number(r.count)]),
  );

  for (const s of pending) {
    const pair = `${s.mediaId}:${s.season}`;
    const total = totalCounts.get(pair) ?? 0;
    // No monitored episodes → never a pack (matches the old count === 0 guard).
    const ok = total > 0 && (matchedCounts.get(pair) ?? 0) === total;
    cache.set(`${prefix}:${pair}`, ok);
  }

  return cache;
}

export async function pushEpisodePackOrIndividuals(
  episodes: Array<{
    id: number;
    mediaId: number;
    season: number;
    episode: number;
    searchAttempts: number;
    status: string;
    media: { id: number; title: string; type: string; status: string };
  }>,
  kind: "grab_skipped" | "auto_grab_stalled",
  packCache: Map<string, boolean>,
  out: AttentionCandidate[],
): Promise<void> {
  const grouped = new Map<string, typeof episodes>();
  for (const ep of episodes) {
    const k = `${ep.mediaId}:${ep.season}`;
    const arr = grouped.get(k) ?? [];
    arr.push(ep);
    grouped.set(k, arr);
  }

  const consumed = new Set<number>();

  // One batched resolution for every season in play, before the loop.
  await resolveSeasonPackScopes(
    [...grouped.values()].map((g) => ({
      mediaId: g[0].mediaId,
      season: g[0].season,
    })),
    kind,
    packCache,
  );
  const prefix = kind === "grab_skipped" ? "skip" : "wanted";

  for (const [, group] of grouped) {
    const first = group[0];
    const pack =
      packCache.get(`${prefix}:${first.mediaId}:${first.season}`) ?? false;
    if (pack && group.length > 0) {
      const maxAttempts = Math.max(...group.map((e) => e.searchAttempts));
      out.push({
        media_id: first.media.id,
        media_title: first.media.title,
        media_type: "show",
        scope_type: "season_pack",
        episode_id: null,
        season: first.season,
        episode_number: null,
        kind,
        detail: null,
        search_attempts: maxAttempts,
        library_status: kind === "grab_skipped" ? "skipped" : "wanted",
        download_history_id: null,
        grabbed_at: null,
      });
      for (const e of group) consumed.add(e.id);
    }
  }

  for (const ep of episodes) {
    if (consumed.has(ep.id)) continue;
    out.push({
      media_id: ep.media.id,
      media_title: ep.media.title,
      media_type: "show",
      scope_type: "episode",
      episode_id: ep.id,
      season: ep.season,
      episode_number: ep.episode,
      kind,
      detail: null,
      search_attempts: ep.searchAttempts,
      library_status: ep.status,
      download_history_id: null,
      grabbed_at: null,
    });
  }
}

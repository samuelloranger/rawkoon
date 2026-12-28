import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { DB } from "@rawkoon/api/db/types";
import { checkAudioLanguages } from "@rawkoon/api/utils/medias/audioLanguageCheck";
import type { LibraryAudioTrack } from "@rawkoon/shared";

const KINDS = ["audio_language_mismatch", "audio_language_warn"];

/**
 * After an import, compare the file's audio with the profile's preferred
 * languages and raise (or clear) the matching attention alert. Alert only:
 * never touches the file or the release blocklist.
 */
export async function syncAudioLanguageAlert(opts: {
  mediaId: number;
  episodeId: number | null;
  /** Null when media info was unavailable: the scope is then unjudged. */
  tracks: readonly LibraryAudioTrack[] | null;
}): Promise<void> {
  if (opts.episodeId != null) {
    const episode = await db
      .selectFrom("library_episodes")
      .select("season")
      .where("id", "=", opts.episodeId)
      .executeTakeFirst();
    // An open season alert owns this episode: recompute it rather than add a second alert.
    const seasonAlert =
      episode &&
      (await db
        .selectFrom("library_attention_alerts")
        .select("id")
        .where((eb) =>
          eb.and([
            eb("media_id", "=", opts.mediaId),
            eb("scope_type", "=", "season_pack"),
            eb("season", "=", episode.season),
            eb("status", "=", "open"),
            eb("kind", "in", KINDS),
          ]),
        )
        .limit(1)
        .executeTakeFirst());
    if (episode && seasonAlert) {
      await syncSeasonAudioLanguageAlert({
        mediaId: opts.mediaId,
        season: episode.season,
      });
      return;
    }
  }
  const scope = {
    mediaId: opts.mediaId,
    episodeId: opts.episodeId,
    scopeType: opts.episodeId == null ? "movie" : "episode",
  };
  const resolveOpen = () =>
    touch(db, "library_attention_alerts")
      .set({ status: "resolved_auto", resolved_at: new Date() })
      .where(openWhere(scope))
      .execute();
  if (!opts.tracks) {
    await resolveOpen();
    return;
  }

  const media = await db
    .selectFrom("library_media as m")
    .leftJoin("quality_profiles as qp", "qp.id", "m.quality_profile_id")
    .select(["m.title", "qp.preferred_languages as preferredLanguages"])
    .where("m.id", "=", opts.mediaId)
    .executeTakeFirst();
  const preferred = media?.preferredLanguages ?? [];
  const result = checkAudioLanguages(opts.tracks, preferred);

  if (!("fileLanguages" in result)) {
    await resolveOpen();
    return;
  }

  const kind = kindOf(result.status);
  const detail =
    `"${media!.title}": file audio is ${result.fileLanguages.join(", ")}; ` +
    `profile prefers ${preferred.join(", ")}.`;
  await upsertAlert(scope, kind, detail);
}

const kindOf = (status: "mismatch" | "warn") =>
  status === "mismatch" ? "audio_language_mismatch" : "audio_language_warn";

/** The fields `checkAudioLanguages` reads, from a stored audio_tracks JSON value. */
function storedAudioTracks(
  value: unknown,
): { language: string; title: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.map((track) => {
    const t =
      track && typeof track === "object" && !Array.isArray(track)
        ? (track as Record<string, unknown>)
        : {};
    return {
      language: typeof t.language === "string" ? t.language : "",
      title: typeof t.title === "string" ? t.title : null,
    };
  });
}

type Scope = {
  mediaId: number;
  episodeId: number | null;
  scopeType: string;
  season?: number;
};

type Alert = ExpressionBuilder<DB, "library_attention_alerts">;

/** The scope's columns. A null episode is `is null`, as Prisma's `where` did; no season key means no season filter. */
function scopeConditions(eb: Alert, scope: Scope): Expression<SqlBool>[] {
  return [
    eb("media_id", "=", scope.mediaId),
    scope.episodeId == null
      ? eb("episode_id", "is", null)
      : eb("episode_id", "=", scope.episodeId),
    eb("scope_type", "=", scope.scopeType),
    ...(scope.season === undefined ? [] : [eb("season", "=", scope.season)]),
  ];
}

const openWhere = (scope: Scope) => (eb: Alert) =>
  eb.and([
    ...scopeConditions(eb, scope),
    eb("status", "=", "open"),
    eb("kind", "in", KINDS),
  ]);

async function upsertAlert(scope: Scope, kind: string, detail: string) {
  const data = { detail, kind, library_status_snapshot: "downloaded" };
  const existing = await db
    .selectFrom("library_attention_alerts")
    .select("id")
    .where(openWhere(scope))
    .limit(1)
    .executeTakeFirst();
  if (existing) {
    await touch(db, "library_attention_alerts")
      .set(data)
      .where("id", "=", existing.id)
      .returning("id")
      .executeTakeFirstOrThrow();
  } else {
    // A re-import must not resurrect a dismissed alert; a season's detail carries
    // counts that change, so only its kind identifies it.
    const dismissed = await db
      .selectFrom("library_attention_alerts")
      .select("id")
      .where((eb) =>
        eb.and([
          ...scopeConditions(eb, scope),
          eb("kind", "=", kind),
          ...(scope.scopeType === "season_pack"
            ? []
            : [eb("detail", "=", detail)]),
          eb("status", "=", "dismissed"),
        ]),
      )
      .limit(1)
      .executeTakeFirst();
    if (dismissed) return;
    await db
      .insertInto("library_attention_alerts")
      .values({
        media_id: scope.mediaId,
        episode_id: scope.episodeId,
        season: scope.season ?? null,
        scope_type: scope.scopeType,
        ...data,
        status: "open",
        updated_at: new Date(),
      })
      .execute();
  }
}

/**
 * After a season-pack import (or an episode change inside an alerted season), judge every file the season holds and
 * keep ONE season alert instead of one per episode. Recomputed from stored
 * tracks, so the result does not depend on the order the pack's files land.
 */
export async function syncSeasonAudioLanguageAlert(opts: {
  mediaId: number;
  season: number;
}): Promise<void> {
  const episode = { season: opts.season };
  const scope = {
    mediaId: opts.mediaId,
    episodeId: null,
    scopeType: "season_pack",
    season: episode.season,
  };

  const [media, files] = await Promise.all([
    db
      .selectFrom("library_media as m")
      .leftJoin("quality_profiles as qp", "qp.id", "m.quality_profile_id")
      .select(["m.title", "qp.preferred_languages as preferredLanguages"])
      .where("m.id", "=", opts.mediaId)
      .executeTakeFirst(),
    db
      .selectFrom("media_files as f")
      .innerJoin("library_episodes as e", "e.id", "f.episode_id")
      .select(["f.episode_id as episodeId", "f.audio_tracks as audioTracks"])
      .where("f.media_id", "=", opts.mediaId)
      .where("e.season", "=", episode.season)
      .execute(),
  ]);
  const preferred = media?.preferredLanguages ?? [];

  // The pack supersedes any per-episode alert for the episodes it re-judges.
  const episodeIds = files.flatMap((f) =>
    f.episodeId == null ? [] : [f.episodeId],
  );
  // An empty `in` list is a syntax error in SQL; Prisma matched nothing, so the
  // whole UPDATE is skipped rather than run without the episode condition.
  if (episodeIds.length > 0) {
    await touch(db, "library_attention_alerts")
      .set({ status: "resolved_auto", resolved_at: new Date() })
      .where("media_id", "=", opts.mediaId)
      .where("scope_type", "=", "episode")
      .where("episode_id", "in", episodeIds)
      .where("status", "=", "open")
      .where("kind", "in", KINDS)
      .execute();
  }

  const flagged: { status: "mismatch" | "warn"; languages: string[] }[] = [];
  let judged = 0;
  for (const f of files) {
    const tracks = storedAudioTracks(f.audioTracks);
    if (tracks.length === 0) continue;
    judged++;
    const r = checkAudioLanguages(tracks, preferred);
    if ("fileLanguages" in r) {
      flagged.push({ status: r.status, languages: r.fileLanguages });
    }
  }

  if (flagged.length === 0) {
    await touch(db, "library_attention_alerts")
      .set({ status: "resolved_auto", resolved_at: new Date() })
      .where(openWhere(scope))
      .execute();
    return;
  }

  const kind = kindOf(
    flagged.some((f) => f.status === "mismatch") ? "mismatch" : "warn",
  );
  const languages = [...new Set(flagged.flatMap((f) => f.languages))];
  const detail =
    `"${media!.title}" season ${episode.season}: ${flagged.length} of ${judged} episodes ` +
    `have audio that is ${languages.join(", ")}; profile prefers ${preferred.join(", ")}.`;
  await upsertAlert(scope, kind, detail);
}

import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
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
    const episode = await db.orm.public.LibraryEpisode.whereUnique({
      id: opts.episodeId,
    })
      .select("season")
      .first();
    // An open season alert owns this episode: recompute it rather than add a second alert.
    const seasonAlert =
      episode &&
      (await db.orm.public.LibraryAttentionAlert.where({
        mediaId: opts.mediaId,
        scopeType: "season_pack",
        season: episode.season,
        status: "open",
      })
        .where((a) => a.kind.in(KINDS))
        .select("id")
        .first());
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
    openAlerts(scope).updateAndCount({
      status: "resolved_auto",
      resolvedAt: new Date(),
    });
  if (!opts.tracks) {
    await resolveOpen();
    return;
  }

  const media = await mediaWithProfile(opts.mediaId);
  const preferred = media?.qualityProfile?.preferredLanguages ?? [];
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

type Scope = {
  mediaId: number;
  episodeId: number | null;
  scopeType: string;
  season?: number;
};

/** The media's title and profile languages; null when the media is gone. */
const mediaWithProfile = (mediaId: number) =>
  db.orm.public.LibraryMedia.whereUnique({ id: mediaId })
    .select("title")
    .include("qualityProfile", (q) => q.select("preferredLanguages"))
    .first();

/** Open audio-language alerts in a scope; an undefined season is no filter. */
const openAlerts = (scope: Scope) =>
  db.orm.public.LibraryAttentionAlert.where({
    mediaId: scope.mediaId,
    episodeId: scope.episodeId,
    scopeType: scope.scopeType,
    status: "open",
  })
    .where((a) => a.kind.in(KINDS))
    .with(
      (q) => scope.season !== undefined && q.where({ season: scope.season }),
    );

async function upsertAlert(scope: Scope, kind: string, detail: string) {
  const data = { detail, kind, libraryStatusSnapshot: "downloaded" };
  const existing = await openAlerts(scope).select("id").first();
  if (existing) {
    requireRow(
      await db.orm.public.LibraryAttentionAlert.whereUnique({
        id: existing.id,
      }).updateFirst(data),
    );
  } else {
    // A re-import must not resurrect a dismissed alert; a season's detail carries
    // counts that change, so only its kind identifies it.
    const dismissed = await db.orm.public.LibraryAttentionAlert.where({
      mediaId: scope.mediaId,
      episodeId: scope.episodeId,
      scopeType: scope.scopeType,
      status: "dismissed",
    })
      .where({ kind })
      .with(
        (q) => scope.season !== undefined && q.where({ season: scope.season }),
      )
      .with((q) => scope.scopeType !== "season_pack" && q.where({ detail }))
      .select("id")
      .first();
    if (dismissed) return;
    await db.orm.public.LibraryAttentionAlert.create({
      ...scope,
      ...data,
      status: "open",
    });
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
    mediaWithProfile(opts.mediaId),
    db.orm.public.MediaFile.where({ mediaId: opts.mediaId })
      .where((f) => f.episode.some({ season: episode.season }))
      .select("episodeId", "audioTracks")
      .all(),
  ]);
  const preferred = media?.qualityProfile?.preferredLanguages ?? [];

  // The pack supersedes any per-episode alert for the episodes it re-judges.
  const episodeIds = files.flatMap((f) =>
    f.episodeId == null ? [] : [f.episodeId],
  );
  await db.orm.public.LibraryAttentionAlert.where({
    mediaId: opts.mediaId,
    scopeType: "episode",
    status: "open",
  })
    .where((a) => a.episodeId.in(episodeIds))
    .where((a) => a.kind.in(KINDS))
    .updateAndCount({ status: "resolved_auto", resolvedAt: new Date() });

  const flagged: { status: "mismatch" | "warn"; languages: string[] }[] = [];
  let judged = 0;
  for (const f of files) {
    const tracks = f.audioTracks as unknown as LibraryAudioTrack[];
    if (!Array.isArray(tracks) || tracks.length === 0) continue;
    judged++;
    const r = checkAudioLanguages(tracks, preferred);
    if ("fileLanguages" in r) {
      flagged.push({ status: r.status, languages: r.fileLanguages });
    }
  }

  if (flagged.length === 0) {
    await openAlerts(scope).updateAndCount({
      status: "resolved_auto",
      resolvedAt: new Date(),
    });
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

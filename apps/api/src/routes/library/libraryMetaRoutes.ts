import { Hono } from "hono";
import { strictInt } from "@rawkoon/api/utils/strictInt";
import { z } from "zod";

import {
  badRequest,
  notFound,
  ok,
  serverError,
  tmdbNotConfigured,
  loggedServerError,
} from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { requireAdmin } from "@rawkoon/api/middleware/hono/auth";
import { jsonV } from "@rawkoon/api/middleware/validate";
import {
  findLibraryMedia,
  findLibraryMediaForSearchTitle,
  findLibraryOverrides,
  listMovieFilesForUpgradeCheck,
  setEpisodeMonitored,
  setEpisodeStatus,
  setSeasonMonitored,
  updateLibraryMonitored,
  updateLibraryOverrides,
  updateLibraryQualityProfile,
  updateLibrarySearchTitle,
  updateLibraryStatus,
} from "@rawkoon/api/services/library/libraryMetaMutations";
import {
  profileToScoreInput,
  loadProfileWithFormats,
} from "@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers";
import {
  resolveSeasonChoice,
  seasonModeSchema,
  setMonitoredSeasons,
  setMonitorNewSeasons,
} from "@rawkoon/api/services/library/seasonMonitoring";
import { filesFailProfile } from "@rawkoon/api/services/upgradeDetection";
import { downloadedEpisodesFailingProfile } from "@rawkoon/api/services/upgradeTargets";

import { recheckRequestAvailable } from "@rawkoon/api/services/mediaRequestNotifications";
import { mapLibraryMedia } from "./libraryHelpers";
import { pushArtworkToJellyfin } from "@rawkoon/api/services/jellyfin/jellyfinArtwork";
import {
  hasTextChanges,
  pushMetadataToJellyfin,
  type TitleTextChanges,
} from "@rawkoon/api/services/jellyfin/jellyfinMetadata";
import type { ArtworkKind, ArtworkSyncResult } from "@rawkoon/shared/types";
import {
  getLibraryTmdbApiKey,
  tmdbApiFetch,
} from "@rawkoon/api/utils/medias/libraryHelpers";
import { extractTitleTranslations } from "@rawkoon/api/utils/medias/tmdbFetcherDetails";
import { buildSearchTitleOptions } from "@rawkoon/api/utils/medias/resolveSearchTitles";
import { TMDB_LANGUAGE_LIBRARY_PERSISTENCE } from "@rawkoon/api/utils/medias/tmdbFetcherTypes";
import { toStringOrNull } from "@rawkoon/api/utils/medias/mappers";

const statusBody = z.object({
  status: z.union([
    z.literal("wanted"),
    z.literal("downloading"),
    z.literal("downloaded"),
    z.literal("skipped"),
  ]),
});
const monitoredBody = z.object({ monitored: z.boolean() });

/**
 * Metadata mutations: status, monitored, quality-profile, and season/episode toggles.
 * All admin-only. PATCH /api/library/:id/status | monitored | quality-profile |
 * search-title | seasons/:season/monitored | episodes/:episodeId/monitored |
 * overrides | episodes/:episodeId/status
 */
const ARTWORK_FIELDS = [
  ["poster_url", "poster"],
  ["backdrop_url", "backdrop"],
] as const;

export const libraryMetaRoutes = new Hono<Env>()
  .patch("/:id/status", requireAdmin, jsonV(statusBody), async (c) => {
    try {
      const id = strictInt(c.req.param("id"));
      if (!Number.isFinite(id)) return badRequest("Invalid ID");
      const body = c.req.valid("json");
      const item = await updateLibraryStatus(id, body.status);
      return ok({
        item: mapLibraryMedia(item),
        status_adjusted: item.status !== body.status,
      });
    } catch (error) {
      return loggedServerError("Failed to update status", error);
    }
  })

  .patch("/:id/monitored", requireAdmin, jsonV(monitoredBody), async (c) => {
    try {
      const id = strictInt(c.req.param("id"));
      if (!Number.isFinite(id)) return badRequest("Invalid ID");
      const item = await updateLibraryMonitored(
        id,
        c.req.valid("json").monitored,
      );
      return ok({ item: mapLibraryMedia(item) });
    } catch (error) {
      return loggedServerError("Failed to update monitored status", error);
    }
  })

  .patch(
    "/:id/quality-profile",
    requireAdmin,
    jsonV(z.object({ quality_profile_id: z.union([z.number(), z.null()]) })),
    async (c) => {
      try {
        const id = strictInt(c.req.param("id"));
        if (!Number.isFinite(id)) return badRequest("Invalid ID");
        const body = c.req.valid("json");
        const existing = await findLibraryMedia(id);
        if (!existing) return notFound("Library item not found");

        let newProfile: Awaited<ReturnType<typeof loadProfileWithFormats>> =
          null;
        if (body.quality_profile_id != null) {
          newProfile = await loadProfileWithFormats(body.quality_profile_id);
          if (!newProfile) {
            return badRequest("Quality profile not found");
          }
        }

        const item = await updateLibraryQualityProfile(
          id,
          body.quality_profile_id,
        );

        // Detect whether existing files fail the new profile
        let needs_upgrade = false;
        let affected_episodes: number | undefined = undefined;

        const profileChanged =
          body.quality_profile_id !== existing.qualityProfileId;
        if (
          profileChanged &&
          existing.status === "downloaded" &&
          newProfile != null
        ) {
          const profileInput = profileToScoreInput(newProfile);

          if (existing.type === "movie") {
            const files = await listMovieFilesForUpgradeCheck(id);
            needs_upgrade = filesFailProfile(files, profileInput);
          } else {
            const failing = await downloadedEpisodesFailingProfile(
              id,
              profileInput,
            );
            if (failing.length > 0) {
              needs_upgrade = true;
              affected_episodes = failing.length;
            }
          }
        }

        return ok({
          item: {
            ...mapLibraryMedia(item),
            ...(needs_upgrade ? { needs_upgrade: true } : {}),
            ...(affected_episodes !== undefined ? { affected_episodes } : {}),
          },
        });
      } catch (error) {
        return loggedServerError("Failed to update quality profile", error);
      }
    },
  )

  .patch(
    "/:id/search-title",
    requireAdmin,
    jsonV(
      z.object({
        search_title_language: z.string().min(2).max(2),
        search_title: z.string().min(1).max(500),
      }),
    ),
    async (c) => {
      try {
        const id = strictInt(c.req.param("id"));
        if (!Number.isFinite(id)) return badRequest("Invalid ID");
        const body = c.req.valid("json");

        const language = body.search_title_language.trim().toLowerCase();
        const title = body.search_title.trim();
        if (!/^[a-z]{2}$/.test(language)) {
          return badRequest(
            "search_title_language must be a 2-letter ISO code",
          );
        }
        if (!title) return badRequest("search_title is required");

        const existing = await findLibraryMediaForSearchTitle(id);
        if (!existing) return notFound("Library item not found");

        const apiKey = await getLibraryTmdbApiKey();
        if (!apiKey) return tmdbNotConfigured();

        const mediaType = existing.type === "show" ? "tv" : "movie";
        const path =
          mediaType === "movie"
            ? `movie/${existing.tmdbId}`
            : `tv/${existing.tmdbId}`;
        const details = await tmdbApiFetch<{
          original_title?: string | null;
          original_name?: string | null;
          original_language?: string | null;
          translations?: unknown;
        }>(path, apiKey, {
          language: TMDB_LANGUAGE_LIBRARY_PERSISTENCE,
          append_to_response: "translations",
        });

        const originalTitle = toStringOrNull(
          mediaType === "movie"
            ? details.original_title
            : (details.original_name ?? details.original_title),
        );
        const originalLanguage = toStringOrNull(details.original_language);
        const translations = extractTitleTranslations(
          details.translations,
          mediaType,
        );
        const options = buildSearchTitleOptions({
          englishTitle: existing.title,
          originalTitle,
          originalLanguage,
          translations,
        });
        const allowed = options.some(
          (opt) =>
            opt.languageCode === language &&
            opt.title.toLocaleLowerCase() === title.toLocaleLowerCase(),
        );
        if (!allowed) {
          return badRequest(
            "search_title must match a TMDB title for the given language",
          );
        }

        const item = await updateLibrarySearchTitle(id, title, language);
        return ok({ item: mapLibraryMedia(item) });
      } catch (e) {
        console.warn("[library] search-title update failed:", e);
        return serverError("Failed to update search title");
      }
    },
  )

  .patch(
    "/:id/seasons/:season/monitored",
    requireAdmin,
    jsonV(monitoredBody),
    async (c) => {
      try {
        const mediaId = strictInt(c.req.param("id"));
        const season = strictInt(c.req.param("season"), 0);
        if (!Number.isFinite(mediaId) || !Number.isFinite(season)) {
          return badRequest("Invalid ID or season");
        }
        const updated = await setSeasonMonitored(
          mediaId,
          season,
          c.req.valid("json").monitored,
        );
        // Unmonitoring the last missing season can complete a show request.
        await recheckRequestAvailable(mediaId);
        return ok({ updated });
      } catch (error) {
        return loggedServerError(
          "Failed to update season monitored status",
          error,
        );
      }
    },
  )

  .patch(
    "/:id/monitored-seasons",
    requireAdmin,
    jsonV(
      z.object({
        // Absent season_mode saves only the new-season flag and leaves episode monitoring alone.
        season_mode: seasonModeSchema.optional(),
        seasons: z.array(z.number().int().positive()).optional(),
        monitor_new_seasons: z.boolean(),
      }),
    ),
    async (c) => {
      try {
        const id = strictInt(c.req.param("id"));
        if (!Number.isFinite(id)) return badRequest("Invalid ID");
        const body = c.req.valid("json");
        const existing = await findLibraryMedia(id);
        if (!existing) return notFound("Library item not found");
        if (existing.type !== "show") return badRequest("Not a show");
        if (body.season_mode === undefined) {
          if (body.seasons !== undefined) {
            return badRequest("seasons is only valid when season_mode is pick");
          }
          return ok({
            monitor_new_seasons: await setMonitorNewSeasons(
              id,
              body.monitor_new_seasons,
            ),
          });
        }
        const resolved = resolveSeasonChoice(
          {
            seasonMode: body.season_mode,
            seasons: body.seasons,
            monitorNewSeasons: body.monitor_new_seasons,
          },
          null,
        );
        if ("error" in resolved) return badRequest(resolved.error);
        const monitorNewSeasons = await setMonitoredSeasons(
          id,
          resolved.choice,
          resolved.monitorNewSeasons,
        );
        await recheckRequestAvailable(id);
        return ok({ monitor_new_seasons: monitorNewSeasons });
      } catch (error) {
        return loggedServerError("Failed to update monitored seasons", error);
      }
    },
  )

  .patch(
    "/:id/episodes/:episodeId/monitored",
    requireAdmin,
    jsonV(monitoredBody),
    async (c) => {
      try {
        const mediaId = strictInt(c.req.param("id"));
        const episodeId = strictInt(c.req.param("episodeId"));
        if (!Number.isFinite(mediaId) || !Number.isFinite(episodeId)) {
          return badRequest("Invalid ID or episode ID");
        }
        const ep = await setEpisodeMonitored(
          mediaId,
          episodeId,
          c.req.valid("json").monitored,
        );
        await recheckRequestAvailable(mediaId);
        return ok({ episode: { id: ep.id, monitored: ep.monitored } });
      } catch (error) {
        return loggedServerError(
          "Failed to update episode monitored status",
          error,
        );
      }
    },
  )

  .patch(
    "/:id/overrides",
    requireAdmin,
    jsonV(
      z.object({
        title: z.union([z.string(), z.null()]).optional(),
        sort_title: z.union([z.string(), z.null()]).optional(),
        year: z.union([z.number(), z.null()]).optional(),
        overview: z.union([z.string(), z.null()]).optional(),
        poster_url: z.union([z.string(), z.null()]).optional(),
        backdrop_url: z.union([z.string(), z.null()]).optional(),
      }),
    ),
    async (c) => {
      try {
        const id = strictInt(c.req.param("id"));
        if (!Number.isFinite(id)) return badRequest("Invalid ID");
        const body = c.req.valid("json");
        const existing = await findLibraryOverrides(id);
        if (!existing) return notFound("Library item not found");

        // Merge: existing overrides + incoming fields; null values remove the key
        const current = (existing.overrides ?? {}) as Record<string, unknown>;
        const merged: Record<string, unknown> = { ...current };
        for (const [key, val] of Object.entries(body)) {
          // An empty text override is a cleared one, here and in Jellyfin
          if (val === null || (typeof val === "string" && val.trim() === "")) {
            delete merged[key];
          } else {
            merged[key] = val;
          }
        }

        const item = await updateLibraryOverrides(id, merged);
        // Jellyfin clients (the TV app) read artwork from Jellyfin, so a picked image goes there too
        const pushes = ARTWORK_FIELDS.flatMap(([field, kind]) => {
          const url = body[field];
          return typeof url === "string" && /^https?:\/\//i.test(url)
            ? [
                pushArtworkToJellyfin(item, kind, url).then(
                  (result) => [kind, result] as const,
                ),
              ]
            : [];
        });
        // Jellyfin clients show Jellyfin's names too, so title, sort title and overview follow
        const text: TitleTextChanges = {};
        for (const field of ["title", "sort_title", "overview"] as const) {
          if (field in body) text[field] = body[field] ?? null;
        }
        const [artworkResults, metadata_sync] = await Promise.all([
          Promise.all(pushes),
          hasTextChanges(text) ? pushMetadataToJellyfin(item, text) : null,
        ]);
        const artwork_sync: Partial<Record<ArtworkKind, ArtworkSyncResult>> =
          Object.fromEntries(artworkResults);
        return ok({ item: mapLibraryMedia(item), artwork_sync, metadata_sync });
      } catch (error) {
        return loggedServerError("Failed to update overrides", error);
      }
    },
  )

  .patch(
    "/:id/episodes/:episodeId/status",
    requireAdmin,
    jsonV(statusBody),
    async (c) => {
      try {
        const mediaId = strictInt(c.req.param("id"));
        const episodeId = strictInt(c.req.param("episodeId"));
        if (!Number.isFinite(mediaId) || !Number.isFinite(episodeId)) {
          return badRequest("Invalid ID or episode ID");
        }
        const body = c.req.valid("json");
        const ep = await setEpisodeStatus(mediaId, episodeId, body.status);
        await recheckRequestAvailable(mediaId);
        return ok({
          episode: {
            id: ep.id,
            status: ep.status,
            search_attempts: ep.searchAttempts,
          },
          status_adjusted: ep.status !== body.status,
        });
      } catch (error) {
        return loggedServerError("Failed to update episode status", error);
      }
    },
  );

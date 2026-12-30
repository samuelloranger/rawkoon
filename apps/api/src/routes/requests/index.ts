import { strictInt } from "@rawkoon/api/utils/strictInt";
import { Hono } from "hono";
import { airingStateOf } from "@rawkoon/api/utils/medias/libraryAiring";
import { z } from "zod";
import { badRequest, conflict, notFound, ok } from "@rawkoon/api/errors";
import type {
  RequestTitleStatusResponse,
  SeasonMode,
} from "@rawkoon/shared/types";
import {
  requestersMayChooseSeasons,
  resolveSeasonChoice,
  seasonModeSchema,
} from "@rawkoon/api/services/library/seasonMonitoring";
import type { Env } from "@rawkoon/api/honoEnv";
import { requireAdmin, requireUser } from "@rawkoon/api/middleware/hono/auth";
import {
  dbId,
  jsonV,
  queryV,
  dbIdParam,
} from "@rawkoon/api/middleware/validate";
import {
  findTitleRequestState,
  listMediaRequests,
} from "@rawkoon/api/services/medias/requestQueries";
import {
  approveRequest,
  createRequest,
  deleteRequest,
  denyRequest,
} from "@rawkoon/api/services/mediaRequests";

/** A non-numeric id can't match a request, so it reads as not found. */
function requestId(raw: string): number | null {
  const id = strictInt(raw);
  return Number.isNaN(id) ? null : id;
}

const isTruthyFlag = (v: string | undefined) => v === "1" || v === "true";

function mapRequest(r: {
  id: number;
  tmdbId: number | null;
  type: string;
  title: string;
  author?: string | null;
  posterUrl: string | null;
  year: number | null;
  seasonMode?: string | null;
  seasons?: number[];
  status: string;
  requestedById: string;
  qualityProfileId: number | null;
  libraryMediaId: number | null;
  googleVolumeId?: string | null;
  bookQualityProfileId?: number | null;
  libraryBookId?: number | null;
  denyReason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  requestedBy?: { id: string; name: string | null } | null;
}) {
  return {
    id: r.id,
    tmdb_id: r.tmdbId,
    type: r.type,
    title: r.title,
    author: r.author ?? null,
    poster_url: r.posterUrl,
    year: r.year,
    season_mode: r.seasonMode ?? null,
    seasons: r.seasons ?? [],
    status: r.status,
    requested_by: {
      id: r.requestedBy?.id ?? r.requestedById,
      name: r.requestedBy?.name ?? null,
    },
    quality_profile_id: r.qualityProfileId,
    library_media_id: r.libraryMediaId,
    google_volume_id: r.googleVolumeId ?? null,
    book_quality_profile_id: r.bookQualityProfileId ?? null,
    library_book_id: r.libraryBookId ?? null,
    deny_reason: r.denyReason,
    created_at: r.createdAt.toISOString(),
    decided_at: r.decidedAt ? r.decidedAt.toISOString() : null,
  };
}

const createBody = z.union([
  z.object({
    type: z.union([z.literal("movie"), z.literal("show")]),
    tmdb_id: dbId,
    title: z.string(),
    poster_url: z.union([z.string(), z.null()]).optional(),
    year: z.union([z.number(), z.null()]).optional(),
    season_mode: seasonModeSchema.optional(),
    seasons: z.array(z.number().int().positive()).optional(),
  }),
  z.object({
    type: z.literal("book"),
    google_volume_id: z.string(),
    title: z.string(),
    author: z.union([z.string(), z.null()]).optional(),
    poster_url: z.union([z.string(), z.null()]).optional(),
    year: z.union([z.number(), z.null()]).optional(),
  }),
]);

// Mounted at /api/requests by the edge.
export const requestRoutes = new Hono<Env>()
  .use("*", requireUser)
  // GET /api/requests — admins see all, users see their own; ?mine=1 limits admins to theirs
  .get("/", queryV(z.object({ mine: z.string().optional() })), async (c) => {
    const user = c.get("user");
    // Filtering in the query keeps an admin's own requests from falling past the cap.
    const where =
      user.is_admin && !isTruthyFlag(c.req.valid("query").mine)
        ? {}
        : { requestedById: user.id };
    const rows = await listMediaRequests(where);
    return ok({ requests: rows.map(mapRequest) });
  })
  // GET /api/requests/status — library + request state for one title, for clients
  // that show it on a title page without loading the whole request list.
  .get(
    "/status",
    queryV(
      z.object({
        tmdb_id: dbIdParam,
        type: z.union([z.literal("movie"), z.literal("show")]),
      }),
    ),
    async (c) => {
      const { tmdb_id: tmdbId, type } = c.req.valid("query");
      const user = c.get("user");
      const [media, request] = await findTitleRequestState(tmdbId, type);
      const body: RequestTitleStatusResponse = {
        library: media
          ? {
              id: media.id,
              status: media.status,
              airing_state: airingStateOf(media),
              episode_count: media.episodeCount,
              downloaded_episode_count: media.downloadedEpisodeCount,
            }
          : null,
        // Someone else's request is shown by status only, like GET / hides it.
        request: request
          ? {
              id: request.id,
              status: request.status,
              deny_reason:
                user.is_admin || request.requestedById === user.id
                  ? request.denyReason
                  : null,
              mine: request.requestedById === user.id,
            }
          : null,
      };
      return ok(body);
    },
  )
  // POST /api/requests — any logged-in user creates a request
  .post("/", jsonV(createBody), async (c) => {
    const body = c.req.valid("json");
    const user = c.get("user");
    let seasonMode: SeasonMode | null = null;
    let seasons: number[] = [];
    if (body.type !== "book") {
      const wantsSeasons =
        body.season_mode !== undefined || body.seasons !== undefined;
      if (wantsSeasons && body.type !== "show") {
        return badRequest("Season options are only valid for shows");
      }
      if (wantsSeasons) {
        // Same shape rules as an add; the defaults are filled in at approval.
        const checked = resolveSeasonChoice(
          { seasonMode: body.season_mode, seasons: body.seasons },
          null,
        );
        if ("error" in checked) return badRequest(checked.error);
        // Admins aren't requesters, so the toggle only gates other users.
        if (user.is_admin || (await requestersMayChooseSeasons())) {
          seasonMode = body.season_mode ?? null;
          seasons = body.seasons ?? [];
        }
      }
    }
    const result = await createRequest(
      body.type === "book"
        ? {
            type: "book",
            googleVolumeId: body.google_volume_id,
            title: body.title,
            author: body.author ?? null,
            posterUrl: body.poster_url ?? null,
            year: body.year ?? null,
            userId: user.id,
          }
        : {
            type: body.type,
            tmdbId: body.tmdb_id,
            title: body.title,
            posterUrl: body.poster_url ?? null,
            year: body.year ?? null,
            userId: user.id,
            autoApprove: !!user.is_admin,
            seasonMode,
            seasons,
          },
    );
    if (!result.ok) {
      // Duplicate requests use conflict() (409) so the client can special-case
      // "already requested" instead of showing a generic error; every other
      // rejection reason stays a 400.
      if (result.reason === "already_requested") {
        return conflict("Already requested");
      }
      return badRequest("Already in your library");
    }
    // Only the id: the iOS app decodes this body strictly as [String: Int].
    return ok({ id: result.id });
  })
  // Admin-only: approve / deny
  .post(
    "/:id/approve",
    requireAdmin,
    jsonV(
      z.object({
        quality_profile_id: dbId,
        season_mode: seasonModeSchema.optional(),
        seasons: z.array(z.number().int().positive()).optional(),
        monitor_new_seasons: z.boolean().optional(),
      }),
    ),
    async (c) => {
      const id = requestId(c.req.param("id"));
      if (id == null) return notFound("Request not found");
      const body = c.req.valid("json");
      const result = await approveRequest(
        id,
        body.quality_profile_id,
        c.get("user").id,
        {
          seasonMode: body.season_mode,
          seasons: body.seasons,
          monitorNewSeasons: body.monitor_new_seasons,
        },
      );
      if (!result.ok) {
        if (result.reason === "not_found") return notFound("Request not found");
        if (result.reason === "invalid_seasons") {
          return badRequest(result.message);
        }
        if (result.reason === "invalid_profile")
          return badRequest("Quality profile not found");
        return badRequest("Request is not pending");
      }
      return ok(result);
    },
  )
  .post(
    "/:id/deny",
    requireAdmin,
    jsonV(z.object({ deny_reason: z.string().optional() })),
    async (c) => {
      const id = requestId(c.req.param("id"));
      if (id == null) return notFound("Request not found");
      const result = await denyRequest(
        id,
        c.get("user").id,
        c.req.valid("json").deny_reason,
      );
      if (!result.ok) {
        return result.reason === "not_found"
          ? notFound("Request not found")
          : badRequest("Request is not pending");
      }
      return ok({ ok: true });
    },
  )
  // DELETE /api/requests/:id — requesters withdraw their own pending or denied
  // requests; admins delete anyone's.
  .delete("/:id", async (c) => {
    const id = requestId(c.req.param("id"));
    if (id == null) return notFound("Request not found");
    const user = c.get("user");
    const result = await deleteRequest(id, user.id, !!user.is_admin);
    if (!result.ok) {
      return result.reason === "not_found"
        ? notFound("Request not found")
        : badRequest("Request can't be deleted");
    }
    return ok({ ok: true });
  })
  .notFound(() => notFound("Not found"));

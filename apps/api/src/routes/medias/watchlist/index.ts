import { strictInt } from "@rawkoon/api/utils/strictInt";
import { Hono } from "hono";
import { z } from "zod";
import { badRequest, ok, loggedServerError } from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { requireUser } from "@rawkoon/api/middleware/hono/auth";
import { dbId, jsonV } from "@rawkoon/api/middleware/validate";
import {
  deleteWatchlistItems,
  listWatchlistItems,
  upsertWatchlistItem,
} from "@rawkoon/api/services/medias/watchlist";

function parseYmdToDbDate(ymd: string | null | undefined): Date | null {
  if (ymd == null || ymd === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  return new Date(`${ymd}T00:00:00.000Z`);
}

// Mounted at /api/medias/watchlist by the medias parent (prefix dropped here).
export const mediasWatchlistRoutes = new Hono<Env>()
  .get("/", requireUser, async (c) => {
    try {
      const items = await listWatchlistItems(c.get("user").id);
      return ok({
        items: items.map((item) => ({
          id: item.id,
          tmdb_id: item.tmdbId,
          media_type: item.mediaType as "movie" | "tv",
          title: item.title,
          poster_url: item.posterUrl,
          overview: item.overview,
          release_year: item.releaseYear,
          vote_average: item.voteAverage,
          added_at: item.addedAt.toISOString(),
          movie_release_date: item.movieReleaseDate
            ? item.movieReleaseDate.toISOString().slice(0, 10)
            : null,
        })),
      });
    } catch (error) {
      return loggedServerError("Failed to fetch watchlist", error);
    }
  })

  // POST /api/medias/watchlist — add (idempotent)
  .post(
    "/",
    requireUser,
    jsonV(
      // Zod strips unknown keys by default (no .strict()), so extra fields are ignored.
      z.object({
        tmdb_id: dbId,
        media_type: z.string(),
        title: z.string(),
        poster_url: z.union([z.string(), z.null()]).optional(),
        overview: z.union([z.string(), z.null()]).optional(),
        release_year: z.union([z.number(), z.null()]).optional(),
        vote_average: z.union([z.number(), z.null()]).optional(),
        release_date: z.union([z.string(), z.null()]).optional(),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const isMovie = body.media_type === "movie";
        const movieDate = isMovie
          ? parseYmdToDbDate(body.release_date ?? undefined)
          : null;
        const item = await upsertWatchlistItem({
          userId: c.get("user").id,
          tmdbId: body.tmdb_id,
          mediaType: body.media_type,
          title: body.title,
          posterUrl: body.poster_url ?? null,
          overview: body.overview ?? null,
          releaseYear: body.release_year ?? null,
          voteAverage: body.vote_average ?? null,
          isMovie,
          movieDate,
          releaseDateProvided: body.release_date !== undefined,
        });
        return ok({ id: item.id, added: true });
      } catch (error) {
        return loggedServerError("Failed to add to watchlist", error);
      }
    },
  )

  // DELETE /api/medias/watchlist/:tmdbId?type=movie|tv
  .delete("/:tmdbId", requireUser, async (c) => {
    const tmdbId = strictInt(c.req.param("tmdbId"));
    if (isNaN(tmdbId)) return badRequest("Invalid tmdbId");
    const type = c.req.query("type");
    if (!type) return badRequest("Missing type query param");

    try {
      await deleteWatchlistItems(c.get("user").id, tmdbId, type);

      return ok({ success: true });
    } catch (error) {
      return loggedServerError("Failed to remove from watchlist", error);
    }
  });

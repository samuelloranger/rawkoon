import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "@rawkoon/api/honoEnv";
import { requireAdmin } from "@rawkoon/api/middleware/hono/auth";
import { jsonV, paramV, dbIdParam } from "@rawkoon/api/middleware/validate";
import {
  badGateway,
  badRequest,
  conflict,
  notFound,
  ok,
  serverError,
} from "@rawkoon/api/errors";
import { findBookEditionId } from "@rawkoon/api/services/books/bookEditionLookup";
import {
  grabBookRelease,
  searchAndGrabBook,
  searchBookReleases,
} from "@rawkoon/api/services/books/bookGrabber";

const editionParams = z.object({
  id: dbIdParam,
  kind: z.union([z.literal("ebook"), z.literal("audiobook")]),
});

/**
 * Interactive search and grab.
 *   GET  /api/books/:id/editions/:kind/search   — list scored candidates
 *   POST /api/books/:id/editions/:kind/grab     — grab a chosen release
 *   POST /api/books/:id/editions/:kind/auto     — search and grab the best
 */
export const bookGrabRoutes = new Hono<Env>()
  .get(
    "/:id/editions/:kind/search",
    requireAdmin,
    paramV(editionParams),
    async (c) => {
      const params = c.req.valid("param");
      const editionId = await findBookEditionId(params.id, params.kind);
      if (editionId === null) return notFound("Edition not found");

      const { releases, indexerWarnings, error, unreachable } =
        await searchBookReleases(editionId);
      if (error) {
        if (!unreachable) return badRequest(error);
        return badGateway(
          indexerWarnings.map((w) => `${w.name}: ${w.error}`).join("; ") ||
            error,
        );
      }

      return ok({ releases, indexer_warnings: indexerWarnings });
    },
  )

  .post(
    "/:id/editions/:kind/grab",
    requireAdmin,
    paramV(editionParams),
    jsonV(
      z.object({
        release_title: z.string(),
        download_url: z.string().optional(),
        magnet_url: z.string().optional(),
        indexer: z.string().nullable().optional(),
      }),
    ),
    async (c) => {
      try {
        const params = c.req.valid("param");
        const body = c.req.valid("json");
        const editionId = await findBookEditionId(params.id, params.kind);
        if (editionId === null) return notFound("Edition not found");

        const url = body.download_url?.trim() || body.magnet_url?.trim();
        if (!url) {
          return badRequest("download_url or magnet_url is required");
        }

        const result = await grabBookRelease({
          editionId: editionId,
          downloadUrl: url,
          releaseTitle: body.release_title,
          indexer: body.indexer ?? null,
        });

        // Refusals use the shared conflict() helper: the whole app returns
        // { error } on failure, and the web client's error extractor reads
        // exactly that field. Returning { reason } instead lost the message and
        // surfaced a bare "HTTP error! status: 409".
        if (!result.grabbed) return conflict(result.reason);
        return ok({ grabbed: true, release_title: result.releaseTitle });
      } catch (err) {
        console.error("Book grab error:", err);
        return serverError("Grab failed");
      }
    },
  )

  .post(
    "/:id/editions/:kind/auto",
    requireAdmin,
    paramV(editionParams),
    async (c) => {
      try {
        const params = c.req.valid("param");
        const editionId = await findBookEditionId(params.id, params.kind);
        if (editionId === null) return notFound("Edition not found");

        const result = await searchAndGrabBook(editionId, "manual_search");
        if (!result.grabbed) return conflict(result.reason);
        return ok({ grabbed: true, release_title: result.releaseTitle });
      } catch (err) {
        console.error("Book auto-grab error:", err);
        return serverError("Grab failed");
      }
    },
  );

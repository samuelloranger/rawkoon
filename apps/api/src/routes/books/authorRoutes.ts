import { Hono } from "hono";
import { z } from "zod";

import type { Env } from "@rawkoon/api/honoEnv";
import { ensureAdmin, requireUser } from "@rawkoon/api/middleware/hono/auth";
import { jsonV, paramV, queryV } from "@rawkoon/api/middleware/validate";
import { badRequest, notFound, ok } from "@rawkoon/api/errors";
import { bookQualityProfileIdExists } from "@rawkoon/api/services/books/bookQualityProfileStore";
import {
  findAuthorMonitorState,
  listAuthors,
  searchAuthorsByName,
  updateAuthorMonitoring,
} from "@rawkoon/api/services/books/authorStore";
import type { Author, BookEditionKind } from "@rawkoon/shared/types";

const KINDS: BookEditionKind[] = ["ebook", "audiobook"];

type AuthorRow = {
  id: number;
  googleAuthorName: string;
  sortName: string | null;
  imageUrl: string | null;
  bio: string | null;
  monitored: boolean;
  monitorFrom: Date | null;
  monitorEditionKinds: readonly string[];
  monitorLanguages: readonly string[];
  bookQualityProfileId: number | null;
  lastCheckedAt: Date | null;
  _count?: { bookLinks: number };
};

const mapAuthor = (row: AuthorRow): Author => ({
  id: row.id,
  name: row.googleAuthorName,
  sort_name: row.sortName,
  image_url: row.imageUrl,
  bio: row.bio,
  monitored: row.monitored,
  monitor_from: row.monitorFrom?.toISOString() ?? null,
  monitor_edition_kinds: row.monitorEditionKinds.filter(
    (k): k is BookEditionKind => KINDS.includes(k as BookEditionKind),
  ),
  monitor_languages: [...row.monitorLanguages],
  book_quality_profile_id: row.bookQualityProfileId,
  last_checked_at: row.lastCheckedAt?.toISOString() ?? null,
  book_count: row._count?.bookLinks ?? 0,
});

/**
 * Authors and author monitoring.
 *   GET   /api/authors          — every author in the library, monitored first
 *   GET   /api/authors/search   — filter by name
 *   PATCH /api/authors/:id      — monitoring (admin)
 *
 * Authors are created as a side effect of adding a book, never directly: an
 * author with no books is not something the library has an opinion about.
 */
export const authorRoutes = new Hono<Env>()
  .get("/", requireUser, async () => {
    const authors = await listAuthors();
    return ok({ authors: authors.map(mapAuthor) });
  })

  .get(
    "/search",
    requireUser,
    queryV(z.object({ q: z.string().optional() })),
    async (c) => {
      const q = c.req.valid("query").q?.trim();
      if (!q) return ok({ authors: [] });
      const authors = await searchAuthorsByName(q);
      return ok({ authors: authors.map(mapAuthor) });
    },
  )

  .patch(
    "/:id",
    requireUser,
    paramV(z.object({ id: z.coerce.number() })),
    jsonV(
      z.object({
        monitored: z.boolean().optional(),
        monitor_from: z.string().nullable().optional(),
        monitor_edition_kinds: z.array(z.string()).optional(),
        monitor_languages: z.array(z.string()).optional(),
        book_quality_profile_id: z.coerce.number().nullable().optional(),
      }),
    ),
    async (c) => {
      const denied = ensureAdmin(c.get("user"));
      if (denied) return denied;

      const params = c.req.valid("param");
      const body = c.req.valid("json");
      const author = await findAuthorMonitorState(params.id);
      if (!author) return notFound("Author not found");

      if (body.monitor_edition_kinds) {
        const invalid = body.monitor_edition_kinds.filter(
          (k) => !KINDS.includes(k as BookEditionKind),
        );
        if (invalid.length > 0) {
          return badRequest(
            "monitor_edition_kinds must contain only ebook and/or audiobook",
          );
        }
      }

      // ISO 639-1 only: the codes are compared against the provider's own
      // two-letter language field, so anything else can never match.
      let monitorLanguages: string[] | undefined;
      if (body.monitor_languages !== undefined) {
        const normalized = body.monitor_languages.map((l) =>
          l.trim().toLowerCase(),
        );
        if (normalized.some((l) => !/^[a-z]{2}$/.test(l))) {
          return badRequest("monitor_languages must contain ISO 639-1 codes");
        }
        monitorLanguages = [...new Set(normalized)];
      }

      if (body.book_quality_profile_id != null) {
        if (!(await bookQualityProfileIdExists(body.book_quality_profile_id)))
          return notFound("Book quality profile not found");
      }

      let monitorFrom: Date | null | undefined;
      if (body.monitor_from !== undefined) {
        if (body.monitor_from === null) {
          monitorFrom = null;
        } else {
          const parsed = new Date(body.monitor_from);
          if (Number.isNaN(parsed.getTime())) {
            return badRequest("monitor_from must be a valid date");
          }
          monitorFrom = parsed;
        }
      } else if (body.monitored === true && !author.monitored) {
        // Turning monitoring on without a date means "from now" — without this
        // the first check would pull the author's whole backlist.
        monitorFrom = author.monitorFrom ?? new Date();
      }

      const updated = await updateAuthorMonitoring(author.id, {
        monitored: body.monitored,
        monitorFrom,
        monitorEditionKinds: body.monitor_edition_kinds,
        monitorLanguages,
        bookQualityProfileId: body.book_quality_profile_id,
      });

      return ok({ author: mapAuthor(updated) });
    },
  );

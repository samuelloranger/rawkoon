import type { TitleLanguage } from "@rawkoon/shared/constants";
import { db } from "@rawkoon/api/db/client";
import type {
  LibrarySortBy,
  LibrarySortDir,
} from "@rawkoon/api/routes/library/libraryListQuery";

/** A LibraryMedia collection, as the Prisma 8 client types it. */
export type LibraryMediaQuery = typeof db.orm.public.LibraryMedia;

/**
 * The relations and columns every library item response is mapped from.
 *
 * Deliberately does NOT include `episodes`. Episode/season counts come from the
 * persisted rollup columns (library_media.episode_count / …), and the sizes come
 * from library_media.total_size_bytes, both maintained by DB triggers. Adding
 * `episodes` here re-introduces a per-row fan-out over every episode and every
 * episode file on the library list endpoint.
 */
export function includeLibraryMedia<C extends LibraryMediaQuery>(c: C) {
  return c
    .include("qualityProfile", (p) => p.select("id", "name"))
    .include("titles", (t) => t.select("language", "title"))
    .include("files", (f) =>
      f.select(
        "sizeBytes",
        "resolution",
        "videoCodec",
        "hdrFormat",
        "audioFormat",
        "durationSecs",
        "languageTags",
      ),
    );
}

/**
 * ORDER BY for GET /api/library. Aggregate/display sorts use persisted
 * summary columns on library_media (maintained by DB triggers), so list
 * pagination is plain offset/limit. With `titleLanguage`, titles sort as the
 * caller sees them: an overridden title, then that language's, then the default.
 */
export function applyLibraryOrder(
  c: LibraryMediaQuery,
  sortBy: LibrarySortBy,
  sortDir: LibrarySortDir,
  titleLanguage?: TitleLanguage,
): LibraryMediaQuery {
  const asc = sortDir === "asc";
  const byId = (q: LibraryMediaQuery) =>
    q.orderBy((m) => (asc ? m.id.asc() : m.id.desc()));
  switch (sortBy) {
    case "added_at":
      return byId(c.orderBy((m) => (asc ? m.addedAt.asc() : m.addedAt.desc())));
    case "status":
      return byId(c.orderBy((m) => (asc ? m.status.asc() : m.status.desc())));
    case "digital_release_date":
      return byId(
        c.orderBy((m) =>
          asc
            ? m.digitalReleaseDate.asc({ nulls: "last" })
            : m.digitalReleaseDate.desc({ nulls: "last" }),
        ),
      );
    case "title":
      if (titleLanguage)
        return byId(
          c.orderBy((m, { fns }) => {
            const shown = fns.raw`CASE
              WHEN ${m.overrides}->>'title' IS NOT NULL THEN ${m.listTitle}
              ELSE COALESCE(
                (SELECT t.sort_title FROM library_media_titles t
                 WHERE t.media_id = ${m.id} AND t.language = ${titleLanguage}),
                ${m.listTitle})
            END`.returns("pg/text@1");
            return asc ? shown.asc() : shown.desc();
          }),
        );
      return byId(
        c.orderBy((m) => (asc ? m.listTitle.asc() : m.listTitle.desc())),
      );
    case "year":
      return byId(
        c.orderBy((m) =>
          asc
            ? m.listYear.asc({ nulls: "last" })
            : m.listYear.desc({ nulls: "last" }),
        ),
      );
    case "file_size":
      // nulls always last (no files → null total), regardless of direction.
      return byId(
        c.orderBy((m) =>
          asc
            ? m.totalSizeBytes.asc({ nulls: "last" })
            : m.totalSizeBytes.desc({ nulls: "last" }),
        ),
      );
    case "last_grabbed_at":
      // null treated as oldest (epoch): asc → nulls first, desc → nulls last.
      return byId(
        c.orderBy((m) =>
          asc
            ? m.lastGrabbedAt.asc({ nulls: "first" })
            : m.lastGrabbedAt.desc({ nulls: "last" }),
        ),
      );
  }
}

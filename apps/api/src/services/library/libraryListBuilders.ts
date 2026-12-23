import { db } from "@rawkoon/api/db/client";
import type {
  LibrarySortBy,
  LibrarySortDir,
} from "@rawkoon/api/routes/library/libraryListQuery";

/** A LibraryMedia collection, as the Prisma 8 client types it. */
export type LibraryMediaQuery = typeof db.orm.public.LibraryMedia;

/** Prisma 8 twin of `libraryMediaInclude`: the same relations and columns. */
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
 * pagination is plain offset/limit: no $queryRaw.
 */
export function applyLibraryOrder(
  c: LibraryMediaQuery,
  sortBy: LibrarySortBy,
  sortDir: LibrarySortDir,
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

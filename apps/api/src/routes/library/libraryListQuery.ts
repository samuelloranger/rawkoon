import { db } from "@rawkoon/api/db/client";

export type LibrarySortBy =
  | "added_at"
  | "last_grabbed_at"
  | "title"
  | "year"
  | "status"
  | "digital_release_date"
  | "file_size";
export type LibrarySortDir = "asc" | "desc";

const VALID_SORT_BY = new Set<LibrarySortBy>([
  "added_at",
  "last_grabbed_at",
  "title",
  "year",
  "status",
  "digital_release_date",
  "file_size",
]);

export function parseLibrarySort(
  sortBy?: string,
  sortDir?: string,
): { sortBy: LibrarySortBy; sortDir: LibrarySortDir } {
  const by: LibrarySortBy = VALID_SORT_BY.has(sortBy as LibrarySortBy)
    ? (sortBy as LibrarySortBy)
    : "added_at";
  const dir: LibrarySortDir = sortDir === "asc" ? "asc" : "desc";
  return { sortBy: by, sortDir: dir };
}

/** A LibraryMedia query builder, as the Prisma 8 client types it. */
type LibraryMediaQuery = typeof db.orm.public.LibraryMedia;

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

export function slicePage<T>(
  rows: T[],
  limit: number,
): { items: T[]; has_more: boolean } {
  const has_more = rows.length > limit;
  return { items: has_more ? rows.slice(0, limit) : rows, has_more };
}

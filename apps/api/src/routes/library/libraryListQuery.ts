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

export function slicePage<T>(
  rows: T[],
  limit: number,
): { items: T[]; has_more: boolean } {
  const has_more = rows.length > limit;
  return { items: has_more ? rows.slice(0, limit) : rows, has_more };
}

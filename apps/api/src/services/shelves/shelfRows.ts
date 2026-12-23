/** The columns a shelf and its entries are read with, shared by the shelf and entry services. */
export const shelfRowFields = [
  "id",
  "name",
  "description",
  "orderMode",
  "coverStyle",
  "coverTmdbId",
  "coverType",
  "coverFile",
  "coverUrl",
  "homeRow",
  "visibleFrom",
  "visibleTo",
  "seedKey",
  "rules",
  "autoJoin",
  "position",
] as const;

export const entryRowFields = [
  "id",
  "shelfId",
  "tmdbId",
  "type",
  "season",
  "position",
  "groupLabel",
  "source",
  "excluded",
  "title",
  "year",
  "posterPath",
  "addedAt",
] as const;

/** The key an entry's library row is found by: its kind and TMDB id. */
export const key = (type: string, tmdbId: number) => `${type}:${tmdbId}`;

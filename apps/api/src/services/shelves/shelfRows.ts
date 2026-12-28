/** The columns a shelf and its entries are read with, shared by the shelf and entry services. */
export const shelfColumns = [
  "id",
  "name",
  "description",
  "order_mode",
  "cover_style",
  "cover_tmdb_id",
  "cover_type",
  "cover_file",
  "cover_url",
  "home_row",
  "visible_from",
  "visible_to",
  "seed_key",
  "rules",
  "auto_join",
  "position",
] as const;

export const entryColumns = [
  "id",
  "shelf_id",
  "tmdb_id",
  "type",
  "season",
  "position",
  "group_label",
  "source",
  "excluded",
  "title",
  "year",
  "poster_path",
  "added_at",
] as const;

/** The key an entry's library row is found by: its kind and TMDB id. */
export const key = (type: string, tmdbId: number) => `${type}:${tmdbId}`;

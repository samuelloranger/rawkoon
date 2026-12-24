import type {
  ShelfEntryView,
  ShelfMediaType,
  ShelfMembership,
} from "@rawkoon/shared/types";
import { type ExpressionBuilder, sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
import { camelRow } from "@rawkoon/api/db/rows";
import {
  libraryArtwork,
  loadLibraryRefs,
  loadLibrarySeasons,
  mapShelfEntries,
  orderModeOf,
  type ShelfEntryRow,
  type ShelfRow,
} from "./shelfMapping";
import { fetchShelfTitle, fetchShelfTmdbKey } from "./shelfTmdb";
import { shelfColumns, entryColumns, key } from "./shelfRows";

export type AddEntryInput = {
  tmdbId: number;
  type: ShelfMediaType;
  season?: number | null;
  position?: number;
  groupLabel?: string | null;
};

export type AddEntryResult =
  | { ok: true; entry: ShelfEntryView }
  | {
      ok: false;
      reason:
        | "shelf_not_found"
        | "title_not_found"
        | "tmdb_not_configured"
        | "invalid_season";
    };

/** A null season is the whole title: `IS NULL`, never `= NULL`. */
const sameSeason =
  (season: number | null) => (eb: ExpressionBuilder<DB, "shelf_entries">) =>
    season == null ? eb("season", "is", null) : eb("season", "=", season);

export async function addShelfEntry(
  shelfId: number,
  input: AddEntryInput,
): Promise<AddEntryResult> {
  if (input.season != null && input.type !== "show") {
    return { ok: false, reason: "invalid_season" };
  }
  const season = input.season ?? null;
  const shelfRow = await db
    .selectFrom("shelves")
    .select(shelfColumns)
    .where("id", "=", shelfId)
    .executeTakeFirst();
  const shelf: ShelfRow | null = shelfRow ? camelRow(shelfRow) : null;
  if (!shelf) return { ok: false, reason: "shelf_not_found" };

  // An existing entry is returned as-is, so the add is idempotent; a title a
  // rule excluded comes back when added by hand.
  const existingRow = await db
    .selectFrom("shelf_entries")
    .select(entryColumns)
    .where("shelf_id", "=", shelfId)
    .where("tmdb_id", "=", input.tmdbId)
    .where("type", "=", input.type)
    .where(sameSeason(season))
    .limit(1)
    .executeTakeFirst();
  const existing: ShelfEntryRow | null = existingRow
    ? camelRow(existingRow)
    : null;
  if (existing) {
    if (existing.excluded) {
      await db
        .updateTable("shelf_entries")
        .set({ excluded: false, source: "manual" })
        .where("id", "=", existing.id)
        .returning("id")
        .executeTakeFirstOrThrow();
      existing.excluded = false;
    }
    const refs = await loadLibraryRefs([existing]);
    const seasons = await loadLibrarySeasons([existing]);
    return {
      ok: true,
      entry: mapShelfEntries(
        [existing],
        refs,
        orderModeOf(shelf.orderMode),
        true,
        seasons,
      )[0] as ShelfEntryView,
    };
  }

  const refs = await loadLibraryRefs([input]);
  const ref = refs.get(key(input.type, input.tmdbId));
  let title: string;
  let year: number | null;
  let posterPath: string | null = null;
  if (ref) {
    const art = libraryArtwork(ref);
    title = art.title ?? "";
    year = art.year;
  } else {
    const apiKey = await fetchShelfTmdbKey();
    if (!apiKey) return { ok: false, reason: "tmdb_not_configured" };
    const fetched = await fetchShelfTitle(apiKey, input.tmdbId, input.type);
    if (!fetched) return { ok: false, reason: "title_not_found" };
    title = fetched.title;
    year = fetched.year;
    posterPath = fetched.posterPath;
  }
  if (!title) return { ok: false, reason: "title_not_found" };

  // The lookup above can lose a race with another add of the same title (Postgres
  // treats two NULL seasons as distinct), so the write re-checks under a lock:
  // concurrent adds of one title end with one entry, not two.
  const lock = `shelf-entry:${shelfId}:${input.type}:${input.tmdbId}:${season ?? 0}`;
  const created = await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${lock}))`.execute(trx);
    const racedRow = await trx
      .selectFrom("shelf_entries")
      .select(entryColumns)
      .where("shelf_id", "=", shelfId)
      .where("tmdb_id", "=", input.tmdbId)
      .where("type", "=", input.type)
      .where(sameSeason(season))
      .limit(1)
      .executeTakeFirst();
    const raced: ShelfEntryRow | null = racedRow ? camelRow(racedRow) : null;
    if (raced) {
      if (raced.excluded) {
        await trx
          .updateTable("shelf_entries")
          .set({ excluded: false, source: "manual" })
          .where("id", "=", raced.id)
          .returning("id")
          .executeTakeFirstOrThrow();
        raced.excluded = false;
      }
      return raced;
    }
    const last = await trx
      .selectFrom("shelf_entries")
      .select("position")
      .where("shelf_id", "=", shelfId)
      .orderBy("position", "desc")
      .limit(1)
      .executeTakeFirst();
    // An explicit position inserts there, pushing the titles at or after it down
    if (input.position != null) {
      await trx
        .updateTable("shelf_entries")
        .set((eb) => ({ position: eb("position", "+", 1) }))
        .where("shelf_id", "=", shelfId)
        .where("position", ">=", input.position)
        .execute();
    }
    const row = await trx
      .insertInto("shelf_entries")
      .values({
        shelf_id: shelfId,
        tmdb_id: input.tmdbId,
        type: input.type,
        season,
        position: input.position ?? (last?.position ?? -1) + 1,
        group_label: input.groupLabel ?? null,
        source: "manual",
        title,
        year,
        poster_path: posterPath,
      })
      .returning(entryColumns)
      .executeTakeFirstOrThrow();
    return camelRow(row);
  });
  const createdRefs = await loadLibraryRefs([created]);
  const createdSeasons = await loadLibrarySeasons([created]);
  return {
    ok: true,
    entry: mapShelfEntries(
      [created],
      createdRefs,
      orderModeOf(shelf.orderMode),
      true,
      createdSeasons,
    )[0] as ShelfEntryView,
  };
}

export async function reorderShelfEntries(
  shelfId: number,
  moves: Array<{ id: number; position: number; groupLabel: string | null }>,
): Promise<boolean> {
  if (!moves.length) return true;
  const owned = await db
    .selectFrom("shelf_entries")
    .select("id")
    .where("shelf_id", "=", shelfId)
    .where(
      "id",
      "in",
      moves.map((m) => m.id),
    )
    .execute();
  if (owned.length !== new Set(moves.map((m) => m.id)).size) return false;
  await db.transaction().execute(async (trx) => {
    for (const move of moves) {
      await trx
        .updateTable("shelf_entries")
        .set({ position: move.position, group_label: move.groupLabel })
        .where("id", "=", move.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  });
  return true;
}

/** Remove an entry; a rule-sourced one is excluded instead so rules never re-add it. */
export async function removeShelfEntry(
  shelfId: number,
  entryId: number,
): Promise<"deleted" | "excluded" | "not_found"> {
  const entry = await db
    .selectFrom("shelf_entries")
    .select(["id", "source"])
    .where("id", "=", entryId)
    .where("shelf_id", "=", shelfId)
    .limit(1)
    .executeTakeFirst();
  if (!entry) return "not_found";
  if (entry.source === "rule") {
    await db
      .updateTable("shelf_entries")
      .set({ excluded: true })
      .where("id", "=", entry.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return "excluded";
  }
  await db
    .deleteFrom("shelf_entries")
    .where("id", "=", entry.id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return "deleted";
}

/** Shelves for the "Add to shelf" menus, with whether each holds the whole title. */
export async function shelvesForTitle(
  tmdbId: number,
  type: ShelfMediaType,
): Promise<ShelfMembership[]> {
  const shelves = await db
    .selectFrom("shelves")
    .select(["id", "name", "order_mode"])
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const entries = await db
    .selectFrom("shelf_entries")
    .select(["id", "shelf_id", "excluded"])
    .where("tmdb_id", "=", tmdbId)
    .where("type", "=", type)
    .where("season", "is", null)
    .execute();
  const byShelf = new Map(entries.map((entry) => [entry.shelf_id, entry]));
  return shelves.map((shelf) => {
    const entry = byShelf.get(shelf.id);
    const holds = !!entry && !entry.excluded;
    return {
      id: shelf.id,
      name: shelf.name,
      holds,
      entry_id: holds ? (entry?.id ?? null) : null,
      order_mode: orderModeOf(shelf.order_mode),
    };
  });
}

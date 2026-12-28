import { equals } from "@rawkoon/api/db/rows";
import type {
  ShelfEntryView,
  ShelfMediaType,
  ShelfMembership,
} from "@rawkoon/shared/types";
import { type ExpressionBuilder, sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";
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

export async function addShelfEntry(
  shelfId: number,
  input: AddEntryInput,
): Promise<AddEntryResult> {
  if (input.season != null && input.type !== "show") {
    return { ok: false, reason: "invalid_season" };
  }
  const season = input.season ?? null;
  const shelf = await db
    .selectFrom("shelves")
    .select(shelfColumns)
    .where("id", "=", shelfId)
    .executeTakeFirst();
  if (!shelf) return { ok: false, reason: "shelf_not_found" };

  // An existing entry is returned as-is, so the add is idempotent; a title a
  // rule excluded comes back when added by hand.
  const existing = await db
    .selectFrom("shelfEntries")
    .select(entryColumns)
    .where("shelfId", "=", shelfId)
    .where("tmdbId", "=", input.tmdbId)
    .where("type", "=", input.type)
    .where("season", equals(season), season)
    .limit(1)
    .executeTakeFirst();
  if (existing) {
    if (existing.excluded) {
      await db
        .updateTable("shelfEntries")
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
    const raced = await trx
      .selectFrom("shelfEntries")
      .select(entryColumns)
      .where("shelfId", "=", shelfId)
      .where("tmdbId", "=", input.tmdbId)
      .where("type", "=", input.type)
      .where("season", equals(season), season)
      .limit(1)
      .executeTakeFirst();
    if (raced) {
      if (raced.excluded) {
        await trx
          .updateTable("shelfEntries")
          .set({ excluded: false, source: "manual" })
          .where("id", "=", raced.id)
          .returning("id")
          .executeTakeFirstOrThrow();
        raced.excluded = false;
      }
      return raced;
    }
    const last = await trx
      .selectFrom("shelfEntries")
      .select("position")
      .where("shelfId", "=", shelfId)
      .orderBy("position", "desc")
      .limit(1)
      .executeTakeFirst();
    // An explicit position inserts there, pushing the titles at or after it down
    if (input.position != null) {
      await trx
        .updateTable("shelfEntries")
        .set((eb) => ({ position: eb("position", "+", 1) }))
        .where("shelfId", "=", shelfId)
        .where("position", ">=", input.position)
        .execute();
    }
    const row = await trx
      .insertInto("shelfEntries")
      .values({
        shelfId,
        tmdbId: input.tmdbId,
        type: input.type,
        season,
        position: input.position ?? (last?.position ?? -1) + 1,
        groupLabel: input.groupLabel ?? null,
        source: "manual",
        title,
        year,
        posterPath,
      })
      .returning(entryColumns)
      .executeTakeFirstOrThrow();
    return row;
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
    .selectFrom("shelfEntries")
    .select("id")
    .where("shelfId", "=", shelfId)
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
        .updateTable("shelfEntries")
        .set({ position: move.position, groupLabel: move.groupLabel })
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
    .selectFrom("shelfEntries")
    .select(["id", "source"])
    .where("id", "=", entryId)
    .where("shelfId", "=", shelfId)
    .limit(1)
    .executeTakeFirst();
  if (!entry) return "not_found";
  if (entry.source === "rule") {
    await db
      .updateTable("shelfEntries")
      .set({ excluded: true })
      .where("id", "=", entry.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    return "excluded";
  }
  await db
    .deleteFrom("shelfEntries")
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
    .select(["id", "name", "orderMode"])
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const entries = await db
    .selectFrom("shelfEntries")
    .select(["id", "shelfId", "excluded"])
    .where("tmdbId", "=", tmdbId)
    .where("type", "=", type)
    .where("season", "is", null)
    .execute();
  const byShelf = new Map(entries.map((entry) => [entry.shelfId, entry]));
  return shelves.map((shelf) => {
    const entry = byShelf.get(shelf.id);
    const holds = !!entry && !entry.excluded;
    return {
      id: shelf.id,
      name: shelf.name,
      holds,
      entry_id: holds ? (entry?.id ?? null) : null,
      order_mode: orderModeOf(shelf.orderMode),
    };
  });
}

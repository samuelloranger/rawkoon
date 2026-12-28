import type {
  ShelfCoverStyle,
  ShelfDetail,
  ShelfEntryView,
  ShelfMediaType,
  ShelfMembership,
  ShelfOrderMode,
  ShelfRules,
  ShelfSeedSummary,
  ShelfSummary,
} from "@rawkoon/shared/types";
import { type UpdateObject, sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB, Json } from "@rawkoon/api/db/types";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import { getJsonCache, setJsonCache } from "@rawkoon/api/services/cache";
import {
  libraryArtwork,
  loadLibraryRefs,
  loadLibrarySeasons,
  mapShelfDetail,
  mapShelfEntries,
  mapShelfSummary,
  orderModeOf,
  rulesOf,
  type ShelfEntryRow,
  type ShelfRow,
} from "./shelfMapping";
import {
  fetchShelfBackdropUrl,
  fetchShelfTitle,
  fetchShelfTmdbKey,
} from "./shelfTmdb";
import { deleteShelfCover } from "./shelfCoverService";
import { findSeed, listSeeds, type SeedLanguage } from "./seeds";
import { entryColumns, key, shelfColumns } from "./shelfRows";
import { isVisibleNow } from "./shelfVisibility";
import { ruleNameMap } from "./shelfLookups";
import { hasRules } from "./shelfRules";
import { addRuleMatches, attachRuleReasons } from "./shelfRulesService";

const BACKDROP_TTL = 24 * 60 * 60;

/**
 * Rules as a JSON value: null is a JSON null, not SQL NULL. `jsonb()` types its
 * value as the rules interface, which the JSON column type rejects.
 */
const rulesJson = (rules: ShelfRules | null) =>
  sql<Json>`${JSON.stringify(rules)}::jsonb`;

export type CreateShelfInput = {
  name?: string;
  description?: string | null;
  seed?: string;
  orderMode?: ShelfOrderMode;
  coverStyle?: ShelfCoverStyle;
  coverTmdbId?: number | null;
  coverType?: ShelfMediaType | null;
  coverUrl?: string | null;
  homeRow?: boolean;
  visibleFrom?: string | null;
  visibleTo?: string | null;
};

export type ShelfPatch = Partial<{
  name: string;
  description: string | null;
  orderMode: ShelfOrderMode;
  coverStyle: ShelfCoverStyle;
  coverTmdbId: number | null;
  coverType: ShelfMediaType | null;
  coverUrl: string | null;
  homeRow: boolean;
  visibleFrom: string | null;
  visibleTo: string | null;
  rules: ShelfRules | null;
  autoJoin: boolean;
}>;

/** The chosen cover title's backdrop: a library override first, else TMDB (cached a day). */
async function coverBackdropUrl(shelf: ShelfRow): Promise<string | null> {
  // A picked image wins, so skip the lookups it would never use
  if (shelf.coverStyle !== "backdrop" || !shelf.coverTmdbId || shelf.coverUrl) {
    return null;
  }
  const type: ShelfMediaType = shelf.coverType === "show" ? "show" : "movie";
  const refs = await loadLibraryRefs([{ tmdbId: shelf.coverTmdbId, type }]);
  const ref = refs.get(key(type, shelf.coverTmdbId));
  if (ref) {
    const art = libraryArtwork(ref);
    if (art.backdropUrl) return art.backdropUrl;
  }
  const cacheKey = `shelves:backdrop:${type}:${shelf.coverTmdbId}`;
  const cached = await getJsonCache<{ url: string }>(cacheKey);
  if (cached?.url) return cached.url;
  const apiKey = await fetchShelfTmdbKey();
  const url = apiKey
    ? await fetchShelfBackdropUrl(apiKey, shelf.coverTmdbId, type)
    : null;
  // A miss may be a failed fetch or a missing key: don't pin it for a day
  if (url) await setJsonCache(cacheKey, { url }, BACKDROP_TTL);
  return url;
}

async function summariesOf(
  shelves: ShelfRow[],
  isAdmin: boolean,
  origin: string,
  now = new Date(),
): Promise<ShelfSummary[]> {
  if (!shelves.length) return [];
  const found: ShelfEntryRow[] = (
    await db
      .selectFrom("shelf_entries")
      .select(entryColumns)
      .where(
        "shelf_id",
        "in",
        shelves.map((s) => s.id),
      )
      .execute()
  ).map((row) => camelRow(row));
  // An excluded entry is off the shelf for everyone: it never counts or shows in a cover
  const entries = found.filter((e) => !e.excluded);
  const refs = await loadLibraryRefs(entries);
  const seasons = await loadLibrarySeasons(entries);
  const byShelf = new Map<number, ShelfEntryRow[]>();
  for (const entry of entries) {
    const list = byShelf.get(entry.shelfId) ?? [];
    list.push(entry);
    byShelf.set(entry.shelfId, list);
  }
  const out: ShelfSummary[] = [];
  for (const shelf of shelves) {
    const views = mapShelfEntries(
      byShelf.get(shelf.id) ?? [],
      refs,
      orderModeOf(shelf.orderMode),
      false,
      seasons,
    );
    out.push(
      mapShelfSummary({
        shelf,
        entries: views,
        backdropUrl: await coverBackdropUrl(shelf),
        isAdmin,
        origin,
        now,
      }),
    );
  }
  return out;
}

export async function listShelves(
  isAdmin: boolean,
  includeOutsideWindow: boolean,
  origin: string,
): Promise<ShelfSummary[]> {
  const shelves: ShelfRow[] = (
    await db
      .selectFrom("shelves")
      .select(shelfColumns)
      .orderBy("position", "asc")
      .orderBy("id", "asc")
      .execute()
  ).map((row) => camelRow(row));
  // Skip shelves outside their window before mapping, not after
  const now = new Date();
  return summariesOf(
    includeOutsideWindow
      ? shelves
      : shelves.filter((s) => isVisibleNow(s.visibleFrom, s.visibleTo, now)),
    isAdmin,
    origin,
    now,
  );
}

export async function getShelfDetail(
  id: number,
  isAdmin: boolean,
  origin: string,
  /** The editor's view: also the entries an admin removed, flagged `excluded`. */
  withExcluded = false,
): Promise<ShelfDetail | null> {
  const shelfRow = await db
    .selectFrom("shelves")
    .select(shelfColumns)
    .where("id", "=", id)
    .executeTakeFirst();
  const shelf: ShelfRow | null = shelfRow ? camelRow(shelfRow) : null;
  if (!shelf) return null;
  // A shelf outside its window is for admins only, as in the list
  if (!isAdmin && !isVisibleNow(shelf.visibleFrom, shelf.visibleTo))
    return null;
  const entries: ShelfEntryRow[] = (
    await db
      .selectFrom("shelf_entries")
      .select(entryColumns)
      .where("shelf_id", "=", id)
      .execute()
  ).map((row) => camelRow(row));
  const refs = await loadLibraryRefs(entries);
  const seasons = await loadLibrarySeasons(entries);
  const views = mapShelfEntries(
    entries,
    refs,
    orderModeOf(shelf.orderMode),
    isAdmin && withExcluded,
    seasons,
  );
  const summary = mapShelfSummary({
    shelf,
    entries: views.filter((v) => !v.excluded),
    backdropUrl: await coverBackdropUrl(shelf),
    isAdmin,
    origin,
  });
  // Reasons and rule names are for the editor; everyone else gets rule entries like any other
  const rules = rulesOf(shelf.rules);
  if (!isAdmin) return mapShelfDetail(summary, views);
  const detail = mapShelfDetail(summary, await attachRuleReasons(views, rules));
  return rules && hasRules(rules)
    ? { ...detail, rule_names: await ruleNameMap(rules) }
    : detail;
}

export function seedSummaries(language: SeedLanguage): ShelfSeedSummary[] {
  return listSeeds().map((seed) => ({
    key: seed.key,
    name: seed.name[language],
    description: seed.description[language],
    order_mode: seed.orderMode,
    home_row: seed.homeRow,
    visible_from: seed.visibleFrom,
    visible_to: seed.visibleTo,
  }));
}

async function nextShelfPosition(): Promise<number> {
  const last = await db
    .selectFrom("shelves")
    .select("position")
    .orderBy("position", "desc")
    .limit(1)
    .executeTakeFirst();
  return (last?.position ?? -1) + 1;
}

export type CreateShelfResult =
  | { ok: true; id: number }
  | {
      ok: false;
      reason:
        | "seed_not_found"
        | "tmdb_not_configured"
        | "empty_seed"
        | "seed_failed";
    };

/** Create a shelf, either empty or filled once from a seed. */
export async function createShelf(
  input: CreateShelfInput,
  language: SeedLanguage,
): Promise<CreateShelfResult> {
  const seed = input.seed ? findSeed(input.seed) : null;
  if (input.seed && !seed) return { ok: false, reason: "seed_not_found" };

  // Load a seed before writing anything, so a TMDB failure creates no shelf. A
  // curated seed reads the repo, so it installs on an instance with no TMDB key.
  const seedEntries = seed
    ? await (async () => {
        const apiKey = (seed.needsTmdb ? await fetchShelfTmdbKey() : "") ?? "";
        if (seed.needsTmdb && !apiKey) return "tmdb_not_configured" as const;
        try {
          const entries = await seed.load(apiKey);
          return entries.length || seed.rules || seed.allowEmpty
            ? entries
            : ("empty_seed" as const);
        } catch {
          return "seed_failed" as const;
        }
      })()
    : [];
  if (seedEntries === "tmdb_not_configured") {
    return { ok: false, reason: "tmdb_not_configured" };
  }
  if (seedEntries === "empty_seed") return { ok: false, reason: "empty_seed" };
  if (seedEntries === "seed_failed")
    return { ok: false, reason: "seed_failed" };

  const name = input.name?.trim() || seed?.name[language] || "";
  const position = await nextShelfPosition();
  // The shelf and its entries land together, so a failure never leaves a half-filled shelf
  const created = await db.transaction().execute(async (trx) => {
    const created = await trx
      .insertInto("shelves")
      .values({
        name,
        description:
          input.description !== undefined
            ? input.description
            : (seed?.description[language] ?? null),
        order_mode: input.orderMode ?? seed?.orderMode ?? "manual",
        cover_style: input.coverStyle ?? "mosaic",
        cover_tmdb_id: input.coverTmdbId ?? null,
        cover_type: input.coverType ?? null,
        cover_url: input.coverUrl ?? null,
        home_row: input.homeRow ?? seed?.homeRow ?? false,
        visible_from: input.visibleFrom ?? seed?.visibleFrom ?? null,
        visible_to: input.visibleTo ?? seed?.visibleTo ?? null,
        seed_key: seed?.key ?? null,
        rules: rulesJson(seed?.rules ?? null),
        auto_join: false,
        position,
        updated_at: new Date(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    if (Array.isArray(seedEntries) && seedEntries.length) {
      await trx
        .insertInto("shelf_entries")
        .values(
          seedEntries.map((entry, index) => ({
            shelf_id: created.id,
            tmdb_id: entry.tmdbId,
            type: entry.type,
            season: entry.season,
            position: index,
            group_label: entry.groupLabel,
            source: "manual",
            title: entry.title,
            year: entry.year,
            poster_path: entry.posterPath,
          })),
        )
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
    return created;
  });
  // A rules seed fills once from whatever facts exist now; an empty library of facts gives an empty shelf
  if (seed?.rules) {
    // The shelf keeps its rules either way; "Seed from rules" can fill it later
    await addRuleMatches(created.id, seed.rules).catch((error) =>
      console.warn(
        `[shelves] seeding shelf ${created.id} from rules failed:`,
        error,
      ),
    );
  }
  return { ok: true, id: created.id };
}

/** Whether the shelf has an uploaded cover file, which the "upload" style needs. */
export async function shelfHasCoverFile(id: number): Promise<boolean> {
  const row = await db
    .selectFrom("shelves")
    .select("cover_file")
    .where("id", "=", id)
    .executeTakeFirst();
  return !!row?.cover_file;
}

export type UpdateShelfResult = "ok" | "not_found" | "auto_join_needs_rules";

export async function updateShelf(
  id: number,
  patch: ShelfPatch,
): Promise<UpdateShelfResult> {
  const data: UpdateObject<DB, "shelves"> = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.orderMode !== undefined) data.order_mode = patch.orderMode;
  if (patch.coverStyle !== undefined) {
    data.cover_style = patch.coverStyle;
    // Leaving the upload cover drops its file reference and, after the update, the file
    if (patch.coverStyle !== "upload") data.cover_file = null;
    // A picked backdrop belongs to the backdrop style only
    if (patch.coverStyle !== "backdrop") data.cover_url = null;
  }
  if (patch.coverTmdbId !== undefined) data.cover_tmdb_id = patch.coverTmdbId;
  if (patch.coverUrl !== undefined) data.cover_url = patch.coverUrl;
  if (patch.coverType !== undefined) data.cover_type = patch.coverType;
  if (patch.homeRow !== undefined) data.home_row = patch.homeRow;
  if (patch.visibleFrom !== undefined) data.visible_from = patch.visibleFrom;
  if (patch.visibleTo !== undefined) data.visible_to = patch.visibleTo;
  if (patch.rules !== undefined || patch.autoJoin !== undefined) {
    const current = await db
      .selectFrom("shelves")
      .select(["rules", "auto_join"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (!current) return "not_found";
    const rules =
      patch.rules !== undefined ? patch.rules : rulesOf(current.rules);
    const ruled = hasRules(rules);
    const autoJoin = patch.autoJoin ?? current.auto_join;
    if (patch.autoJoin && !ruled) return "auto_join_needs_rules";
    if (patch.rules !== undefined) {
      data.rules = rulesJson(ruled ? patch.rules : null);
    }
    // Clearing the rules switches auto-join off: nothing is left to match
    if (autoJoin !== current.auto_join || !ruled)
      data.auto_join = autoJoin && ruled;
  }
  if (!Object.keys(data).length) return "ok";
  const previous =
    "cover_file" in data
      ? (
          await db
            .selectFrom("shelves")
            .select("cover_file")
            .where("id", "=", id)
            .executeTakeFirst()
        )?.cover_file
      : null;
  const result = await touch(db, "shelves")
    .set(data)
    .where("id", "=", id)
    .executeTakeFirst();
  await deleteShelfCover(previous ?? null);
  return Number(result.numUpdatedRows) > 0 ? "ok" : "not_found";
}

/** Makes an uploaded file a shelf's cover. */
export async function setShelfCoverFile(
  id: number,
  file: string,
): Promise<boolean> {
  const previous = (
    await db
      .selectFrom("shelves")
      .select("cover_file")
      .where("id", "=", id)
      .executeTakeFirst()
  )?.cover_file;
  const result = await touch(db, "shelves")
    .set({
      cover_style: "upload",
      cover_file: file,
      cover_tmdb_id: null,
      cover_type: null,
      cover_url: null,
    })
    .where("id", "=", id)
    .executeTakeFirst();
  if (previous && previous !== file) await deleteShelfCover(previous);
  return Number(result.numUpdatedRows) > 0;
}

export async function deleteShelf(id: number): Promise<boolean> {
  const row = await db
    .selectFrom("shelves")
    .select("cover_file")
    .where("id", "=", id)
    .executeTakeFirst();
  const result = await db
    .deleteFrom("shelves")
    .where("id", "=", id)
    .executeTakeFirst();
  await deleteShelfCover(row?.cover_file ?? null);
  return Number(result.numDeletedRows) > 0;
}

/** Move shelves into the given order; every id must exist. */
export async function reorderShelves(ids: number[]): Promise<boolean> {
  const rows = await db
    .selectFrom("shelves")
    .select("id")
    .where("id", "in", ids)
    .execute();
  if (rows.length !== new Set(ids).size) return false;
  await db.transaction().execute(async (trx) => {
    for (const [position, id] of ids.entries()) {
      await touch(trx, "shelves")
        .set({ position })
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  });
  return true;
}

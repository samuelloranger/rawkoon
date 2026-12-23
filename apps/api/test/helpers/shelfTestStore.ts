/**
 * In-memory stand-in for the Prisma models the shelves service touches, so the
 * route suite exercises real filtering, ordering and idempotency logic without a
 * database.
 */

import { fakeDb, type FakeQuery } from "../mocks/prisma8";

export type ShelfRec = {
  id: number;
  name: string;
  description: string | null;
  orderMode: string;
  coverStyle: string;
  coverTmdbId: number | null;
  coverType: string | null;
  coverFile: string | null;
  coverUrl: string | null;
  homeRow: boolean;
  visibleFrom: string | null;
  visibleTo: string | null;
  seedKey: string | null;
  rules: unknown;
  autoJoin: boolean;
  position: number;
};

export type EntryRec = {
  id: number;
  shelfId: number;
  tmdbId: number;
  type: string;
  season: number | null;
  position: number;
  groupLabel: string | null;
  source: string;
  excluded: boolean;
  title: string;
  year: number | null;
  posterPath: string | null;
  addedAt: Date;
};

export type MediaRec = {
  id: number;
  tmdbId: number;
  type: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  overrides: unknown;
  voteAverage?: number | null;
  /** Title facts, as `attachRuleReasons` reads them. */
  genreIds?: number[];
  keywordIds?: number[];
  certification?: string | null;
  /** Downloaded seasons of a show, as `loadLibrarySeasons` reads them. */
  episodes?: Array<{ season: number }>;
};

export const state = {
  shelves: [] as ShelfRec[],
  entries: [] as EntryRec[],
  media: [] as MediaRec[],
  shelfId: 1,
  entryId: 1,
  /** What the next library query answers (a function gets the query), and the library queries run so far. */
  queryRows: [] as unknown[] | ((query: FakeQuery) => unknown[]),
  queries: [] as FakeQuery[],
};

/** A JSON column holds plain objects; Prisma's JsonNull sentinel reads back as null. */
const jsonOf = (value: unknown) =>
  value && Object.getPrototypeOf(value) === Object.prototype ? value : null;

export function resetState() {
  state.shelves = [];
  state.entries = [];
  state.media = [];
  state.shelfId = 1;
  state.entryId = 1;
  state.queryRows = [];
  state.queries = [];
}

/** Orders rows by the query's clauses, first clause first. */
function orderRows<T extends object>(rows: T[], q: FakeQuery): T[] {
  return [...rows].sort((a, b) => {
    for (const { field, dir } of q.orderBy) {
      const av = (a as Record<string, unknown>)[field] as number | string;
      const bv = (b as Record<string, unknown>)[field] as number | string;
      if (av === bv) continue;
      const order = av < bv ? -1 : 1;
      return dir === "desc" ? -order : order;
    }
    return 0;
  });
}

/** `fns.add(field, n)` arrives as `{ add: [field, n] }`; a plain value is set as it is. */
function applyChanges(rec: object, data: Record<string, unknown>) {
  for (const [field, value] of Object.entries(data)) {
    const add =
      value && typeof value === "object" && "add" in value
        ? (value as { add: [string, number] }).add[1]
        : null;
    (rec as Record<string, unknown>)[field] =
      add != null
        ? Number((rec as Record<string, unknown>)[field]) + add
        : value;
  }
}

const shelfFrom = (data: Record<string, unknown>): ShelfRec => ({
  id: state.shelfId++,
  name: String(data.name ?? ""),
  description: (data.description as string | null) ?? null,
  orderMode: String(data.orderMode ?? "manual"),
  coverStyle: String(data.coverStyle ?? "mosaic"),
  coverTmdbId: (data.coverTmdbId as number | null) ?? null,
  coverType: (data.coverType as string | null) ?? null,
  coverFile: (data.coverFile as string | null) ?? null,
  coverUrl: (data.coverUrl as string | null) ?? null,
  homeRow: !!data.homeRow,
  visibleFrom: (data.visibleFrom as string | null) ?? null,
  visibleTo: (data.visibleTo as string | null) ?? null,
  seedKey: (data.seedKey as string | null) ?? null,
  rules: jsonOf(data.rules),
  autoJoin: !!data.autoJoin,
  position: Number(data.position ?? 0),
});

const entryFrom = (data: Record<string, unknown>): EntryRec => ({
  id: state.entryId++,
  shelfId: Number(data.shelfId),
  tmdbId: Number(data.tmdbId),
  type: String(data.type),
  season: (data.season as number | null) ?? null,
  position: Number(data.position ?? 0),
  groupLabel: (data.groupLabel as string | null) ?? null,
  source: String(data.source ?? "manual"),
  excluded: !!data.excluded,
  title: String(data.title ?? ""),
  year: (data.year as number | null) ?? null,
  posterPath: (data.posterPath as string | null) ?? null,
  addedAt: new Date(),
});

const sameEntry = (a: EntryRec, b: Record<string, unknown>) =>
  a.shelfId === b.shelfId &&
  a.tmdbId === b.tmdbId &&
  a.type === b.type &&
  a.season === (b.season ?? null);

/** Prisma 8 handlers over the same state, the only database the shelves tests see. */
export const { db: shelfDb } = fakeDb({
  Shelf: {
    all: (q: FakeQuery) => orderRows(state.shelves.filter(q.matches), q),
    first: (q: FakeQuery) =>
      orderRows(state.shelves.filter(q.matches), q)[0] ?? null,
    create: (data: Record<string, unknown>) => {
      const rec = shelfFrom(data);
      state.shelves.push(rec);
      return rec;
    },
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      const rec = orderRows(state.shelves.filter(q.matches), q)[0];
      if (!rec) return null;
      applyChanges(rec, data);
      if ("rules" in data) rec.rules = jsonOf(data.rules);
      return rec;
    },
    updateAll: (data: Record<string, unknown>, q: FakeQuery) => {
      const rows = state.shelves.filter(q.matches);
      for (const rec of rows) {
        applyChanges(rec, data);
        if ("rules" in data) rec.rules = jsonOf(data.rules);
      }
      return rows.length;
    },
    deleteFirst: (q: FakeQuery) => {
      const rec = orderRows(state.shelves.filter(q.matches), q)[0];
      if (!rec) return null;
      state.shelves = state.shelves.filter((row) => row !== rec);
      return rec;
    },
    deleteAll: (q: FakeQuery) => {
      const before = state.shelves.length;
      state.shelves = state.shelves.filter((row) => !q.matches(row));
      return before - state.shelves.length;
    },
  },
  ShelfEntry: {
    all: (q: FakeQuery) => orderRows(state.entries.filter(q.matches), q),
    first: (q: FakeQuery) =>
      orderRows(state.entries.filter(q.matches), q)[0] ?? null,
    create: (data: Record<string, unknown>) => {
      const rec = entryFrom(data);
      state.entries.push(rec);
      return rec;
    },
    // Duplicates are skipped, as createMany skipped them; the rows stored come back.
    createAll: (rows: Array<Record<string, unknown>>) => {
      const stored: EntryRec[] = [];
      for (const data of rows) {
        if (state.entries.some((entry) => sameEntry(entry, data))) continue;
        const rec = entryFrom({ ...data, excluded: false });
        state.entries.push(rec);
        stored.push(rec);
      }
      return stored;
    },
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      const rec = orderRows(state.entries.filter(q.matches), q)[0];
      if (!rec) return null;
      applyChanges(rec, data);
      return rec;
    },
    updateAll: (data: Record<string, unknown>, q: FakeQuery) => {
      const rows = state.entries.filter(q.matches);
      for (const rec of rows) applyChanges(rec, data);
      return rows.length;
    },
    deleteFirst: (q: FakeQuery) => {
      const rec = orderRows(state.entries.filter(q.matches), q)[0];
      if (!rec) return null;
      state.entries = state.entries.filter((row) => row !== rec);
      return rec;
    },
    deleteAll: (q: FakeQuery) => {
      const before = state.entries.length;
      state.entries = state.entries.filter((row) => !q.matches(row));
      return before - state.entries.length;
    },
  },
  LibraryMedia: {
    all: (query: FakeQuery) => {
      // Rule queries carry raw predicates, which the fake cannot evaluate: they get the preset rows.
      if (!JSON.stringify(query.state.filters).includes('"raw-expr"')) {
        return state.media
          .filter(query.matches)
          .map((media) => ({ ...media, episodes: media.episodes ?? [] }));
      }
      state.queries.push(query);
      return typeof state.queryRows === "function"
        ? state.queryRows(query)
        : state.queryRows;
    },
  },
});

export function seedShelf(overrides: Partial<ShelfRec> = {}): ShelfRec {
  const rec: ShelfRec = {
    id: state.shelfId++,
    name: "Shelf",
    description: null,
    orderMode: "manual",
    coverStyle: "mosaic",
    coverTmdbId: null,
    coverType: null,
    coverFile: null,
    coverUrl: null,
    homeRow: false,
    visibleFrom: null,
    visibleTo: null,
    seedKey: null,
    rules: null,
    autoJoin: false,
    position: 0,
    ...overrides,
  };
  state.shelves.push(rec);
  return rec;
}

export function addEntry(
  shelfId: number,
  overrides: Partial<EntryRec> = {},
): EntryRec {
  const rec: EntryRec = {
    id: state.entryId++,
    shelfId,
    tmdbId: 1,
    type: "movie",
    season: null,
    position: state.entries.filter((entry) => entry.shelfId === shelfId).length,
    groupLabel: null,
    source: "manual",
    excluded: false,
    title: "A title",
    year: 2000,
    posterPath: "/p.jpg",
    addedAt: new Date(),
    ...overrides,
  };
  state.entries.push(rec);
  return rec;
}

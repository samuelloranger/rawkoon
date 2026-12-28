/**
 * In-memory stand-in for the shelves tables, behind a Kysely client whose
 * queries `fakeTables` answers. Handlers read and write the same `state` arrays
 * the route suites inspect, so the tests keep exercising the real filtering,
 * ordering and idempotency logic without a database.
 */
import { toColumns, camelRow } from "@rawkoon/api/db/rows";
import { type FakeQuery, fakeTables } from "../mocks/kysely";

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
  updatedAt?: Date;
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
  /** Episodes of a show; `status` defaults to downloaded, as `loadLibrarySeasons` filters on it. */
  episodes?: Array<{ season: number; status?: string }>;
};

type Row = Record<string, unknown>;

export const state = {
  shelves: [] as ShelfRec[],
  entries: [] as EntryRec[],
  media: [] as MediaRec[],
  shelfId: 1,
  entryId: 1,
  /** What the next raw `SELECT ... FROM library_media` answers, and the SQL it last received. */
  queryRows: [] as unknown[] | ((sql: string) => unknown[]),
  allSql: [] as Array<{ sql: string; values: unknown[] }>,
};

export function resetState() {
  state.shelves = [];
  state.entries = [];
  state.media = [];
  state.shelfId = 1;
  state.entryId = 1;
  state.queryRows = [];
  state.allSql = [];
}

/** A condition by column, as `fakeTables` lists it, against a row with column names. */
const same = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date
    ? a.getTime() === b.getTime()
    : a === b;

function holds(row: Row, condition: string, expected: unknown): boolean {
  const [column = "", op = "="] = condition.split(/ (.+)/);
  const actual = row[column];
  // SQL: a comparison with NULL is never true
  if (actual == null && /^(<|<=|>|>=|!=)$/.test(op)) return false;
  switch (op) {
    case "in":
      return (expected as unknown[]).some((value) => same(actual, value));
    case "not in":
      return !(expected as unknown[]).some((value) => same(actual, value));
    case "is":
      return actual == null;
    case "is not":
      return actual != null;
    case "!=":
      return !same(actual, expected);
    case "<":
      return (actual as number) < (expected as number);
    case "<=":
      return (actual as number) <= (expected as number);
    case ">":
      return (actual as number) > (expected as number);
    case ">=":
      return (actual as number) >= (expected as number);
    default:
      return same(actual, expected);
  }
}

/** Rows that satisfy a query's conditions; `1 = 0` is what Kysely writes for an empty `in`. */
function filtered(rows: Row[], query: FakeQuery): Row[] {
  if (/\b1 = 0\b/.test(query.sql)) return [];
  return rows.filter((row) =>
    Object.entries(query.where).every(([condition, expected]) =>
      holds(row, condition, expected),
    ),
  );
}

/** `order by` columns and `limit`, read from the compiled query. */
function ordered(rows: Row[], query: FakeQuery): Row[] {
  const clause = query.sql.split(" order by ")[1]?.split(" limit ")[0];
  if (!clause) return rows;
  const clauses = [...clause.matchAll(/"(\w+)"( desc| asc)?/g)];
  return [...rows].sort((a, b) => {
    for (const [, column = "", dir] of clauses) {
      const av = a[column] as number | string | Date | null;
      const bv = b[column] as number | string | Date | null;
      if (same(av, bv)) continue;
      const order = (av ?? -Infinity) < (bv ?? -Infinity) ? -1 : 1;
      return dir === " desc" ? -order : order;
    }
    return 0;
  });
}

function limited(rows: Row[], query: FakeQuery): Row[] {
  const n = /\blimit \$(\d+)/.exec(query.sql)?.[1];
  return n ? rows.slice(0, Number(query.parameters[Number(n) - 1])) : rows;
}

/** Answers a `select` over `rows`: the conditions, the order and the limit of the query. */
export function answerSelect(rows: Row[], query: FakeQuery): Row[] {
  return limited(ordered(filtered(rows, query), query), query);
}

/** The rows an insert wrote, read back from its column list and bound values. */
function insertedRows(query: FakeQuery): Row[] {
  const { sql, parameters } = query;
  const columns = /insert into "\w+" \(([^)]*)\)/.exec(sql)?.[1] ?? "";
  const names = columns.split(", ").map((c) => c.replaceAll('"', ""));
  const body =
    sql
      .split(" values ")[1]
      ?.split(" on conflict")[0]
      ?.split(" returning ")[0] ?? "";
  return body.split("), (").map((group) => {
    const params = [...group.matchAll(/\$(\d+)/g)].map(
      (m) => parameters[Number(m[1]) - 1],
    );
    return Object.fromEntries(names.map((name, i) => [name, params[i]]));
  });
}

/** The columns an update sets; `"col" = "col" + $n` is an increment. */
function assignments(query: FakeQuery): Row {
  const set = query.sql.split(" set ")[1]?.split(" where ")[0] ?? "";
  const out: Row = {};
  for (const [, column = "", increment, n] of set.matchAll(
    /"(\w+)" = ("\w+" \+ )?\$(\d+)/g,
  )) {
    const value = query.parameters[Number(n) - 1];
    out[column] = increment ? { increment: value } : value;
  }
  return out;
}

/** The JSON column holds the rules as bound JSON text; a JSON null reads back as null. */
const jsonOf = (value: unknown) =>
  typeof value === "string" ? JSON.parse(value) : value;

const shelfRow = (rec: ShelfRec) => toColumns(rec) as Row;
const entryRow = (rec: EntryRec) => toColumns(rec) as Row;
const mediaRow = (rec: MediaRec) => toColumns(rec) as Row;

const episodeRows = () =>
  state.media.flatMap((media) =>
    (media.episodes ?? []).map((episode) => ({
      media_id: media.id,
      season: episode.season,
      status: episode.status ?? "downloaded",
    })),
  );

/** The records an update or delete reaches, found through their columns. */
const hitsOf = <T extends { id: number }>(
  records: T[],
  toRow: (rec: T) => Row,
  query: FakeQuery,
): T[] => {
  const ids = new Set(filtered(records.map(toRow), query).map((row) => row.id));
  return records.filter((rec) => ids.has(rec.id));
};

/** Writes an update's columns onto a record; a JSON column is stored parsed, and `"col" + n` adds. */
function applySet(rec: object, set: Row) {
  for (const [field, value] of Object.entries(camelRow(set))) {
    const target = rec as Record<string, unknown>;
    if (field === "rules") target[field] = jsonOf(value);
    else if (value && typeof value === "object" && "increment" in value)
      target[field] =
        Number(target[field]) + (value as { increment: number }).increment;
    else target[field] = value;
  }
}

const shelfAt = (values: Row): ShelfRec => {
  const row = camelRow(values) as Record<string, unknown>;
  return {
    id: state.shelfId++,
    name: String(row.name ?? ""),
    description: (row.description as string | null) ?? null,
    orderMode: String(row.orderMode ?? "manual"),
    coverStyle: String(row.coverStyle ?? "mosaic"),
    coverTmdbId: (row.coverTmdbId as number | null) ?? null,
    coverType: (row.coverType as string | null) ?? null,
    coverFile: (row.coverFile as string | null) ?? null,
    coverUrl: (row.coverUrl as string | null) ?? null,
    homeRow: !!row.homeRow,
    visibleFrom: (row.visibleFrom as string | null) ?? null,
    visibleTo: (row.visibleTo as string | null) ?? null,
    seedKey: (row.seedKey as string | null) ?? null,
    rules: jsonOf(row.rules),
    autoJoin: !!row.autoJoin,
    position: Number(row.position ?? 0),
    updatedAt: row.updatedAt as Date | undefined,
  };
};

const entryAt = (values: Row): EntryRec => {
  const row = camelRow(values) as Record<string, unknown>;
  return {
    id: state.entryId++,
    shelfId: Number(row.shelfId),
    tmdbId: Number(row.tmdbId),
    type: String(row.type),
    season: (row.season as number | null) ?? null,
    position: Number(row.position ?? 0),
    groupLabel: (row.groupLabel as string | null) ?? null,
    source: String(row.source ?? "manual"),
    excluded: !!row.excluded,
    title: String(row.title ?? ""),
    year: (row.year as number | null) ?? null,
    posterPath: (row.posterPath as string | null) ?? null,
    addedAt: new Date(),
  };
};

/** A unique key the table enforces: the shelf, title, kind and season. Nulls never collide, as in Postgres. */
const entryKey = (row: Row) =>
  row.season == null
    ? null
    : `${row.shelf_id}|${row.tmdb_id}|${row.type}|${row.season}`;

const duplicateOf = (row: Row) => {
  const key = entryKey(row);
  return (
    key !== null &&
    state.entries.some((entry) => entryKey(entryRow(entry)) === key)
  );
};

/** One fake client: each handler answers the queries of one verb and table. */
export const { db: fakeShelfDb } = fakeTables({
  "select shelves": (q) => answerSelect(state.shelves.map(shelfRow), q),
  "select shelf_entries": (q) => answerSelect(state.entries.map(entryRow), q),
  "select library_media": (q) => answerSelect(state.media.map(mediaRow), q),
  "select library_episodes": (q) => answerSelect(episodeRows(), q),
  "insert shelves": (q) => {
    return insertedRows(q).map((values) => {
      const rec = shelfAt(values);
      state.shelves.push(rec);
      return shelfRow(rec);
    });
  },
  "insert shelf_entries": (q) => {
    const written: Row[] = [];
    for (const values of insertedRows(q)) {
      if (q.sql.includes("on conflict") && duplicateOf(values)) continue;
      const rec = entryAt(values);
      state.entries.push(rec);
      written.push(entryRow(rec));
    }
    return written;
  },
  "update shelves": (q) => {
    const set = assignments(q);
    const hits = hitsOf(state.shelves, shelfRow, q);
    for (const rec of hits) {
      applySet(rec, set);
      if (set.updated_at) rec.updatedAt = set.updated_at as Date;
    }
    return hits.map(shelfRow);
  },
  "update shelf_entries": (q) => {
    const set = assignments(q);
    const hits = hitsOf(state.entries, entryRow, q);
    for (const rec of hits) applySet(rec, set);
    return hits.map(entryRow);
  },
  "delete shelves": (q) => {
    const hits = hitsOf(state.shelves, shelfRow, q);
    const gone = new Set(hits.map((rec) => rec.id));
    state.shelves = state.shelves.filter((rec) => !gone.has(rec.id));
    state.entries = state.entries.filter((entry) => !gone.has(entry.shelfId));
    return hits.map(shelfRow);
  },
  "delete shelf_entries": (q) => {
    const hits = hitsOf(state.entries, entryRow, q);
    const gone = new Set(hits.map((rec) => rec.id));
    state.entries = state.entries.filter((entry) => !gone.has(entry.id));
    return hits.map(entryRow);
  },
  // Raw statements: the advisory locks, and the rule match query the tests answer
  "SELECT ": (q) => {
    if (q.sql.includes("pg_advisory")) return [];
    state.allSql.push({ sql: q.sql, values: [...q.parameters] });
    return typeof state.queryRows === "function"
      ? state.queryRows(q.sql)
      : state.queryRows;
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

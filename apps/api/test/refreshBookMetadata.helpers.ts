import { beforeEach, mock } from "bun:test";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { fakeTables, type FakeQuery } from "./mocks/kysely";

/**
 * refreshBookMetadata orchestrates: read the book, ask every enabled provider,
 * merge, write. The providers are injected here rather than module-mocked, so
 * these tests exercise the orchestration and not three fetch stubs.
 */

export const state: {
  book: Record<string, unknown> | null;
  sourceOrder: string[];
  updates: Record<string, unknown>[];
  externalIdUpserts: Record<string, unknown>[];
  externalIdDeletes: Record<string, unknown>[];
  provenanceRows: Record<string, unknown>[];
  provenanceDeletes: number;
  /** When set, findFirst treats this volume id as already owned by another book. */
  volumeConflictId: string | null;
  /** When set, the first update carrying googleVolumeId raises a unique violation. */
  raceVolumeConflict: boolean;
  /** The Author row returned for the book's primary author, or null. */
  author: { id: number; bio: string | null; imageUrl: string | null } | null;
  authorUpdates: Record<string, unknown>[];
} = {
  book: null,
  sourceOrder: ["audnexus", "googlebooks"],
  updates: [],
  externalIdUpserts: [],
  externalIdDeletes: [],
  provenanceRows: [],
  provenanceDeletes: 0,
  volumeConflictId: null,
  raceVolumeConflict: false,
  author: null,
  authorUpdates: [],
};

export const bookFixture = () => ({
  id: 1,
  googleVolumeId: "GV1",
  title: "Le Jardin de Verre",
  authors: ["Camille Rousseau"],
  language: "fr",
  overrides: null,
  externalIds: [] as { source: string; externalId: string }[],
  metadataFields: [] as { field: string; source: string }[],
  // Current column values, so the orchestrator can diff before writing.
  subtitle: null,
  narrators: [] as string[],
  genres: [] as string[],
  publisher: null as string | null,
  pageCount: null as number | null,
  publishedDate: null as Date | null,
  publishedYear: null as number | null,
  isbn13: null as string | null,
  coverUrl: null as string | null,
  overview: null as string | null,
  seriesName: null as string | null,
  seriesPosition: null as number | null,
  rating: null as number | null,
  ratingCount: null as number | null,
});

/** Each row of a multi-row insert: `fakeTables` shows only the first row's values. */
const insertedRows = (q: FakeQuery, width: number) => {
  const rows: unknown[][] = [];
  for (let i = 0; i < q.parameters.length; i += width)
    rows.push(q.parameters.slice(i, i + width));
  return rows;
};

const { db } = fakeTables({
  // The book itself, and the ISBN clash check, which is the same table.
  "select library_books": (q) => {
    if ("google_volume_id" in q.where) {
      // Conflict check for ISBN rebind: another book already owns the volume.
      return state.volumeConflictId &&
        q.where.google_volume_id === state.volumeConflictId
        ? { id: 99 }
        : null;
    }
    if (!state.book) return null;
    const { externalIds, metadataFields, ...scalars } = state.book;
    return toColumns(scalars);
  },
  "select book_external_ids": () => state.book?.externalIds ?? [],
  "select book_metadata_fields": () => state.book?.metadataFields ?? [],
  "select media_settings": () => ({
    bookMetadataSourceOrder: state.sourceOrder,
  }),
  "select authors": () => state.author,
  "update library_books": (q) => {
    if (state.raceVolumeConflict && "google_volume_id" in q.values) {
      state.raceVolumeConflict = false;
      throw Object.assign(new Error("Unique constraint failed"), {
        code: "23505",
      });
    }
    const { updated_at: _updatedAt, ...data } = q.values;
    state.updates.push(camelRow(data));
    return { id: 1 };
  },
  "insert book_external_ids": (q) => {
    state.externalIdUpserts.push(camelRow(q.values));
    return {};
  },
  "delete book_external_ids": (q) => {
    state.externalIdDeletes.push(q.where);
    return { id: 1 };
  },
  "delete book_metadata_fields": () => {
    state.provenanceDeletes++;
    return { id: 1 };
  },
  "insert book_metadata_fields": (q) => {
    for (const [, field, source] of insertedRows(q, 3)) {
      state.provenanceRows.push({ field, source });
    }
    return {};
  },
  "update authors": (q) => {
    const { updated_at: _updatedAt, ...patch } = q.values;
    state.authorUpdates.push(camelRow(patch));
    return { id: 7 };
  },
});

mock.module("@rawkoon/api/db/kysely", () => ({ db }));

export const { refreshBookMetadata } = await import(
  "@rawkoon/api/services/books/refreshBookMetadata"
);
export const { BookProviderUnavailableError } = await import(
  "@rawkoon/api/services/books/types"
);

export function useRefreshHooks() {
  beforeEach(() => {
    state.book = bookFixture();
    state.sourceOrder = ["audnexus", "googlebooks"];
    state.updates = [];
    state.externalIdUpserts = [];
    state.externalIdDeletes = [];
    state.provenanceRows = [];
    state.provenanceDeletes = 0;
    state.volumeConflictId = null;
    state.raceVolumeConflict = false;
    state.author = null;
    state.authorUpdates = [];
  });
}

export const audnexus = (
  fields: Record<string, unknown>,
  authorFields?: Record<string, unknown>,
) => {
  const stub: {
    source: "audnexus";
    enrich: () => Promise<Record<string, unknown>>;
    enrichAuthorCalls: number;
    enrichAuthor?: () => Promise<Record<string, unknown>>;
  } = {
    source: "audnexus",
    enrich: () => Promise.resolve(fields),
    enrichAuthorCalls: 0,
  };
  if (authorFields) {
    stub.enrichAuthor = () => {
      stub.enrichAuthorCalls++;
      return Promise.resolve(authorFields);
    };
  }
  return stub;
};
export const googlebooks = (fields: Record<string, unknown>) => ({
  source: "googlebooks" as const,
  enrich: () => Promise.resolve(fields),
});

/**
 * A Google Books stand-in for the rebind path. `resolveIsbn` records the
 * arguments it was called with, so a test can assert that identity resolution
 * was skipped entirely rather than merely fruitless.
 */
export const identityFor = (
  volumeId: string,
  fields?: Record<string, unknown>,
): {
  source: "googlebooks";
  calls: Array<{ isbn: string; strict: boolean }>;
  resolveIsbn: (isbn: string, opts?: { strict?: boolean }) => Promise<unknown>;
  getBook: () => Promise<null>;
  searchBooks: () => Promise<never[]>;
  getAuthorBooks: () => Promise<never[]>;
  enrich: () => Promise<Record<string, unknown>>;
} => {
  const calls: Array<{ isbn: string; strict: boolean }> = [];
  return {
    source: "googlebooks",
    calls,
    resolveIsbn: (isbn: string, opts?: { strict?: boolean }) => {
      calls.push({ isbn, strict: opts?.strict === true });
      return Promise.resolve({
        volumeId,
        title: "Ironwake",
        subtitle: null,
        authors: ["J. L. Marrow"],
        language: "fr",
        publishedYear: 2019,
        isbn13: "9782371022508",
        coverUrl: "https://example.invalid/fr.jpg",
        overview: "Blurb française",
        seriesName: null,
        seriesPosition: null,
      });
    },
    getBook: () => Promise.resolve(null),
    searchBooks: () => Promise.resolve([]),
    getAuthorBooks: () => Promise.resolve([]),
    enrich: () => Promise.resolve(fields ?? { overview: "Blurb française" }),
  };
};

import { describe, it, expect, beforeEach, mock } from "bun:test";
import * as realFs from "node:fs/promises";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

// The health page is the only place that tells an admin a book is downloaded
// but unreadable. Two behaviours matter: an edition marked downloaded with no
// BookFile rows, and a BookFile whose path has vanished from disk. Both are
// skipped entirely when books are disabled, so a movies-only install neither
// pays for the scan nor sees book rows it has no pages for.

const state: {
  booksEnabled: boolean;
  /** Rows as the edition query returns them: book columns and the file count. */
  editions: Array<{
    id: number;
    kind: string;
    bookId: number;
    bookTitle: string;
    fileCount: number;
  }>;
  files: Array<{
    id: number;
    filePath: string;
    editionId: number;
    editionKind: string;
    bookId: number;
    bookTitle: string;
  }>;
  existingPaths: Set<string>;
  editionQueries: number;
  fileQueries: number;
} = {
  booksEnabled: true,
  editions: [],
  files: [],
  existingPaths: new Set(),
  editionQueries: 0,
  fileQueries: 0,
};

/** Paged collectors stop on an empty page; serve the rows once, then nothing. */
const pageOnce = (rows: object[], q: FakeQuery) =>
  q.where["id >"] === undefined ? rows : [];

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select app_settings": () => ({ booksEnabled: state.booksEnabled }),
    "select book_editions": (q: FakeQuery) => {
      state.editionQueries += 1;
      return pageOnce(state.editions, q);
    },
    "select book_files": (q: FakeQuery) => {
      state.fileQueries += 1;
      return pageOnce(state.files, q);
    },
  }).db,
}));

function installIntegrityFsMock() {
  mock.module("node:fs/promises", () => ({
    ...realFs,
    access: (path: string) =>
      state.existingPaths.has(path)
        ? Promise.resolve(undefined)
        : Promise.reject(new Error("ENOENT")),
  }));
}
installIntegrityFsMock();

const {
  collectDownloadedBookEditionsWithoutFiles,
  collectMissingBookFilePaths,
} = await import(
  "@rawkoon/api/services/libraryIntegrity/libraryIntegrityCollectors"
);

describe("collectDownloadedBookEditionsWithoutFiles", () => {
  beforeEach(() => {
    state.booksEnabled = true;
    state.editionQueries = 0;
    state.editions = [
      {
        id: 11,
        kind: "ebook",
        bookId: 7,
        bookTitle: "La voisine",
        fileCount: 0,
      },
      {
        id: 12,
        kind: "audiobook",
        bookId: 7,
        bookTitle: "La voisine",
        fileCount: 2,
      },
    ];
  });

  it("flags a downloaded edition that has no BookFile rows", async () => {
    const issues = await collectDownloadedBookEditionsWithoutFiles();

    expect(issues.length).toBe(1);
    expect(issues[0]).toMatchObject({
      kind: "downloaded_book_edition_without_files",
      book_id: 7,
      book_edition_id: 11,
      edition_kind: "ebook",
      title: "La voisine",
    });
    expect(issues[0]!.detail).toContain("La voisine");
  });

  it("returns nothing and skips the scan when books are disabled", async () => {
    state.booksEnabled = false;

    const issues = await collectDownloadedBookEditionsWithoutFiles();

    expect(issues).toEqual([]);
    expect(state.editionQueries).toBe(0);
  });
});

describe("collectMissingBookFilePaths", () => {
  beforeEach(() => {
    state.booksEnabled = true;
    state.fileQueries = 0;
    state.existingPaths = new Set(["/books/present.epub"]);
    state.files = [
      {
        id: 21,
        filePath: "/books/present.epub",
        editionId: 11,
        editionKind: "ebook",
        bookId: 7,
        bookTitle: "La voisine",
      },
      {
        id: 22,
        filePath: "/books/gone.epub",
        editionId: 11,
        editionKind: "ebook",
        bookId: 7,
        bookTitle: "La voisine",
      },
    ];
  });

  it("flags only the file whose path is gone", async () => {
    const issues = await collectMissingBookFilePaths();

    expect(issues.length).toBe(1);
    expect(issues[0]).toMatchObject({
      kind: "missing_book_file_path",
      book_id: 7,
      book_edition_id: 11,
      book_file_id: 22,
      edition_kind: "ebook",
      title: "La voisine",
      path: "/books/gone.epub",
    });
  });

  it("returns nothing and skips the scan when books are disabled", async () => {
    state.booksEnabled = false;

    const issues = await collectMissingBookFilePaths();

    expect(issues).toEqual([]);
    expect(state.fileQueries).toBe(0);
  });
});

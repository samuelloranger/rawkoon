import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbModule } from "./mocks/prisma";
import { fakeTables } from "./mocks/kysely";

// An upgrade import has to delete what it replaced. Without that the edition
// holds both formats, its aggregated size counts both, and the library grows on
// every improvement — so the upgrade pass would make things worse, not better.

const root = await mkdtemp(join(tmpdir(), "rawkoon-book-upgrade-"));
const downloads = join(root, "downloads");
const booksRoot = join(root, "Books");

type FileRow = { id: number; editionId: number; filePath: string };

const state: {
  files: FileRow[];
  nextId: number;
  deletedIds: number[];
  created: string[];
  editionUpdates: Array<Record<string, unknown>>;
} = {
  files: [],
  nextId: 100,
  deletedIds: [],
  created: [],
  editionUpdates: [],
};

const { db } = fakeTables({
  "select book_editions": () => ({
    id: 1,
    book_id: 9,
    kind: "ebook",
    book_quality_profile_id: 1,
    offline_ready: false,
  }),
  "select library_books": () => ({
    title: "A Quiet Harbour",
    authors: ["Camille Rousseau"],
    language: "fr",
    publishedYear: 2019,
  }),
  "select book_quality_profiles": () => ({ allowedFormats: ["epub", "pdf"] }),
  "insert media_settings": () => ({
    id: 1,
    books_library_path: booksRoot,
    audiobooks_library_path: join(root, "Audiobooks"),
    book_template: "{author}/{title} ({year})/{title} ({year}) [{format}]",
    audiobook_template: "{author}/{title} ({year})/{title}",
  }),
  "select book_files": (q) => {
    const notIn = q.where["file_path not in"] as string[] | undefined;
    return notIn
      ? state.files.filter((f) => !notIn.includes(f.filePath))
      : state.files;
  },
  "delete book_files": (q) => {
    const before = state.files.length;
    if (q.where["id in"]) {
      const ids = q.where["id in"] as number[];
      state.deletedIds.push(...ids);
      state.files = state.files.filter((f) => !ids.includes(f.id));
    } else if (q.where.file_path) {
      state.files = state.files.filter((f) => f.filePath !== q.where.file_path);
    }
    return { count: before - state.files.length };
  },
  "insert book_files": (q) => {
    const row = {
      id: state.nextId++,
      editionId: q.values.edition_id as number,
      filePath: q.values.file_path as string,
    };
    state.created.push(row.filePath);
    state.files.push(row);
    return row;
  },
  "update book_editions": (q) => {
    const { updated_at: _at, ...data } = q.values;
    state.editionUpdates.push(data);
    return { bookId: 9 };
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));

const realEbookMetadata = await import(
  "@rawkoon/api/utils/books/ebookMetadata"
);
mock.module("@rawkoon/api/utils/books/ebookMetadata", () => ({
  ...realEbookMetadata,
  readEbookMetadata: () => Promise.resolve({ language: "fr" }),
}));

const { postProcessBook } = await import(
  "@rawkoon/api/services/postProcessor/postProcessorBookImport"
);

const libraryDir = join(
  booksRoot,
  "Camille Rousseau",
  "A Quiet Harbour (2019)",
);
const oldPath = join(libraryDir, "A Quiet Harbour (2019) [pdf].pdf");

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const exists = async (p: string): Promise<boolean> => {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
};

describe("postProcessBook upgrades", () => {
  beforeEach(async () => {
    await rm(downloads, { recursive: true, force: true });
    await rm(booksRoot, { recursive: true, force: true });
    await mkdir(downloads, { recursive: true });
    await mkdir(libraryDir, { recursive: true });
    await writeFile(oldPath, "old pdf");
    state.files = [{ id: 1, editionId: 1, filePath: oldPath }];
    state.nextId = 100;
    state.deletedIds = [];
    state.created = [];
    state.editionUpdates = [];
  });

  it("deletes the file it replaced, on disk and in the database", async () => {
    const incoming = join(downloads, "release.epub");
    await writeFile(incoming, "new epub");

    const result = await postProcessBook({
      editionId: 1,
      contentPath: incoming,
      releaseTitle: "Some.Release.epub",
      fileOperation: "move",
      isUpgrade: true,
    });

    expect(result.imported).toBe(1);
    expect(state.deletedIds).toEqual([1]);
    expect(await exists(oldPath)).toBe(false);
    // The imported file is still there.
    expect(state.files.map((f) => f.filePath)).toEqual(state.created);
    expect(await exists(state.created[0]!)).toBe(true);
  });

  // A normal grab adds to the edition; only an upgrade replaces.
  it("leaves existing files alone when the grab is not an upgrade", async () => {
    const incoming = join(downloads, "release.epub");
    await writeFile(incoming, "new epub");

    await postProcessBook({
      editionId: 1,
      contentPath: incoming,
      releaseTitle: "Some.Release.epub",
      fileOperation: "move",
    });

    expect(state.deletedIds).toEqual([]);
    expect(await exists(oldPath)).toBe(true);
  });

  // A row whose file is already gone still has to be cleaned up, or the edition
  // keeps reporting a file nothing can find.
  it("drops the row when the superseded file is already missing", async () => {
    await rm(oldPath);
    const incoming = join(downloads, "release.epub");
    await writeFile(incoming, "new epub");

    await postProcessBook({
      editionId: 1,
      contentPath: incoming,
      releaseTitle: "Some.Release.epub",
      fileOperation: "move",
      isUpgrade: true,
    });

    expect(state.deletedIds).toEqual([1]);
  });

  // Re-importing the same path must not delete the file it just wrote.
  it("does not delete a file it imported in this run", async () => {
    const incoming = join(downloads, "release.epub");
    await writeFile(incoming, "new epub");

    await postProcessBook({
      editionId: 1,
      contentPath: incoming,
      releaseTitle: "Some.Release.epub",
      fileOperation: "move",
      isUpgrade: true,
    });

    const importedPath = state.created[0]!;
    expect(state.deletedIds).not.toContain(
      state.files.find((f) => f.filePath === importedPath)?.id,
    );
    expect(await exists(importedPath)).toBe(true);
  });
});

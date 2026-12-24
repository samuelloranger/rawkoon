import { mock } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { dbModule } from "./prisma";
import { fakeTables } from "./kysely";

// rescanBookEdition adopts files already sitting in the library. It walks real
// directories, so these tests use a real tmpdir and mock only the database and
// the two metadata readers (which shell out to external binaries).

export type Row = {
  id: number;
  editionId: number;
  filePath: string;
  fileName: string;
  // The identity fields a real row carries. Without them on a created row, a
  // second scan cannot recognise the file as unchanged and re-probes it.
  sizeBytes?: bigint;
  fileDev?: string | null;
  fileIno?: string | null;
  fileMtimeMs?: bigint | null;
};

/** Fresh tmpdir, state and module mocks; each test file calls it once. */
export async function setupRescanBookHarness() {
  const root = await mkdtemp(join(tmpdir(), "rawkoon-rescan-"));
  const booksRoot = join(root, "Books");
  const audiobooksRoot = join(root, "Audiobooks");

  const state: {
    edition: Record<string, unknown> | null;
    files: Row[];
    nextFileId: number;
    chapterDeleteCalls: number;
    chaptersCreated: Array<Record<string, unknown>>;
    editionUpdates: Array<{
      where: { id: number };
      data: Record<string, unknown>;
    }>;
    deletedIds: number[];
    created: Array<Record<string, unknown>>;
    fileUpdates: Array<Record<string, unknown>>;
    renamed: number[];
    settings: Record<string, unknown>;
  } = {
    edition: null,
    files: [],
    nextFileId: 1,
    chapterDeleteCalls: 0,
    chaptersCreated: [],
    editionUpdates: [],
    deletedIds: [],
    created: [],
    fileUpdates: [],
    renamed: [],
    settings: {
      id: 1,
      booksLibraryPath: booksRoot,
      audiobooksLibraryPath: audiobooksRoot,
      bookTemplate: "{author}/{title} ({year})/{title} ({year}) [{format}]",
      audiobookTemplate: "{author}/{title} ({year})/{title}",
    },
  };

  const pushEditionUpdate = (args: {
    where: { id: number };
    data: Record<string, unknown>;
  }) => {
    state.editionUpdates.push(args);
    return Promise.resolve({ bookId: 9 });
  };

  const editionFixture = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    bookId: 9,
    kind: "ebook",
    book: {
      title: "A Quiet Harbour",
      authors: ["Camille Rousseau"],
      language: "fr",
      publishedYear: 2019,
    },
    bookQualityProfile: { allowedFormats: ["epub", "pdf"] },
    ...overrides,
  });

  // The rescan's own queries run on Kysely; the Prisma mock keeps what
  // registerBookChapters and renameChaptersFromEbook still read.
  const { db } = fakeTables({
    "select book_editions": () => {
      const e = state.edition;
      if (!e) return null;
      return {
        id: e.id,
        book_id: e.bookId,
        kind: e.kind,
        book_quality_profile_id: e.bookQualityProfile ? 1 : null,
        offline_ready: e.offlineReady ?? false,
      };
    },
    "select library_books": () => state.edition?.book ?? null,
    "select book_quality_profiles": () =>
      state.edition?.bookQualityProfile ?? null,
    "insert media_settings": () => toColumns(state.settings),
    "select book_files": (q) =>
      q.where["file_path"] !== undefined
        ? (state.files.find((f) => f.filePath === q.where["file_path"]) ?? null)
        : state.files,
    "delete book_files": (q) => {
      if (q.where.id !== undefined) {
        const id = Number(q.where.id);
        state.deletedIds.push(id);
        state.files = state.files.filter((f) => f.id !== id);
        return { id };
      }
      state.files = state.files.filter(
        (f) => f.filePath !== q.where["file_path"],
      );
      return {};
    },
    "insert book_files": (q) => {
      const data = camelRow(q.values);
      state.created.push(data);
      const row: Row = {
        id: state.nextFileId++,
        editionId: data.editionId as number,
        filePath: data.filePath as string,
        fileName: data.fileName as string,
        sizeBytes: data.sizeBytes as bigint,
        fileDev: data.fileDev as string | null,
        fileIno: data.fileIno as string | null,
        fileMtimeMs: data.fileMtimeMs as bigint | null,
      };
      state.files.push(row);
      return { id: row.id };
    },
    "update book_files": (q) => {
      state.fileUpdates.push(camelRow(q.values));
      return { id: Number(q.where.id) };
    },
    "update book_editions": (q) => {
      const data = Object.fromEntries(
        Object.entries(q.values).filter(([key]) => key !== "updated_at"),
      );
      return pushEditionUpdate({
        where: { id: Number(q.where.id) },
        data: camelRow(data),
      }).then(() => ({ id: Number(q.where.id) }));
    },
    "delete book_chapters": () => {
      state.chapterDeleteCalls += 1;
      return {};
    },
  });
  mock.module("@rawkoon/api/db/kysely", () => ({ db }));

  mock.module("@rawkoon/api/db", () =>
    dbModule({
      prisma: {
        bookEdition: {
          findUnique: () => Promise.resolve(state.edition),
        },
        bookFile: {
          findMany: () => Promise.resolve(state.files),
        },
        $transaction: async (
          arg:
            | Promise<unknown>[]
            | ((tx: {
                bookChapter: {
                  deleteMany: (args: unknown) => Promise<unknown>;
                  create: (args: {
                    data: Record<string, unknown>;
                  }) => Promise<unknown>;
                };
                bookFile: { update: (args: unknown) => Promise<unknown> };
                bookEdition: {
                  update: (args: {
                    where: { id: number };
                    data: Record<string, unknown>;
                  }) => Promise<unknown>;
                };
              }) => Promise<unknown>),
        ) => {
          if (typeof arg === "function") {
            return arg({
              bookChapter: {
                deleteMany: async () => {
                  state.chapterDeleteCalls += 1;
                  return { count: 0 };
                },
                create: async (args: { data: Record<string, unknown> }) => {
                  state.chaptersCreated.push(args.data);
                  return args.data;
                },
              },
              bookFile: { update: async () => ({}) },
              bookEdition: { update: pushEditionUpdate },
            });
          }
          return Promise.all(arg);
        },
      },
    }),
  );

  const realMediainfo = await import(
    "@rawkoon/api/utils/medias/mediainfoScanner"
  );
  mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => ({
    ...realMediainfo,
    scanMediaInfo: () =>
      Promise.resolve({
        durationSecs: 3600,
        audioTracks: [{ bitrate_kbps: 64, codec: "aac", language: "fr" }],
      }),
  }));

  const realRename = await import(
    "@rawkoon/api/services/books/renameChaptersFromEbook"
  );
  mock.module("@rawkoon/api/services/books/renameChaptersFromEbook", () => ({
    ...realRename,
    renameAudiobookChaptersFromEbook: (bookId: number) => {
      state.renamed.push(bookId);
      return Promise.resolve(false);
    },
  }));

  const realEbookMetadata = await import(
    "@rawkoon/api/utils/books/ebookMetadata"
  );
  mock.module("@rawkoon/api/utils/books/ebookMetadata", () => ({
    ...realEbookMetadata,
    readEbookMetadata: () => Promise.resolve({ language: "fr" }),
  }));

  const { rescanBookEdition } = await import(
    "@rawkoon/api/services/postProcessor/postProcessorBookRescan"
  );

  // Where the default templates put this fixture's files.
  const ebookDir = join(
    booksRoot,
    "Camille Rousseau",
    "A Quiet Harbour (2019)",
  );
  const audiobookDir = join(
    audiobooksRoot,
    "Camille Rousseau",
    "A Quiet Harbour (2019)",
    "A Quiet Harbour",
  );

  const resetState = async () => {
    await rm(booksRoot, { recursive: true, force: true });
    await rm(audiobooksRoot, { recursive: true, force: true });
    state.edition = editionFixture();
    state.files = [];
    state.nextFileId = 1;
    state.chapterDeleteCalls = 0;
    state.chaptersCreated = [];
    state.editionUpdates = [];
    state.deletedIds = [];
    state.created = [];
    state.fileUpdates = [];
    state.renamed = [];
  };
  const cleanup = () => rm(root, { recursive: true, force: true });

  return {
    state,
    editionFixture,
    rescanBookEdition,
    ebookDir,
    audiobookDir,
    booksRoot,
    audiobooksRoot,
    resetState,
    cleanup,
  };
}

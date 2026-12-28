import { beforeEach, describe, expect, mock, test } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

type FindFirstResult = { id: number } | null;

let findFirstResult: FindFirstResult = null;
let createdId = 0;
let findFirstArgs: unknown = null;

const findFirst = mock(async (q: FakeQuery) => {
  findFirstArgs = q.where;
  return findFirstResult;
});
const update = mock(async (q: FakeQuery) => ({ id: Number(q.where.id) }));
const create = mock(async (_q: FakeQuery) => ({ id: createdId }));

const { db } = fakeTables({
  "select book_files": findFirst,
  "update book_files": update,
  "insert book_files": create,
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/db", () => ({ prisma: {} }));

const { upsertBookFile } = await import("./postProcessorBookFiles");

const payload = {
  editionId: 61,
  filePath: "/library/Book/01 - Chapter 1.mp3",
  fileName: "01 - Chapter 1.mp3",
  sizeBytes: 111n,
  format: "mp3" as const,
  durationSecs: 615,
  audioBitrate: 192,
  audioCodec: "mp3",
  languageTags: ["fr"],
  fileDev: "2049",
  fileIno: "830001",
  fileMtimeMs: 1234567n,
  sha256: null,
};

// Every payload field as its column, the whole row the old Prisma payload carried.
const fileColumns = {
  edition_id: 61,
  file_path: "/library/Book/01 - Chapter 1.mp3",
  file_name: "01 - Chapter 1.mp3",
  size_bytes: 111n,
  format: "mp3",
  duration_secs: 615,
  audio_bitrate: 192,
  audio_codec: "mp3",
  language_tags: ["fr"],
  file_dev: "2049",
  file_ino: "830001",
  file_mtime_ms: 1234567n,
  sha256: null,
};

describe("upsertBookFile", () => {
  beforeEach(() => {
    findFirst.mockClear();
    update.mockClear();
    create.mockClear();
  });

  test("keeps an existing row id and avoids create", async () => {
    findFirstResult = { id: 42 };
    createdId = 5000;

    const result = await upsertBookFile(payload);

    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0]!.where).toEqual({ id: 42 });
    expect(update.mock.calls[0]![0]!.values).toEqual({
      ...fileColumns,
      scanned_at: expect.any(Date),
      is_retail: false,
    });
    expect(create).not.toHaveBeenCalled();
    expect(result).toEqual({ id: 42, existed: true });
  });

  /**
   * The update writes `editionId`, so matching on the path alone let two
   * editions pointing at one file take the row off each other — the loser then
   * showed as having no files at all.
   */
  test("matches an existing row within the edition, not across the library", async () => {
    findFirstResult = { id: 42 };

    await upsertBookFile(payload);

    expect(findFirstArgs).toEqual({
      edition_id: payload.editionId,
      file_path: payload.filePath,
    });
  });

  test("creates a row when none exists and avoids update", async () => {
    findFirstResult = null;
    createdId = 77;

    const result = await upsertBookFile(payload);

    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]!.values).toEqual({
      ...fileColumns,
      is_retail: false,
    });
    expect(update).not.toHaveBeenCalled();
    expect(result).toEqual({ id: 77, existed: false });
  });
});

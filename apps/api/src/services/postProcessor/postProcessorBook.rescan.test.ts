import { beforeEach, describe, expect, mock, test } from "bun:test";
import { type FakeQuery, fakeDb } from "../../../test/mocks/prisma8";

type FindFirstResult = { id: number } | null;

let findFirstResult: FindFirstResult = null;
let createdId = 0;
let findFirstArgs: FakeQuery | null = null;

const findFirst = mock(async (q: FakeQuery) => {
  findFirstArgs = q;
  return findFirstResult;
});
const update = mock(async (_data: unknown, q: FakeQuery) => ({
  id: q.eq.id,
}));
const create = mock(async (_data: unknown) => ({ id: createdId }));

mock.module("@rawkoon/api/db/client", () => ({
  db: fakeDb({
    BookFile: {
      first: findFirst,
      updateFirst: update,
      create,
    },
  }).db,
}));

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
    expect(update).toHaveBeenCalledWith(
      {
        ...payload,
        scannedAt: expect.any(Date),
        isRetail: false,
      },
      expect.objectContaining({ eq: { id: 42 } }),
    );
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

    expect(findFirstArgs?.eq).toEqual({
      editionId: payload.editionId,
      filePath: payload.filePath,
    });
    expect(findFirstArgs?.select).toEqual(["id"]);
  });

  test("creates a row when none exists and avoids update", async () => {
    findFirstResult = null;
    createdId = 77;

    const result = await upsertBookFile(payload);

    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      {
        ...payload,
        isRetail: false,
      },
      expect.anything(),
    );
    expect(update).not.toHaveBeenCalled();
    expect(result).toEqual({ id: 77, existed: false });
  });
});

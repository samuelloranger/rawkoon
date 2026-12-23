import { beforeEach, describe, expect, mock, test } from "bun:test";

import { type FakeQuery, fakeDb } from "../../../test/mocks/prisma8";
import { resetBookProgress, setBookRead } from "./setBookRead";

type EditionRow = { id: number };
type BookRow = { id: number };
type UpsertArgs = { create: { userId: string; bookId: number } };

const USER = "user-1";
const OTHER = "user-2";
const BOOK = 10;
const EBOOK = 101;
const AUDIO = 102;
const OTHER_BOOK_EDITION = 999;

function firstCallArg<T>(fn: { mock: { calls: unknown[][] } }): T {
  return fn.mock.calls[0]![0] as T;
}

// The edition ids a progress delete would remove for this user.
function matchedEditions(q: FakeQuery): number[] {
  return [EBOOK, AUDIO, OTHER_BOOK_EDITION].filter((editionId) =>
    q.matches({ userId: USER, editionId }),
  );
}

function createDb(opts?: { bookExists?: boolean; editions?: EditionRow[] }) {
  const bookExists = opts?.bookExists ?? true;
  const editions = opts?.editions ?? [{ id: EBOOK }, { id: AUDIO }];

  const upsert = mock((_args: UpsertArgs) => ({ readAt: new Date() }));
  const deleteReadState = mock((_q: FakeQuery) => 1);
  const deleteListening = mock((_q: FakeQuery) => 0);
  const deleteReading = mock((_q: FakeQuery) => 0);
  const findBook = mock((): BookRow | null =>
    bookExists ? { id: BOOK } : null,
  );
  const findEditions = mock((): EditionRow[] => editions);

  const { db } = fakeDb({
    LibraryBook: { first: () => findBook() },
    BookEdition: { all: () => findEditions() },
    BookReadState: {
      upsert: (args: UpsertArgs) => upsert(args),
      deleteAll: (q: FakeQuery) => deleteReadState(q),
    },
    BookListeningProgress: { deleteAll: (q: FakeQuery) => deleteListening(q) },
    BookReadingProgress: { deleteAll: (q: FakeQuery) => deleteReading(q) },
  });
  const transaction = mock(db.transaction);
  db.transaction = transaction;

  return {
    db,
    upsert,
    deleteReadState,
    deleteListening,
    deleteReading,
    findBook,
    findEditions,
    transaction,
  };
}

describe("setBookRead", () => {
  let harness: ReturnType<typeof createDb>;

  beforeEach(() => {
    harness = createDb();
  });

  test("marking read upserts read_at and deletes listening and reading progress for every edition", async () => {
    const result = await setBookRead(harness.db, {
      userId: USER,
      bookId: BOOK,
      read: true,
    });

    expect(result).toEqual({ ok: true, readAt: expect.any(Date) });
    expect(harness.upsert).toHaveBeenCalledTimes(1);
    const upsertArgs = firstCallArg<UpsertArgs>(harness.upsert);
    expect({
      userId: upsertArgs.create.userId,
      bookId: upsertArgs.create.bookId,
    }).toEqual({
      userId: USER,
      bookId: BOOK,
    });

    expect(harness.deleteListening).toHaveBeenCalledTimes(1);
    expect(harness.deleteReading).toHaveBeenCalledTimes(1);
    const listeningQuery = firstCallArg<FakeQuery>(harness.deleteListening);
    expect(listeningQuery.eq.userId).toBe(USER);
    expect(matchedEditions(listeningQuery)).toEqual([AUDIO, EBOOK].sort());
    const readingQuery = firstCallArg<FakeQuery>(harness.deleteReading);
    expect(readingQuery.eq.userId).toBe(USER);
    expect(matchedEditions(readingQuery)).toEqual([AUDIO, EBOOK].sort());
  });

  test("unmarking clears the read flag and leaves progress rows alone", async () => {
    const result = await setBookRead(harness.db, {
      userId: USER,
      bookId: BOOK,
      read: false,
    });

    expect(result).toEqual({ ok: true, readAt: null });
    expect(harness.deleteReadState).toHaveBeenCalledTimes(1);
    const unmarkQuery = firstCallArg<FakeQuery>(harness.deleteReadState);
    expect(unmarkQuery.eq.userId).toBe(USER);
    expect(unmarkQuery.eq.bookId).toBe(BOOK);
    expect(harness.deleteListening).not.toHaveBeenCalled();
    expect(harness.deleteReading).not.toHaveBeenCalled();
    expect(harness.upsert).not.toHaveBeenCalled();
  });

  test("a book with only one edition still wipes that edition's progress", async () => {
    harness = createDb({ editions: [{ id: AUDIO }] });
    await setBookRead(harness.db, { userId: USER, bookId: BOOK, read: true });

    const listeningQuery = firstCallArg<FakeQuery>(harness.deleteListening);
    expect(matchedEditions(listeningQuery)).toEqual([AUDIO]);
  });

  test("a missing book is not_found and writes nothing", async () => {
    harness = createDb({ bookExists: false });
    const result = await setBookRead(harness.db, {
      userId: USER,
      bookId: BOOK,
      read: true,
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    expect(harness.transaction).not.toHaveBeenCalled();
    expect(harness.upsert).not.toHaveBeenCalled();
    expect(harness.deleteListening).not.toHaveBeenCalled();
  });

  test("progress deletes are scoped to this user, not other users or other books", async () => {
    harness = createDb({ editions: [{ id: EBOOK }, { id: AUDIO }] });
    await setBookRead(harness.db, { userId: USER, bookId: BOOK, read: true });

    const listeningQuery = firstCallArg<FakeQuery>(harness.deleteListening);
    expect(listeningQuery.eq.userId).not.toBe(OTHER);
    expect(matchedEditions(listeningQuery)).not.toContain(OTHER_BOOK_EDITION);
  });
});

describe("resetBookProgress", () => {
  test("wipes progress for every edition and leaves the read flag alone", async () => {
    const harness = createDb();
    const result = await resetBookProgress(harness.db, {
      userId: USER,
      bookId: BOOK,
    });

    expect(result).toEqual({ ok: true, readAt: null });
    expect(harness.deleteListening).toHaveBeenCalledTimes(1);
    expect(harness.deleteReading).toHaveBeenCalledTimes(1);
    expect(harness.upsert).not.toHaveBeenCalled();
    expect(harness.deleteReadState).not.toHaveBeenCalled();
  });

  test("a missing book is not_found and writes nothing", async () => {
    const harness = createDb({ bookExists: false });
    const result = await resetBookProgress(harness.db, {
      userId: USER,
      bookId: BOOK,
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    expect(harness.transaction).not.toHaveBeenCalled();
  });
});

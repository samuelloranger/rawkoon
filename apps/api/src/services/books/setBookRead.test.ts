import { beforeEach, describe, expect, test } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";
import { resetBookProgress, setBookRead } from "./setBookRead";

const USER = "user-1";
const BOOK = 10;
const EBOOK = 101;
const AUDIO = 102;

function createDb(opts?: { bookExists?: boolean; editions?: number[] }) {
  const { bookExists = true, editions = [EBOOK, AUDIO] } = opts ?? {};
  const calls = {
    upsert: [] as FakeQuery[],
    deleteReadState: [] as FakeQuery[],
    deleteListening: [] as FakeQuery[],
    deleteReading: [] as FakeQuery[],
  };
  const record = (list: FakeQuery[], row?: object) => (q: FakeQuery) => {
    list.push(q);
    return row;
  };
  const { db, queries } = fakeTables({
    "select library_books": (q) =>
      bookExists && q.where.id === BOOK ? { id: BOOK } : null,
    "select book_editions": (q) =>
      q.where.book_id === BOOK ? editions.map((id) => ({ id })) : [],
    "insert book_read_states": record(calls.upsert, { read_at: new Date() }),
    "delete book_read_states": record(calls.deleteReadState, {}),
    "delete book_listening_progress": record(calls.deleteListening),
    "delete book_reading_progress": record(calls.deleteReading),
  });
  return { db, queries, ...calls };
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
    expect(harness.upsert).toHaveLength(1);
    expect(harness.upsert[0]!.values).toEqual({
      user_id: USER,
      book_id: BOOK,
      read_at: expect.any(Date),
    });
    expect(harness.upsert[0]!.sql).toContain(
      'on conflict ("user_id", "book_id") do update set "read_at"',
    );
    // Exactly this user and this book's editions: nobody else's progress goes.
    const mine = { user_id: USER, "edition_id in": [EBOOK, AUDIO] };
    expect(harness.deleteListening.map((q) => q.where)).toEqual([mine]);
    expect(harness.deleteReading.map((q) => q.where)).toEqual([mine]);
  });

  test("unmarking clears the read flag and leaves progress rows alone", async () => {
    const result = await setBookRead(harness.db, {
      userId: USER,
      bookId: BOOK,
      read: false,
    });

    expect(result).toEqual({ ok: true, readAt: null });
    expect(harness.deleteReadState.map((q) => q.where)).toEqual([
      { user_id: USER, book_id: BOOK },
    ]);
    expect(harness.deleteListening).toHaveLength(0);
    expect(harness.deleteReading).toHaveLength(0);
    expect(harness.upsert).toHaveLength(0);
  });

  test("a book with only one edition still wipes that edition's progress", async () => {
    harness = createDb({ editions: [AUDIO] });
    await setBookRead(harness.db, { userId: USER, bookId: BOOK, read: true });

    expect(harness.deleteListening[0]!.where["edition_id in"]).toEqual([AUDIO]);
  });

  test("a missing book is not_found and writes nothing", async () => {
    harness = createDb({ bookExists: false });
    const result = await setBookRead(harness.db, {
      userId: USER,
      bookId: BOOK,
      read: true,
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    expect(harness.queries).toHaveLength(1);
  });

  test("a book without editions deletes no progress", async () => {
    harness = createDb({ editions: [] });
    await setBookRead(harness.db, { userId: USER, bookId: BOOK, read: true });

    expect(harness.deleteListening).toHaveLength(0);
    expect(harness.deleteReading).toHaveLength(0);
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
    const mine = { user_id: USER, "edition_id in": [EBOOK, AUDIO] };
    expect(harness.deleteListening.map((q) => q.where)).toEqual([mine]);
    expect(harness.deleteReading.map((q) => q.where)).toEqual([mine]);
    expect(harness.upsert).toHaveLength(0);
    expect(harness.deleteReadState).toHaveLength(0);
  });

  test("a missing book is not_found and writes nothing", async () => {
    const harness = createDb({ bookExists: false });
    const result = await resetBookProgress(harness.db, {
      userId: USER,
      bookId: BOOK,
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    expect(harness.queries).toHaveLength(1);
  });
});

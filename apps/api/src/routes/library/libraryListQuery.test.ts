import { describe, it, expect } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";
import {
  parseLibrarySort,
  slicePage,
  type LibrarySortBy,
  type LibrarySortDir,
} from "./libraryListQuery";
import { applyLibraryOrder } from "@rawkoon/api/services/library/libraryListBuilders";

describe("parseLibrarySort", () => {
  it("passes through valid values", () => {
    expect(parseLibrarySort("title", "asc")).toEqual({
      sortBy: "title",
      sortDir: "asc",
    });
  });
  it("defaults unknown sortBy to added_at and unknown dir to desc", () => {
    expect(parseLibrarySort("bogus", "sideways")).toEqual({
      sortBy: "added_at",
      sortDir: "desc",
    });
  });
  it("defaults missing values", () => {
    expect(parseLibrarySort(undefined, undefined)).toEqual({
      sortBy: "added_at",
      sortDir: "desc",
    });
  });
});

/** The ORDER BY the query would send, read from the fake client's query state. */
async function orderOf(sortBy: LibrarySortBy, sortDir: LibrarySortDir) {
  let seen: unknown[] = [];
  const { db } = fakeDb({
    LibraryMedia: {
      all: (q: FakeQuery) => {
        seen = q.state.orderBy;
        return [];
      },
    },
  });
  await applyLibraryOrder(db.orm.public.LibraryMedia, sortBy, sortDir).all();
  return seen.map((o) => {
    const term = o as { expr: { column: string }; dir: string; nulls?: string };
    return { field: term.expr.column, dir: term.dir, nulls: term.nulls };
  });
}

describe("applyLibraryOrder", () => {
  it("maps status with an id tie-break", async () => {
    expect(await orderOf("status", "asc")).toEqual([
      { field: "status", dir: "asc", nulls: undefined },
      { field: "id", dir: "asc", nulls: undefined },
    ]);
  });
  it("orders nullable columns nulls-last", async () => {
    expect(await orderOf("digital_release_date", "asc")).toEqual([
      { field: "digital_release_date", dir: "asc", nulls: "last" },
      { field: "id", dir: "asc", nulls: undefined },
    ]);
  });
  it("maps added_at to added_at", async () => {
    expect(await orderOf("added_at", "desc")).toEqual([
      { field: "added_at", dir: "desc", nulls: undefined },
      { field: "id", dir: "desc", nulls: undefined },
    ]);
  });
  it("orders title via persisted list_title", async () => {
    expect(await orderOf("title", "asc")).toEqual([
      { field: "list_title", dir: "asc", nulls: undefined },
      { field: "id", dir: "asc", nulls: undefined },
    ]);
  });
  it("orders year via persisted list_year nulls-last", async () => {
    expect(await orderOf("year", "desc")).toEqual([
      { field: "list_year", dir: "desc", nulls: "last" },
      { field: "id", dir: "desc", nulls: undefined },
    ]);
  });
  it("orders file_size via total_size_bytes nulls-last", async () => {
    expect(await orderOf("file_size", "desc")).toEqual([
      { field: "total_size_bytes", dir: "desc", nulls: "last" },
      { field: "id", dir: "desc", nulls: undefined },
    ]);
  });
  it("orders last_grabbed_at with nulls as oldest", async () => {
    expect(await orderOf("last_grabbed_at", "asc")).toEqual([
      { field: "last_grabbed_at", dir: "asc", nulls: "first" },
      { field: "id", dir: "asc", nulls: undefined },
    ]);
    expect(await orderOf("last_grabbed_at", "desc")).toEqual([
      { field: "last_grabbed_at", dir: "desc", nulls: "last" },
      { field: "id", dir: "desc", nulls: undefined },
    ]);
  });
});

describe("slicePage", () => {
  it("reports has_more and trims the sentinel row", () => {
    expect(slicePage([1, 2, 3], 2)).toEqual({ items: [1, 2], has_more: true });
  });
  it("reports no more when under the limit", () => {
    expect(slicePage([1, 2], 2)).toEqual({ items: [1, 2], has_more: false });
  });
});

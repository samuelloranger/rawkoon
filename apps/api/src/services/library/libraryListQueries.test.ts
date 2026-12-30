import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeKysely } from "../../../test/mocks/kysely";

const { db, queries } = fakeKysely();
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { queryLibraryList } = await import("./libraryListQueries");

type Params = Parameters<typeof queryLibraryList>[0];

/** The list and count queries one request sends. */
async function sent(params: Partial<Params> = {}) {
  await queryLibraryList({ titleLanguage: "en", ...params });
  const count = queries.find((q) => q.sql.includes("group by"));
  const list = queries.find((q) => q !== count);
  if (!list || !count) throw new Error("expected a list and a count query");
  return { list, count };
}
const orderBy = (sql: string) => sql.slice(sql.lastIndexOf('order by "m"'));

beforeEach(() => {
  queries.length = 0;
});

describe("queryLibraryList filters", () => {
  it("filters the stored acquisition status as is", async () => {
    const { list, count } = await sent({ status: "downloaded" });
    for (const q of [list, count]) {
      expect(q.sql).toContain('"m"."status" = $');
      expect(q.parameters).toContain("downloaded");
    }
  });

  it("leaves absent filters out of the query", async () => {
    const { count } = await sent();
    expect(count.sql).not.toContain(" where ");
  });

  it("keeps airing's show condition next to a conflicting type", async () => {
    const { list, count } = await sent({ airing: "returning", type: "movie" });
    expect(list.sql.match(/"m"\."type" = \$/g)).toHaveLength(2);
    expect(list.parameters).toContain("Returning Series");
    // Counts cover both types, so they drop the requested one.
    expect(count.sql.match(/"m"\."type" = \$/g)).toHaveLength(1);
    expect(count.parameters).toContain("show");
  });

  it("searches both titles in another language, for the list and its count", async () => {
    const { list, count } = await sent({ titleLanguage: "fr", q: "parrain" });
    for (const q of [list, count]) {
      expect(q.sql).toContain('("t"."title" ilike $');
      expect(q.sql).toContain('or "m"."title" ilike $');
    }
  });

  it("searches only the stored title in English", async () => {
    const { list } = await sent({ q: "father" });
    expect(list.sql).not.toContain('"t"."title" ilike');
  });

  it("treats % and _ as literal text and trims the search", async () => {
    const { list } = await sent({ q: "  S_lent %  " });
    expect(list.parameters).toContain("%S\\_lent \\%%");
  });

  it("binds a hostile search as a value", async () => {
    const q = `'; drop table users; --`;
    const { list } = await sent({ q });
    expect(list.sql).not.toContain("drop table");
    expect(list.parameters).toContain(`%${q}%`);
  });
});

describe("queryLibraryList paging and order", () => {
  it("asks for one row more than the page", async () => {
    const { list } = await sent({ page: 2, limit: 3 });
    expect(list.parameters.slice(-2)).toEqual([4, 3]);
  });

  it.each([
    ["added_at", "desc", '"m"."added_at" desc'],
    ["status", "asc", '"m"."status" asc'],
    ["title", "asc", '"m"."list_title" asc'],
    ["year", "desc", '"m"."list_year" desc nulls last'],
    [
      "digital_release_date",
      "asc",
      '"m"."digital_release_date" asc nulls last',
    ],
    ["file_size", "desc", '"m"."total_size_bytes" desc nulls last'],
    ["last_grabbed_at", "asc", '"m"."last_grabbed_at" asc nulls first'],
    ["last_grabbed_at", "desc", '"m"."last_grabbed_at" desc nulls last'],
  ])("sorts by %s %s with an id tie-break", async (sort_by, sort_dir, sql) => {
    const { list } = await sent({ page: 1, sort_by, sort_dir });
    expect(orderBy(list.sql)).toStartWith(
      `order by ${sql}, "m"."id" ${sort_dir} limit`,
    );
  });

  it("sorts by the translated title unless one was set by hand", async () => {
    const { list } = await sent({
      titleLanguage: "fr",
      page: 1,
      sort_by: "title",
      sort_dir: "desc",
    });
    expect(list.sql).toContain("coalesce(t.sort_title, m.list_title)");
    expect(list.sql).toContain("m.overrides->>'title' is not null");
  });
});

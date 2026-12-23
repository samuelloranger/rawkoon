import { describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

let captured: FakeQuery | undefined;
let returned: unknown[] = [];
const { db } = fakeDb({
  LibraryMedia: {
    all: (q: FakeQuery) => {
      captured = q;
      return returned;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { findRuleTitles, hasRules, rulesWhere } = await import("./shelfRules");

type Rules = Parameters<typeof rulesWhere>[0];

/** The query a rule set produces, as the fake client recorded it. */
async function ruleQuery(
  rules: Rules,
  mode?: "matches" | "excluded",
): Promise<FakeQuery> {
  await db.orm.public.LibraryMedia.where(rulesWhere(rules, mode)).all();
  if (!captured) throw new Error("the rules query was not run");
  return captured;
}

/** Top-level conditions of the query's WHERE, which is one AND. */
const conditionsOf = (q: FakeQuery): Array<Record<string, unknown>> =>
  q.state.filters[0].exprs;

const fetched = { factsFetchedAt: new Date(0) };

/** The raw SQL of an id overlap: the column, then the rule's ids as one text parameter. */
const overlapOf = (column: string, value: string) => ({
  kind: "raw-expr",
  parts: [
    "",
    { kind: "column-ref", column },
    " && string_to_array(",
    { kind: "param-ref", value },
    ", ',')::int[]",
  ],
});

describe("rules to conditions", () => {
  it("treats blank rules as no rules", () => {
    expect(hasRules(null)).toBe(false);
    expect(hasRules({})).toBe(false);
    expect(hasRules({ genres_any: [] })).toBe(false);
    expect(hasRules({ genres_any: [27] })).toBe(true);
    expect(hasRules({ votes_min: 0 })).toBe(true);
  });

  it("selects only titles whose facts were fetched, even with no rules", async () => {
    const q = await ruleQuery({});
    expect(q.matches({ factsFetchedAt: null })).toBe(false);
    expect(q.matches(fetched)).toBe(true);
  });

  it("maps each field to its column", async () => {
    const cases: Array<[Rules, Record<string, unknown>, boolean]> = [
      [{ types: ["show"] }, { type: "show" }, true],
      [{ types: ["show"] }, { type: "movie" }, false],
      [{ tmdb_collection: 645 }, { tmdbCollectionId: 645 }, true],
      [{ tmdb_collection: 645 }, { tmdbCollectionId: 646 }, false],
      [{ year_min: 1990 }, { year: 1990 }, true],
      [{ year_min: 1990 }, { year: 1989 }, false],
      [{ year_min: 1990 }, { year: null }, false],
      [{ year_max: 1999 }, { year: 1999 }, true],
      [{ year_max: 1999 }, { year: 2000 }, false],
      [{ votes_min: 300 }, { voteCount: 300 }, true],
      [{ votes_min: 300 }, { voteCount: 299 }, false],
      [{ rating_min: 7.5 }, { voteAverage: 7.5 }, true],
      [{ rating_min: 7.5 }, { voteAverage: 7.4 }, false],
    ];
    for (const [rules, row, expected] of cases) {
      const q = await ruleQuery(rules);
      expect(q.matches({ ...fetched, ...row })).toBe(expected);
    }
  });

  it("binds the id lists as one text parameter, parsed in SQL", async () => {
    const q = await ruleQuery({ genres_any: [27, 9648] });
    const [, overlap] = conditionsOf(q);
    expect(overlap).toMatchObject(overlapOf("genre_ids", "27,9648"));
  });

  it("negates the none rules for matches and selects them for the excluded list", async () => {
    const rules: Rules = {
      genres_any: [27],
      genres_none: [35],
      keywords_none: [9],
    };
    const matches = conditionsOf(await ruleQuery(rules));
    expect(matches).toHaveLength(4);
    expect(matches[2]).toMatchObject({
      kind: "not",
      expr: overlapOf("genre_ids", "35"),
    });
    expect(matches[3]).toMatchObject({
      kind: "not",
      expr: overlapOf("keyword_ids", "9"),
    });

    const excluded = conditionsOf(await ruleQuery(rules, "excluded"));
    expect(excluded).toHaveLength(3);
    expect(excluded[2]).toMatchObject({
      kind: "or",
      exprs: [overlapOf("genre_ids", "35"), overlapOf("keyword_ids", "9")],
    });
  });

  it("never selects an excluded title when no none rule exists", async () => {
    const q = await ruleQuery({ genres_any: [27] }, "excluded");
    expect(conditionsOf(q).at(-1)).toEqual({
      kind: "not",
      expr: { kind: "and", exprs: [] },
    });
  });

  it("does not splice user input into the SQL text", async () => {
    const q = await ruleQuery({ certifications: ["G'; DROP TABLE x;--"] });
    const [, certification] = conditionsOf(q);
    const { parts } = certification as { parts: unknown[] };
    const sqlText = parts
      .filter((p): p is string => typeof p === "string")
      .join("");
    expect(sqlText).not.toContain("DROP");
    expect(certification).toMatchObject({
      parts: [
        "upper(",
        { column: "certification" },
        ") = ANY(",
        { value: ["G'; DROP TABLE X;--"] },
        ")",
      ],
    });
  });
});

describe("rule titles", () => {
  it("orders best-known first with nulls last, applies the limit, and returns snake_case rows", async () => {
    returned = [
      {
        id: 1,
        tmdbId: 27,
        type: "movie",
        title: "T",
        year: 2000,
        posterUrl: null,
        overrides: null,
        genreIds: [27],
        keywordIds: [],
        companyIds: [],
        networkIds: [],
        tmdbCollectionId: null,
        certification: "PG",
        voteCount: 10,
        voteAverage: 7.1,
      },
    ];
    const rows = await findRuleTitles({ genres_any: [27] }, "matches", 5);
    const q = captured as FakeQuery;
    expect(q.limit).toBe(5);
    expect(q.orderBy).toEqual([
      { field: "voteCount", dir: "desc" },
      { field: "id", dir: "asc" },
    ]);
    expect(q.state.orderBy[0]).toMatchObject({ nulls: "last" });
    expect(rows).toEqual([
      {
        id: 1,
        tmdb_id: 27,
        type: "movie",
        title: "T",
        year: 2000,
        poster_url: null,
        overrides: null,
        genre_ids: [27],
        keyword_ids: [],
        company_ids: [],
        network_ids: [],
        tmdb_collection_id: null,
        certification: "PG",
        vote_count: 10,
        vote_average: 7.1,
      },
    ]);
    returned = [];
  });

  it("runs no query for blank rules", async () => {
    captured = undefined;
    expect(await findRuleTitles({}, "matches")).toEqual([]);
    expect(captured).toBeUndefined();
  });
});

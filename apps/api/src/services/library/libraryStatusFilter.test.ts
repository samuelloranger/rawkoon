import { describe, expect, it } from "bun:test";

import { fakeKysely } from "../../../test/mocks/kysely";
import { airingStateSql, airingStateWhere } from "./libraryStatusFilter";

describe("airingStateWhere", () => {
  it.each([
    ["returning", ["Returning Series"]],
    ["in_production", ["In Production"]],
    ["planned", ["Planned"]],
    ["ended", ["Ended", "Canceled"]],
  ] as const)("%s means a show whose TMDB status is in %p", (state, tmdb) => {
    expect(airingStateWhere(state)).toEqual({
      type: "show",
      tmdbStatus: { in: [...tmdb] },
    });
  });
});

describe("SQL twins", () => {
  it("airingStateSql matches shows on the TMDB statuses", () => {
    const { db } = fakeKysely();
    const q = airingStateSql("m.", "ended").compile(db);
    expect(q.sql).toContain(`"m"."type" = 'show'`);
    expect(q.sql).toContain(`"m"."tmdb_status" IN`);
    expect(q.parameters).toEqual(["Ended", "Canceled"]);
  });
});

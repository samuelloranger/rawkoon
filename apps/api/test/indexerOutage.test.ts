import { afterEach, describe, expect, it } from "bun:test";
import { ProwlarrAdapter } from "@rawkoon/api/services/indexerManager/prowlarrAdapter";
import { tieredSearch } from "@rawkoon/api/services/indexerManager/searchStrategy";
import { isNoMissRefusal } from "@rawkoon/api/services/grab/grabRefusal";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const adapter = new ProwlarrAdapter({
  website_url: "http://prowlarr.test",
  api_key: "k",
} as ConstructorParameters<typeof ProwlarrAdapter>[0]);

/** Answers the status calls normally and `search` for every search request. */
function stub(search: () => Response) {
  globalThis.fetch = (async (input: string | URL | Request) =>
    String(input).includes("/api/v1/search")
      ? search()
      : Response.json([])) as typeof fetch;
}

describe("indexer outage", () => {
  const query = { query: "Some Title", type: "freetext" as const };

  it.each([
    ["an error status", () => new Response("", { status: 500 })],
    ["a body that is not a list", () => new Response("<html>")],
    [
      "no connection",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("is not an empty result on %s", async (_name, search) => {
    stub(search as () => Response);
    const result = await adapter.search(query);
    expect(result.unreachable).toBe(true);
    expect(result.indexerWarnings.map((w) => w.name)).toContain("Prowlarr");
  });

  it("leaves an empty answer as an empty result", async () => {
    stub(() => Response.json([]));
    expect((await adapter.search(query)).unreachable).toBeFalsy();
  });

  it("is reported by a season search only when every query failed", async () => {
    const season = { query: "Some Show", season: 1 };
    stub(() => new Response("", { status: 500 }));
    expect((await tieredSearch(adapter, season)).unreachable).toBe(true);

    let calls = 0;
    stub(() =>
      calls++ === 0 ? new Response("", { status: 500 }) : Response.json([]),
    );
    expect((await tieredSearch(adapter, season)).unreachable).toBe(false);
  });

  it("does not spend a search attempt", () => {
    expect(isNoMissRefusal("indexer_unreachable")).toBe(true);
  });
});

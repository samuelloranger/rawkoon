import { afterEach, describe, expect, it } from "bun:test";
import { JackettAdapter } from "@rawkoon/api/services/indexerManager/jackettAdapter";

const BASE = "http://jackett.test";

const INDEXERS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<indexers>
  <indexer id="fast-site" configured="true"><title>Fast Site</title><type>public</type></indexer>
  <indexer id="dead-site" configured="true"><title>Dead Site</title><type>public</type></indexer>
  <indexer id="broken-site" configured="true"><title>Broken Site</title><type>public</type></indexer>
</indexers>`;

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function mockJackett(
  handlers: Record<string, (signal?: AbortSignal) => Promise<Response>>,
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.searchParams.get("t") === "indexers") {
      return new Response(INDEXERS_XML);
    }
    const slug = url.pathname.split("/")[4];
    const handler = handlers[slug];
    if (!handler) throw new Error(`unexpected request ${url.pathname}`);
    return handler(init?.signal ?? undefined);
  }) as typeof fetch;
}

function hangUntilAborted(signal?: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });
}

describe("JackettAdapter.search per indexer", () => {
  it("keeps healthy indexers' releases when another indexer hangs or errors", async () => {
    mockJackett({
      "fast-site": async () =>
        Response.json({
          Results: [
            {
              Title: "Some.Movie.2020.1080p",
              Guid: "g1",
              Tracker: "Fast Site",
            },
          ],
          Indexers: [
            { ID: "fast-site", Name: "Fast Site", Status: 2, Error: null },
          ],
        }),
      "dead-site": hangUntilAborted,
      "broken-site": async () => new Response("boom", { status: 500 }),
    });

    const adapter = new JackettAdapter(
      { website_url: BASE, api_key: "k" } as never,
      1_000,
    );
    const result = await adapter.search({
      query: "some movie",
      type: "freetext",
    });

    expect(result.releases.map((r) => r.title)).toEqual([
      "Some.Movie.2020.1080p",
    ]);
    expect(result.indexerWarnings).toEqual([
      {
        id: "broken-site",
        name: "Broken Site",
        error: "Jackett returned HTTP 500",
      },
      { id: "dead-site", name: "Dead Site", error: "no answer within 1 s" },
    ]);
  });

  it("is unreachable when every tracker errored inside a 200", async () => {
    const failed = async () =>
      Response.json({
        Results: [],
        Indexers: [{ ID: "x", Name: "X", Status: 1, Error: "tracker down" }],
      });
    mockJackett({
      "fast-site": failed,
      "dead-site": failed,
      "broken-site": failed,
    });
    const adapter = new JackettAdapter({
      website_url: BASE,
      api_key: "k",
    } as never);
    const result = await adapter.search({ query: "x", type: "freetext" });
    expect(result.unreachable).toBe(true);
  });

  it("falls back to one connection warning when Jackett lists no indexers", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    const adapter = new JackettAdapter({
      website_url: BASE,
      api_key: "k",
    } as never);
    const result = await adapter.search({ query: "x", type: "freetext" });

    expect(result.releases).toEqual([]);
    expect(result.unreachable).toBe(true);
    expect(result.indexerWarnings.map((w) => w.id)).toEqual([
      "jackett-connection",
    ]);
  });
});

describe("JackettAdapter indexer list", () => {
  it("fetches the list once for concurrent searches on one adapter", async () => {
    let listCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("t") === "indexers") {
        listCalls++;
        return new Response(INDEXERS_XML);
      }
      return Response.json({ Results: [], Indexers: [] });
    }) as typeof fetch;

    const adapter = new JackettAdapter({
      website_url: BASE,
      api_key: "k",
    } as never);
    await Promise.all([
      adapter.search({ query: "a", type: "freetext" }),
      adapter.search({ query: "b", type: "freetext" }),
      adapter.search({ query: "c", type: "freetext" }),
    ]);

    expect(listCalls).toBe(1);
  });
});

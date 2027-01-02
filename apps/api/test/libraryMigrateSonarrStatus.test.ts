import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

// Re-running the Sonarr migration refreshes a downloaded show's status from
// its files, whether or not TMDB still lists the show as airing.

import { fakeKysely } from "./mocks/kysely";

let existing: { id: number; status: string } | null;
// The job reads the show, then upserts it; the upsert returns the row id.
const fake = fakeKysely(async (query) =>
  query.sql.startsWith("select") ? (existing ? [existing] : []) : [{ id: 1 }],
);

mock.module("@rawkoon/api/db/kysely", () => ({ db: fake.db }));

const realArrHelpers = await import(
  "@rawkoon/api/services/jobs/libraryMigrateArrHelpers"
);
mock.module("@rawkoon/api/services/jobs/libraryMigrateArrHelpers", () => ({
  ...realArrHelpers,
  tmdbFetch: async () => ({ tv_results: [{ id: 99 }] }),
}));

const { migrateFromSonarr } = await import(
  "@rawkoon/api/services/jobs/libraryMigrateSonarr"
);

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

function series(episodeFileCount: number) {
  return [
    {
      id: 5,
      title: "Some Show",
      tvdbId: 123,
      year: 2020,
      overview: "",
      images: [],
      seasons: [{ statistics: { episodeFileCount } }],
    },
  ];
}

async function migrate(episodeFileCount: number): Promise<string> {
  globalThis.fetch = (async (url: string) =>
    String(url).includes("/series")
      ? Response.json(series(episodeFileCount))
      : new Response("nope", { status: 500 })) as unknown as typeof fetch;
  await migrateFromSonarr("http://sonarr", "key", {
    tmdbConfig: { api_key: "k" },
    defaultMovieQualityProfileId: null,
    defaultShowQualityProfileId: null,
    region: "US",
    progress: {} as never,
    result: {} as never,
    push: async () => {},
  } as never);
  // The status written when the show already exists: a libraryStatus transition.
  const upsertIndex = fake.queries.findLastIndex((query) =>
    query.sql.startsWith('insert into "library_media"'),
  );
  const statusQuery = fake.queries
    .slice(upsertIndex + 1)
    .find(
      (query) =>
        query.sql.startsWith('update "library_media"') &&
        query.sql.includes('"status"'),
    );
  if (!statusQuery) return String(existing?.status);
  const index = statusQuery.sql.match(/"status" = \$(\d+)/)?.[1];
  return String(statusQuery.parameters[Number(index) - 1]);
}

describe("migrateFromSonarr show status", () => {
  beforeEach(() => fake.queries.splice(0));

  it("re-derives the status of a downloaded show from its files", async () => {
    existing = { id: 1, status: "downloaded", tmdbStatus: "Returning Series" };
    expect(await migrate(0)).toBe("wanted");
    expect(await migrate(3)).toBe("downloaded");
  });

  it("leaves a show that is downloading alone", async () => {
    existing = { id: 1, status: "downloading" };
    expect(await migrate(3)).toBe("downloading");
  });
});

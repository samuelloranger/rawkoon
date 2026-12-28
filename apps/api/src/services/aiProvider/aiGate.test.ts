import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import { dbModule } from "../../../test/mocks/prisma";
import { camelRow } from "@rawkoon/api/db/rows";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

type FakeMediaProfile = {
  minResolution: string;
  preferredSources: unknown[];
  preferredCodecs: unknown[];
  preferredLanguages: string[];
  customFormats: unknown[];
};
type FakeMedia = {
  title: string;
  searchTitle: string | null;
  originalTitle: string | null;
  qualityProfile?: FakeMediaProfile;
};

const aggregate = mock(async (_q: FakeQuery) => ({ input: 0, output: 0 }));
const createCall = mock(
  async (_args: { data: Record<string, unknown> }) => ({}),
);
const findFirst = mock(async (_args?: unknown) => null as unknown);
const findMedia = mock(
  async (_args?: unknown): Promise<FakeMedia | null> => null,
);

const { db } = fakeTables({
  "select ai_calls": (q) => aggregate(q),
  "insert ai_calls": async (q) => {
    await createCall({ data: camelRow(q.values) });
  },
  "select integrations": () => findFirst(),
  "select library_media": async () => {
    const media = await findMedia();
    return media
      ? [
          {
            id: 9,
            title: media.title,
            search_title: media.searchTitle,
            original_title: media.originalTitle,
            quality_profile_id: media.qualityProfile ? 1 : null,
          },
        ]
      : [];
  },
  "select quality_profiles": async () => {
    const profile = (await findMedia())?.qualityProfile;
    return profile
      ? [
          {
            id: 1,
            name: "p",
            min_resolution: profile.minResolution,
            preferred_sources: profile.preferredSources,
            preferred_codecs: profile.preferredCodecs,
            preferred_languages: profile.preferredLanguages,
          },
        ]
      : [];
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));

const { checkAiAllowed, invalidateAiSpendCache, noteAiSpend } = await import(
  "@rawkoon/api/services/aiProvider/aiGate"
);
const { pickReleaseWithAi, pickBookReleaseWithAi } = await import(
  "@rawkoon/api/services/aiProvider/client"
);
const { handleAiPick } = await import("@rawkoon/api/routes/medias/search");
const { invalidateIntegrationConfigCache } = await import(
  "@rawkoon/api/services/integrationConfigCache"
);

const base = { base_url: "http://ai.test", model: "m" };
const priced = {
  ...base,
  input_price_per_million: 1,
  output_price_per_million: 1,
};

/** Spend of `usd` at 1 USD per million input tokens. */
const spend = (usd: number) =>
  aggregate.mockImplementation(async () => ({
    input: usd * 1_000_000,
    output: 0,
  }));

/** Ledger writes are fire-and-forget; let the pending ones reach createCall. */
const settleLedger = () => new Promise<void>((done) => setTimeout(done, 0));

const realFetch = globalThis.fetch;
const fetchSpy = mock(async () => new Response("{}", { status: 500 }));

beforeEach(() => {
  invalidateAiSpendCache();
  invalidateIntegrationConfigCache();
  aggregate.mockClear();
  createCall.mockClear();
  findFirst.mockClear();
  findMedia.mockClear();
  findMedia.mockImplementation(async () => null);
  spend(0);
  fetchSpy.mockClear();
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("checkAiAllowed", () => {
  it("blocks a disabled feature without touching the database", async () => {
    const res = await checkAiAllowed(
      { ...priced, daily_budget_usd: 5, features: { release_pick_rss: false } },
      "release_pick_rss",
    );
    expect(res).toEqual({ allowed: false, reason: "feature_disabled" });
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("treats a missing feature key as enabled", async () => {
    const res = await checkAiAllowed(
      { ...base, features: { release_pick_rss: false } },
      "book_release_pick",
    );
    expect(res.allowed).toBe(true);
  });

  it("allows everything when no budget is set", async () => {
    spend(1000);
    expect((await checkAiAllowed(priced, "release_pick_rss")).allowed).toBe(
      true,
    );
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("ignores a budget when no price is configured", async () => {
    spend(1000);
    const res = await checkAiAllowed(
      { ...base, daily_budget_usd: 1 },
      "release_pick_rss",
    );
    expect(res.allowed).toBe(true);
  });

  it("allows under budget and blocks at or over it", async () => {
    const config = { ...priced, daily_budget_usd: 2 };
    spend(1);
    expect((await checkAiAllowed(config, "release_pick_rss")).allowed).toBe(
      true,
    );
    invalidateAiSpendCache();
    spend(2);
    expect(await checkAiAllowed(config, "release_pick_rss")).toEqual({
      allowed: false,
      reason: "budget_exceeded",
    });
  });

  it("caches today's spend for 60 s and re-reads after, or after invalidation", async () => {
    const config = { ...priced, daily_budget_usd: 2 };
    const t0 = Date.UTC(2026, 9, 6, 12, 0, 0);
    spend(1);
    await checkAiAllowed(config, "release_pick_rss", t0);
    spend(5);
    const cachedRes = await checkAiAllowed(
      config,
      "release_pick_rss",
      t0 + 59_000,
    );
    expect(cachedRes.allowed).toBe(true);
    expect(aggregate).toHaveBeenCalledTimes(1);

    const expired = await checkAiAllowed(
      config,
      "release_pick_rss",
      t0 + 61_000,
    );
    expect(expired.allowed).toBe(false);
    expect(aggregate).toHaveBeenCalledTimes(2);

    spend(0);
    invalidateAiSpendCache();
    const fresh = await checkAiAllowed(config, "release_pick_rss", t0 + 62_000);
    expect(fresh.allowed).toBe(true);
    expect(aggregate).toHaveBeenCalledTimes(3);
  });

  it("counts calls recorded inside the cache window", async () => {
    const config = { ...priced, daily_budget_usd: 2 };
    const t0 = Date.UTC(2026, 9, 6, 12, 0, 0);
    spend(1);
    expect((await checkAiAllowed(config, "release_pick_rss", t0)).allowed).toBe(
      true,
    );
    noteAiSpend({ inputTokens: 1_500_000, outputTokens: 0 }, t0 + 1_000);
    const res = await checkAiAllowed(config, "release_pick_rss", t0 + 2_000);
    expect(res).toEqual({ allowed: false, reason: "budget_exceeded" });
    expect(aggregate).toHaveBeenCalledTimes(1);
  });

  it("keeps noted spend when an older lookup lands afterwards", async () => {
    const config = { ...priced, daily_budget_usd: 2 };
    const t0 = Date.UTC(2026, 9, 6, 12, 0, 0);
    spend(1);
    await checkAiAllowed(config, "release_pick_rss", t0);
    noteAiSpend({ inputTokens: 1_500_000 }, t0 + 1_000);
    // A refresh after the TTL that still reads the pre-call total.
    const res = await checkAiAllowed(config, "release_pick_rss", t0 + 61_000);
    expect(res).toEqual({ allowed: false, reason: "budget_exceeded" });
    expect(aggregate).toHaveBeenCalledTimes(2);
  });

  it("starts the spend window at midnight UTC", async () => {
    const now = Date.UTC(2026, 9, 6, 15, 30);
    await checkAiAllowed(
      { ...priced, daily_budget_usd: 1 },
      "release_pick_rss",
      now,
    );
    const arg = aggregate.mock.calls[0]?.[0];
    expect((arg?.where["created_at >="] as Date).toISOString()).toBe(
      "2026-10-06T00:00:00.000Z",
    );
  });
});

const releases = [
  { key: "a", title: "A", size_bytes: null, seeders: 5, score: 1 },
];
const media = { title: "Movie", year: 2024, type: "movie" as const };

describe("pickReleaseWithAi gating", () => {
  it("makes no HTTP call and writes no row for a disabled feature", async () => {
    const res = await pickReleaseWithAi(
      { ...priced, features: { release_pick_rss: false } },
      media,
      releases,
      { feature: "release_pick_rss" },
    );
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createCall).not.toHaveBeenCalled();
  });

  it("makes no HTTP call and writes one budget_skipped row when over budget", async () => {
    spend(3);
    const res = await pickReleaseWithAi(
      { ...priced, daily_budget_usd: 1 },
      media,
      releases,
      { feature: "release_pick_rss", trigger: "rss", mediaId: 4 },
    );
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    await settleLedger();
    expect(createCall).toHaveBeenCalledTimes(1);
    expect(createCall.mock.calls[0]?.[0].data).toMatchObject({
      feature: "release_pick_rss",
      status: "budget_skipped",
      totalTokens: null,
      durationMs: 0,
      mediaId: 4,
    });
  });

  it("gates book picks through the same check", async () => {
    const res = await pickBookReleaseWithAi(
      { ...priced, features: { book_release_pick: false } },
      {
        title: "Book",
        authors: ["A"],
        kind: "audiobook",
        language: "fr",
        seriesName: null,
        seriesPosition: null,
      },
      [
        {
          ...releases[0]!,
          format: "m4b",
          kind: "audiobook",
          language: "fr",
          audio_bitrate: null,
        },
      ],
      { feature: "book_release_pick" },
    );
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("falls back to classic without an HTTP call when the spend lookup fails", async () => {
    aggregate.mockImplementation(async () => {
      throw new Error("db down");
    });
    const res = await pickReleaseWithAi(
      { ...priced, daily_budget_usd: 1 },
      media,
      releases,
      { feature: "release_pick_rss" },
    );
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("handleAiPick", () => {
  const body = {
    media_context: { title: "Movie", year: 2024, type: "movie" as const },
    releases: [
      { key: "a", title: "A", size_bytes: null, seeders: 1, score: 1 },
    ],
  };
  const stored = (extra: Record<string, unknown>) =>
    findFirst.mockImplementation(async () => ({
      enabled: true,
      config: { ...base, ...extra },
    }));

  it("404s when the interactive feature is off", async () => {
    stored({ features: { release_pick_interactive: false } });
    expect((await handleAiPick(body)).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("429s with a distinct message when the budget is spent", async () => {
    stored({
      input_price_per_million: 1,
      output_price_per_million: 1,
      daily_budget_usd: 1,
    });
    spend(2);
    const res = await handleAiPick(body);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "AI daily budget reached" });
    expect(fetchSpy).not.toHaveBeenCalled();
    await settleLedger();
    expect(createCall).toHaveBeenCalledTimes(1);
  });

  const promptSentFor = async (b: unknown) => {
    stored({});
    fetchSpy.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: '{"release_key":"r0","reasoning":"x"}' } },
            ],
          }),
        ),
    );
    await handleAiPick(b as typeof body);
    const init = (
      fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    return JSON.stringify(JSON.parse(String(init.body)).messages);
  };

  it("passes season, episode and the media profile's languages to the prompt", async () => {
    findMedia.mockImplementation(async () => ({
      title: "Movie",
      searchTitle: null,
      originalTitle: null,
      qualityProfile: {
        minResolution: "720p",
        preferredSources: [],
        preferredCodecs: [],
        preferredLanguages: ["VFQ", "fr"],
        customFormats: [],
      },
    }));
    const prompt = await promptSentFor({
      ...body,
      media_id: 9,
      media_context: {
        ...body.media_context,
        type: "tv",
        season: 2,
        episode: 5,
      },
      releases: [{ ...body.releases[0], title: "Movie.S02E05.1080p.WEB" }],
    });
    expect(prompt).toContain("S02E05");
    expect(prompt).toContain("Preferred audio languages: VFQ, fr");
  });

  it("sends no languages when the media or its profile is missing", async () => {
    const prompt = await promptSentFor({
      ...body,
      media_id: 9,
      media_context: {
        ...body.media_context,
        type: "tv",
        season: 2,
        episode: null,
      },
      releases: [{ ...body.releases[0], title: "Movie.S02.1080p.WEB" }],
    });
    expect(prompt).toContain("S02 (season pack)");
    expect(prompt).not.toContain("Preferred audio languages");
  });

  it("answers no pick without a call when every release is another film, year or episode", async () => {
    stored({});
    fetchSpy.mockClear();
    const res = await handleAiPick({
      media_context: { title: "Verity", year: 2026, type: "movie" },
      releases: [
        "Avengers.Age.of.Ultron.2015.MULTi.VF2.1080p.BluRay.x264",
        "Verity.Collection.2020-2026.MULTi.1080p.BluRay.x264",
        "Verity.2011.MULTi.VF2.1080p.BluRay.x264",
      ].map((title, i) => ({
        key: `k${i}`,
        title,
        size_bytes: null,
        seeders: 5,
        score: 1,
      })),
    });
    expect(await res.json()).toMatchObject({ release_key: null });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

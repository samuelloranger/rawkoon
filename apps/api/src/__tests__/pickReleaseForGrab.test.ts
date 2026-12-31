import { describe, it, expect, mock } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import type { NormalizedRelease } from "@rawkoon/api/services/indexerManager/types";
import {
  pickReleaseForGrab,
  type GrabPickResult,
} from "@rawkoon/api/utils/medias/pickReleaseForGrab";

const pickReleaseWithAiMock = mock<
  (
    ...args: unknown[]
  ) => Promise<{ release_key: string | null; reasoning: string } | null>
>(async () => null);

mock.module("@rawkoon/api/services/aiProvider/client", () => ({
  pickReleaseWithAi: pickReleaseWithAiMock,
}));

let blocklisted: string[] = [];
const { db } = fakeKysely(() =>
  blocklisted.map((release_title) => ({ release_title })),
);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

function release(guid: string, title: string): NormalizedRelease {
  return {
    guid,
    title,
    indexer: "Test",
    indexerId: 1,
    languages: [],
    protocol: "torrent",
    sizeBytes: 5_000_000_000,
    age: 1,
    seeders: 10,
    leechers: 2,
    rejected: false,
    rejections: [],
    infoUrl: null,
    downloadUrl: `https://example.com/${guid}.torrent`,
    magnetUrl: null,
    infoHash: null,
    tmdbId: null,
    freeleech: false,
  };
}

/** These cases never decline, so the result is a pick or null. */
const pickOf = async (opts: Parameters<typeof pickReleaseForGrab>[0]) =>
  (await pickReleaseForGrab(opts)) as GrabPickResult | null;

describe("pickReleaseForGrab", () => {
  it("uses classic pick when AI is disabled", async () => {
    pickReleaseWithAiMock.mockClear();
    const candidates = [
      release("a", "Movie.2020.720p.WEB-DL.x264-G1"),
      release("b", "Movie.2020.1080p.BluRay.x265-G2"),
    ];

    const result = await pickOf({
      candidates,
      profile: null,
      mediaContext: { title: "Movie", year: 2020, type: "movie" },
      aiConfig: null,
    });

    expect(result?.picked_by).toBe("classic");
    expect(pickReleaseWithAiMock).not.toHaveBeenCalled();
  });

  it("breaks a score tie by seeders", async () => {
    const result = await pickOf({
      candidates: [
        release("few", "Movie.2020.1080p.WEB-DL.x264-G1"),
        {
          ...release("many", "Movie.2020.1080p.WEB-DL.x264-G1"),
          seeders: 100,
        },
      ],
      profile: null,
      mediaContext: { title: "Movie", year: 2020, type: "movie" },
      aiConfig: null,
    });

    expect(result?.release.guid).toBe("many");
  });

  it("falls back to classic when AI returns null", async () => {
    pickReleaseWithAiMock.mockImplementationOnce(async () => null);
    const candidates = [
      release("a", "Movie.2020.720p.WEB-DL.x264-G1"),
      release("b", "Movie.2020.1080p.BluRay.x265-G2"),
    ];

    const result = await pickOf({
      candidates,
      profile: null,
      mediaContext: { title: "Movie", year: 2020, type: "movie" },
      aiConfig: { base_url: "http://localhost:11434", model: "test" },
    });

    expect(result?.picked_by).toBe("classic");
    expect(pickReleaseWithAiMock).toHaveBeenCalled();
  });

  it("uses AI pick when AI returns a valid key", async () => {
    pickReleaseWithAiMock.mockImplementationOnce(async () => ({
      release_key: "b",
      reasoning: "Better quality",
    }));
    const candidates = [
      release("a", "Movie.2020.720p.WEB-DL.x264-G1"),
      release("b", "Movie.2020.1080p.BluRay.x265-G2"),
    ];

    const result = await pickOf({
      candidates,
      profile: null,
      mediaContext: { title: "Movie", year: 2020, type: "movie" },
      aiConfig: { base_url: "http://localhost:11434", model: "test" },
    });

    expect(result?.picked_by).toBe("ai");
    expect(result?.release.guid).toBe("b");
    expect(result?.ai_reasoning).toBe("Better quality");
  });

  it("skips AI when only one qualifying release", async () => {
    pickReleaseWithAiMock.mockClear();
    const candidates = [release("a", "Movie.2020.1080p.BluRay.x265-G2")];

    const result = await pickOf({
      candidates,
      profile: null,
      mediaContext: { title: "Movie", year: 2020, type: "movie" },
      aiConfig: { base_url: "http://localhost:11434", model: "test" },
    });

    expect(result?.picked_by).toBe("classic");
    expect(pickReleaseWithAiMock).not.toHaveBeenCalled();
  });

  const ai = { base_url: "http://localhost:11434", model: "test" };
  const ctx = { title: "Movie", year: 2020, type: "movie" };

  it("never offers or falls back to a blocklisted release", async () => {
    pickReleaseWithAiMock.mockClear();
    blocklisted = ["movie.2020.1080p.bluray.x265-g2"];
    const candidates = [
      release("a", "Movie.2020.720p.WEB-DL.x264-G1"),
      release("b", "Movie.2020.1080p.BluRay.x265-G2"),
      release("c", "Movie.2020.1080p.WEB-DL.x264-G3"),
    ];

    const result = await pickOf({
      candidates,
      profile: null,
      mediaContext: ctx,
      aiConfig: ai,
    });

    const offered = (
      pickReleaseWithAiMock.mock.calls[0]![2] as { title: string }[]
    ).map((r) => r.title);
    expect(offered).not.toContain("Movie.2020.1080p.BluRay.x265-G2");
    expect(result?.release.title).not.toBe("Movie.2020.1080p.BluRay.x265-G2");
    blocklisted = [];
  });

  it("skips AI when the other candidate has no seeders", async () => {
    pickReleaseWithAiMock.mockClear();
    const dead = {
      ...release("b", "Movie.2020.720p.WEB-DL.x264-G1"),
      seeders: 0,
    };
    const result = await pickOf({
      candidates: [release("a", "Movie.2020.1080p.BluRay.x265-G2"), dead],
      profile: null,
      mediaContext: ctx,
      aiConfig: ai,
    });

    expect(result?.picked_by).toBe("classic");
    expect(pickReleaseWithAiMock).not.toHaveBeenCalled();
  });

  it("grabs nothing when the judge says no release fits", async () => {
    pickReleaseWithAiMock.mockImplementationOnce(async () => ({
      release_key: null,
      reasoning: "All releases are another film",
    }));
    const result = await pickReleaseForGrab({
      candidates: [
        release("a", "Movie.2020.720p.WEB-DL.x264-G1"),
        release("b", "Movie.2020.1080p.BluRay.x265-G2"),
      ],
      profile: null,
      mediaContext: ctx,
      aiConfig: ai,
    });

    expect(result).toEqual({
      declined: true,
      reasoning: "All releases are another film",
    });
  });
});

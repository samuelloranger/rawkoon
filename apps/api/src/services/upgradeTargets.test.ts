import { describe, it, expect, mock } from "bun:test";
import { fakeTables } from "../../test/mocks/kysely";
import type { QualityProfileScoreInput } from "@rawkoon/api/utils/medias/releaseScorer";

const file = (episodeId: number, resolution: number) => ({
  episodeId,
  resolution,
  source: "WEB-DL",
  videoCodec: "x264",
  hdrFormat: null,
  sizeBytes: null,
  languageTags: [],
  releaseGroup: null,
});

const { db } = fakeTables({
  "select library_episodes": () => [{ id: 1 }, { id: 2 }, { id: 3 }],
  "select media_files": () => [file(1, 720), file(2, 1080), file(3, 2160)],
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { downloadedEpisodesFailingProfile } = await import(
  "@rawkoon/api/services/upgradeTargets"
);

const profile: QualityProfileScoreInput = {
  minResolution: 1080,
  cutoffResolution: null,
  preferredSources: [],
  preferredCodecs: [],
  preferredLanguages: [],
  prioritizedTrackers: [],
  preferTrackerOverQuality: false,
  maxSizeGb: null,
  requireHdr: false,
  preferHdr: false,
  minSeeders: 0,
  customFormats: [],
};

describe("downloadedEpisodesFailingProfile", () => {
  it("returns only the episodes whose files fail the profile", async () => {
    expect(await downloadedEpisodesFailingProfile(9, profile)).toEqual([1]);
  });
});

import { describe, it, expect, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../test/mocks/prisma8";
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

const episodes = [1, 2, 3].map((id) => ({
  id,
  mediaId: 9,
  status: "downloaded",
}));
const files = [file(1, 720), file(2, 1080), file(3, 2160)];
const { db } = fakeDb({
  LibraryEpisode: { all: (q: FakeQuery) => episodes.filter(q.matches) },
  MediaFile: { all: (q: FakeQuery) => files.filter(q.matches) },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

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

import { describe, expect, it } from "bun:test";
import { inferSeasonFromReleaseTitle } from "@rawkoon/api/services/libraryAttention/libraryAttentionCandidatesSeason";
import { matchableRssRelease } from "@rawkoon/api/workers/pollIndexerRss";
import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";
import {
  extractTitleFromRelease,
  titleMatches,
} from "@rawkoon/api/workers/rssReleaseMatching";

describe("RSS matching of multi-season packs", () => {
  it.each([
    "Quiet.Harbor.S01-S03.1080p.WEB.h264-GRP",
    "Quiet Harbor Seasons 1-3 1080p WEB-DL",
    "Quiet.Harbor.S01.S02.1080p.WEB-DL",
  ])("ignores %s", (title) => {
    expect(matchableRssRelease(title)).toBeNull();
  });

  it("still matches a single-season pack", () => {
    expect(
      matchableRssRelease("Quiet.Harbor.S02.1080p.WEB.h264-GRP"),
    ).toMatchObject({
      normalizedTitle: "quiet harbor",
      season: 2,
      episode: null,
    });
  });

  it.each([
    "Quiet.Harbor.S01E01.1080p.WEB.h264-GRP",
    "Quiet.Harbor.S01E01-E03.1080p.WEB.h264-GRP",
  ])("still matches episode release %s", (title) => {
    expect(matchableRssRelease(title)).toMatchObject({
      season: 1,
      episode: 1,
    });
  });
});

describe("RSS matching of shows with tags before the season", () => {
  const titles = new Set(["quiet harbor"]);
  const matches = (release: string) => {
    const parsed = extractTitleFromRelease(release);
    return parsed != null && titleMatches(titles, parsed);
  };

  it.each([
    "Quiet.Harbor.FRENCH.S01E01.720p-GRP",
    "Quiet.Harbor.MULTi.VFQ.S01.1080p-GRP",
    "Quiet.Harbor.PROPER.S01E01.1080p-GRP",
  ])("matches %s", (release) => {
    expect(matches(release)).toBe(true);
  });

  it.each([
    "Quiet.Harbor.Nights.FRENCH.S01E01-GRP",
    // Another country's version of the show.
    "Quiet.Harbor.UK.S01E01-GRP",
    "Quiet.Harbor.FR.S01E01-GRP",
    "Quiet.Harbor.US.MULTi.S01E01-GRP",
  ])("skips %s", (release) => {
    expect(matches(release)).toBe(false);
  });
});

describe("French complete-series names", () => {
  it.each([
    "Quiet.Harbor.La.Serie.Complete.FRENCH",
    "Quiet.Harbor.La.Serie.Integrale.FRENCH",
    "Quiet.Harbor.L'Integrale.FRENCH",
  ])("reads %s as the whole series", (release) => {
    expect(parseReleaseStructure(release)).toMatchObject({
      title: "Quiet Harbor",
      completeSeries: true,
    });
  });

  it("keeps the season an integrale release names", () => {
    expect(
      inferSeasonFromReleaseTitle("Quiet.Harbor.L'Integrale.Saison.2.FRENCH"),
    ).toBe(2);
  });
});

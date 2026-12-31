import { describe, expect, it } from "bun:test";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";
import { applyQualityProfileToReleases } from "./interactiveSearch";

const item = (title: string, seeders: number | null) =>
  ({
    guid: title,
    title,
    indexer: "idx",
    languages: [],
    size_bytes: 5_000_000_000,
    seeders,
    rejected: false,
    rejection_reason: null,
    freeleech: true,
  }) as unknown as InteractiveReleaseItem;

describe("applyQualityProfileToReleases", () => {
  it("orders equally scored releases by seeders before title", () => {
    const { releases } = applyQualityProfileToReleases(
      [
        item("Film 2002 EXTENDED PROPER 1080p", 34),
        item("Film.2002.EXTENDED.PROPER.1080p.", 134),
        item("Film.2002.EXTENDED.PROPER.1080p. ...", null),
      ],
      {
        minResolution: 720,
        cutoffResolution: 1080,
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
      },
    );
    expect(new Set(releases.map((r) => r.quality_score)).size).toBe(1);
    expect(releases.map((r) => r.seeders)).toEqual([134, 34, null]);
  });
});

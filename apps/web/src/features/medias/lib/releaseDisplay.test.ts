import { describe, expect, it } from "vitest";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";
import {
  computeReleaseHints,
  formatAudioSpec,
  formatEpisodeTag,
  formatLanguageLabel,
  formatQualityPrimary,
  formatQualitySecondary,
  getReleaseAlias,
} from "./releaseDisplay";

function makeRelease(
  extra: Partial<InteractiveReleaseItem> = {},
): InteractiveReleaseItem {
  return {
    guid: "g1",
    title:
      "Harry.Potter.and.the.Philosophers.Stone.2026.S01E01.AD.MULTI.VFF.2160p.DV.HDR.WEB.EAC3.5.1.H265-BYOR",
    indexer: "C411",
    indexer_id: 1,
    languages: [],
    protocol: "torrent",
    size_bytes: 4_410_000_000,
    age: 2,
    seeders: 619,
    leechers: 625,
    rejected: false,
    rejection_reason: null,
    info_url: null,
    source: "jackett",
    ...extra,
  };
}

describe("releaseDisplay helpers", () => {
  it("formats episode, season pack, and complete series tags", () => {
    expect(
      formatEpisodeTag(
        makeRelease({
          parsed_structure: {
            title: "Harry Potter",
            year: 2026,
            season: 1,
            episodes: [1],
          },
        }),
      ),
    ).toEqual({ kind: "episode", label: "S01E01" });

    expect(
      formatEpisodeTag(
        makeRelease({
          parsed_structure: {
            title: "Harry Potter",
            year: 2026,
            season: 1,
            episodes: [1, 2, 3],
          },
        }),
      ),
    ).toEqual({ kind: "episode", label: "S01E01–E03" });

    expect(
      formatEpisodeTag(
        makeRelease({
          is_season_pack: true,
          parsed_structure: {
            title: "Harry Potter",
            year: 2026,
            season: 2,
            episodes: [],
          },
        }),
      ),
    ).toEqual({ kind: "seasonPack", label: "S02" });

    expect(formatEpisodeTag(makeRelease({ is_complete_series: true }))).toEqual(
      { kind: "complete", label: null },
    );
  });

  it("formats language flags including MULTi on fallback rows", () => {
    expect(
      formatLanguageLabel(
        makeRelease({
          language_fallback: true,
          language_fallback_tag: "VFF",
          parsed_quality: {
            resolution: 1080,
            source: "WEB",
            codec: "x265",
            hdr: null,
            audio_flags: ["MULTI", "VFF"],
          },
        }),
      ),
    ).toBe("MULTi VFF");
  });

  it("formats quality, audio spec, and detects alias titles", () => {
    const r = makeRelease({
      parsed_quality: {
        resolution: 2160,
        source: "WEB",
        codec: "x265",
        hdr: "Dolby Vision",
        audio: "EAC3",
        audio_channels: "5.1",
        streaming: "NF",
        is_proper: true,
      },
      parsed_structure: {
        title: "In A Holidaze",
        year: 2026,
        season: null,
        episodes: [],
      },
    });
    expect(formatQualityPrimary(r)).toBe("2160p DV");
    expect(formatQualitySecondary(r)).toBe("WEB · x265 · NF · PROPER");
    expect(formatAudioSpec(r)).toBe("EAC3 5.1");
    expect(getReleaseAlias(r, "Un Noël sans fin")).toBe("In A Holidaze (2026)");
    expect(getReleaseAlias(r, "In A Holidaze")).toBeNull();
  });

  it("computes smallest and most-seeded hints without duplicating the best match", () => {
    const a = makeRelease({ guid: "best", size_bytes: 3e9, seeders: 100 });
    const b = makeRelease({ guid: "small", size_bytes: 1e9, seeders: 50 });
    const c = makeRelease({ guid: "seed", size_bytes: 4e9, seeders: 900 });
    const hints = computeReleaseHints([a, b, c], "best");
    expect(hints.get("small")).toBe("smallest");
    expect(hints.get("seed")).toBe("mostSeeders");
    expect(hints.has("best")).toBe(false);
  });
});

import { describe, expect, it } from "bun:test";
import {
  releaseMatchesExpectedTitles,
  releaseMatchesMedia,
  resolvePreferredSearchTitle,
  resolveSearchTitles,
} from "./resolveSearchTitles";

describe("resolveSearchTitles", () => {
  it("legacy nulls → english title only", () => {
    expect(
      resolveSearchTitles({
        title: "Belflower",
        searchTitle: null,
        originalTitle: null,
      }),
    ).toEqual({ queries: ["Belflower"], matchTitles: ["Belflower"] });
  });

  it("preferred then distinct original", () => {
    expect(
      resolveSearchTitles({
        title: "Belflower",
        searchTitle: "Bellefleur",
        originalTitle: "Bellefleur",
      }),
    ).toEqual({
      queries: ["Bellefleur"],
      matchTitles: ["Bellefleur"],
    });
  });

  it("preferred then different original", () => {
    expect(
      resolveSearchTitles({
        title: "English",
        searchTitle: "Français",
        originalTitle: "Original",
      }),
    ).toEqual({
      queries: ["Français", "Original"],
      matchTitles: ["Français", "Original"],
    });
  });

  it("dedupes case-insensitively but keeps first casing", () => {
    expect(
      resolveSearchTitles({
        title: "Foo",
        searchTitle: "Bar",
        originalTitle: "bar",
      }).queries,
    ).toEqual(["Bar"]);
  });
});

describe("resolvePreferredSearchTitle", () => {
  const translations = [
    { language_code: "fr", title: "Bellefleur" },
    { language_code: "de", title: "Belflower DE" },
  ];

  it("uses translation for preferred language", () => {
    expect(
      resolvePreferredSearchTitle({
        englishTitle: "Belflower",
        preferredLanguage: "fr",
        originalTitle: "Bellefleur",
        originalLanguage: "fr",
        translations,
      }),
    ).toEqual({ title: "Bellefleur", language: "fr" });
  });

  it("falls back to original when language matches and no translation", () => {
    expect(
      resolvePreferredSearchTitle({
        englishTitle: "Belflower",
        preferredLanguage: "fr",
        originalTitle: "Bellefleur",
        originalLanguage: "fr",
        translations: [],
      }),
    ).toEqual({ title: "Bellefleur", language: "fr" });
  });

  it("falls back to english when preferred title missing", () => {
    expect(
      resolvePreferredSearchTitle({
        englishTitle: "Belflower",
        preferredLanguage: "ja",
        originalTitle: "Bellefleur",
        originalLanguage: "fr",
        translations,
      }),
    ).toEqual({ title: "Belflower", language: "en" });
  });

  it("null/blank preferred language → en", () => {
    expect(
      resolvePreferredSearchTitle({
        englishTitle: "Belflower",
        preferredLanguage: "",
        originalTitle: null,
        originalLanguage: null,
        translations: [],
      }),
    ).toEqual({ title: "Belflower", language: "en" });
  });
});

describe("releaseMatchesExpectedTitles", () => {
  it("matches preferred foreign title", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Bellefleur.S03E10.FRENCH.1080p.WEB.AC3.5.1.H264-MTLQC",
        ["Bellefleur"],
      ),
    ).toBe(true);
  });

  it("rejects english-only expectation for french release", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Bellefleur.S03E10.FRENCH.1080p.WEB.AC3.5.1.H264-MTLQC",
        ["Belflower"],
      ),
    ).toBe(false);
  });

  it("accepts when either title in the set matches", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Bellefleur.S03E10.FRENCH.1080p.WEB.AC3.5.1.H264-MTLQC",
        ["Belflower", "Bellefleur"],
      ),
    ).toBe(true);
  });

  it("allows exact title equality without trailing tokens", () => {
    expect(releaseMatchesExpectedTitles("Bellefleur", ["Bellefleur"])).toBe(
      true,
    );
  });

  it("preserves CJK titles instead of collapsing them to empty", () => {
    expect(
      releaseMatchesExpectedTitles("進撃の巨人 S01E01 1080p", ["進撃の巨人"]),
    ).toBe(true);
  });

  it("does not treat empty normalized aliases as wildcards", () => {
    expect(releaseMatchesExpectedTitles("Anything.S01E01", ["!!!"])).toBe(
      false,
    );
  });
});

describe("strict title matching (#574)", () => {
  const strict = { strict: true };

  it("rejects a different show whose title starts the same way", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Lost.in.Space.S01.1080p.WEB",
        ["Lost"],
        strict,
      ),
    ).toBe(false);
    expect(
      releaseMatchesExpectedTitles(
        "Heroes.Reborn.S01.1080p.WEB",
        ["Heroes"],
        strict,
      ),
    ).toBe(false);
  });

  it("accepts the exact show, episode and season pack alike", () => {
    expect(
      releaseMatchesExpectedTitles("Lost.S01E01.1080p.WEB", ["Lost"], strict),
    ).toBe(true);
    expect(
      releaseMatchesExpectedTitles("Lost.S01.1080p.WEB", ["Lost"], strict),
    ).toBe(true);
    expect(
      releaseMatchesExpectedTitles(
        "Lost.Complete.Series.1080p.WEB",
        ["Lost"],
        strict,
      ),
    ).toBe(true);
  });

  it("allows a trailing year, with or without it in the expected title", () => {
    expect(
      releaseMatchesExpectedTitles("Lost.2004.S01E01.1080p", ["Lost"], strict),
    ).toBe(true);
    expect(
      releaseMatchesExpectedTitles(
        "Lost.2004.S01E01.1080p",
        ["Lost 2004"],
        strict,
      ),
    ).toBe(true);
  });

  it("allows a country tag after the title", () => {
    expect(
      releaseMatchesExpectedTitles(
        "The.Office.US.S01E01.1080p.WEB",
        ["The Office"],
        strict,
      ),
    ).toBe(true);
    expect(
      releaseMatchesExpectedTitles(
        "The.Office.UK.S01E01.1080p.WEB",
        ["The Office US"],
        strict,
      ),
    ).toBe(false);
  });

  it("allows release tags between the title and the season", () => {
    for (const release of [
      "Lost.FRENCH.S01E01.720p",
      "Lost.TRUEFRENCH.S01E01",
      "Lost.MULTi.VFQ.S01.1080p.WEB",
      "Lost.VFF.S01E01",
      "Lost.VF2.S01E01",
      "Lost.VOSTFR.S01E01",
      "Lost.SUBFRENCH.S01E01",
      "Lost.PROPER.S01E01.1080p",
      "Lost.REPACK.S01E01",
      "Lost.FiNAL.S01E01",
      "Lost.REMASTERED.S01",
      "Lost.1080p.S01E01",
      "Lost.2004.MULTi.S01E01",
      "Lost.MINISERIES.1080p.BluRay",
      "Lost.MINI-SERIES.1080p.BluRay",
      "Lost.MULTi.INTEGRALE.1080p",
      "Lost.INTERNAL.S01E01",
      "Lost.REAL.PROPER.S01E01",
      "Lost.LiMiTED.S01",
      "Lost.READNFO.S01E01",
      "Lost.DIRFIX.S01E01",
      "Lost.UNCENSORED.S01",
      "Lost.CUSTOM.S01E01",
      "Lost.FASTSUB.VOSTFR.S01E01",
      "Lost.VQ.S01E01",
      "Lost.VOST.S01E01",
      "Lost.FR.EN.S01E01",
      "Lost.GERMAN.S01E01",
      "Lost.iTALiAN.S01E01",
      "Lost.SPANiSH.S01E01",
      "Lost.NORDiC.S01E01",
      "Lost.ENG.S01E01",
      "Lost.4KLight.S01E01",
      "Lost.HDR10.S01E01",
      "Lost.Blu-ray.S01E01",
      "Lost.COMPLETE.S01.1080p",
      "Lost.The.Complete.Season.1",
      "Lost.COMPLETE.S01-S06.1080p",
      "Lost.L.Integrale.FRENCH.1080p",
      "Lost.L'Integrale.FRENCH.1080p",
      "Lost.La.Serie.Complete.FRENCH",
      "Lost.La.Serie.Integrale.FRENCH",
      "Lost [2004] S01E01",
    ]) {
      expect([
        release,
        releaseMatchesExpectedTitles(release, ["Lost"], strict),
      ]).toEqual([release, true]);
    }
  });

  it("still rejects a longer title that carries tags", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Lost.in.Space.FRENCH.S01E01",
        ["Lost"],
        strict,
      ),
    ).toBe(false);
  });

  it("matches a show whose own name is one of the tags", () => {
    for (const [release, title] of [
      ["Doc.S01E01.1080p", "Doc"],
      ["The.Final.S01E01", "The Final"],
      ["Doc.FRENCH.S01E01", "Doc"],
    ]) {
      expect(releaseMatchesExpectedTitles(release, [title], strict)).toBe(true);
    }
  });

  it("accepts a known alternative title", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Bellefleur.S03E10.FRENCH.1080p.WEB",
        ["Belflower", "Bellefleur"],
        strict,
      ),
    ).toBe(true);
  });

  it("drops valid releases carrying extra title words", () => {
    expect(
      releaseMatchesExpectedTitles(
        "Lost.The.Final.Season.S06.1080p.WEB",
        ["Lost"],
        strict,
      ),
    ).toBe(false);
  });

  it("manual prefix matching is unchanged without strict", () => {
    expect(
      releaseMatchesExpectedTitles("Lost.in.Space.S01.1080p.WEB", ["Lost"]),
    ).toBe(true);
    expect(
      releaseMatchesMedia("Lost.in.Space.S01.1080p.WEB", {
        type: "tv",
        year: 2004,
        matchTitles: ["Lost"],
      }),
    ).toBe(true);
    expect(
      releaseMatchesMedia("Lost.in.Space.S01.1080p.WEB", {
        type: "tv",
        year: 2004,
        matchTitles: ["Lost"],
        strictTitle: true,
      }),
    ).toBe(false);
  });
});

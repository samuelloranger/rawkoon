import { describe, expect, it } from "bun:test";
import { foldText, foldTitle, stripDiacritics } from "..";

describe("stripDiacritics", () => {
  it("drops combining marks and compatibility decomposition", () => {
    expect(stripDiacritics("Amélie")).toBe("Amelie");
    expect(stripDiacritics("Ça")).toBe("Ca");
    expect(stripDiacritics("ﬁle")).toBe("file");
  });
});

describe("foldText", () => {
  it("lowercases and spells out ligatures and stroked letters", () => {
    expect(foldText("Œuvre")).toBe("oeuvre");
    expect(foldText("Æther Straße Øresund")).toBe("aether strasse oresund");
    expect(foldText("Łódź Đorđe")).toBe("lodz dorde");
  });
});

describe("foldTitle", () => {
  it("collapses punctuation and symbols to single spaces", () => {
    expect(foldTitle("The Fantastic Four: First Steps")).toBe(
      "the fantastic four first steps",
    );
    expect(foldTitle("  L'Été — 1999  ")).toBe("l ete 1999");
  });
});

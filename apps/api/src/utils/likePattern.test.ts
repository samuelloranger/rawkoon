import { describe, expect, it } from "bun:test";
import { containsLikePattern } from "./likePattern";

describe("containsLikePattern", () => {
  it("wraps plain text in wildcards", () => {
    expect(containsLikePattern("silent")).toBe("%silent%");
  });

  it("escapes %, _ and backslash so they match literally", () => {
    expect(containsLikePattern("%")).toBe("%\\%%");
    expect(containsLikePattern("S_lent")).toBe("%S\\_lent%");
    expect(containsLikePattern("a\\b")).toBe("%a\\\\b%");
  });

  it("trims surrounding spaces", () => {
    expect(containsLikePattern("  silent  ")).toBe("%silent%");
  });

  it("returns null when nothing is left to search for", () => {
    expect(containsLikePattern("")).toBeNull();
    expect(containsLikePattern("   ")).toBeNull();
  });
});

import { describe, expect, it } from "bun:test";
import { ilikeExactPattern } from "@rawkoon/api/utils/ilikeExactPattern";

describe("ilikeExactPattern", () => {
  it("escapes the LIKE wildcards and the escape character", () => {
    expect(ilikeExactPattern("a_b%c\\d")).toBe("a\\_b\\%c\\\\d");
  });

  it("leaves a plain name unchanged", () => {
    expect(ilikeExactPattern("Some Indexer-2")).toBe("Some Indexer-2");
  });
});

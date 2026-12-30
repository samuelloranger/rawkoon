import { describe, expect, it } from "vitest";
import { safeRedirect, ssoCallbackUrl } from "./safeRedirect";

describe("safeRedirect", () => {
  it("keeps an in-app path with its query", () => {
    expect(safeRedirect("/device?user_code=ABCD1234")).toBe(
      "/device?user_code=ABCD1234",
    );
  });

  it.each([
    undefined,
    "",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "/..//evil.example",
    "/%2e//evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "device",
  ])("falls back to / for %p", (target) => {
    expect(safeRedirect(target)).toBe("/");
  });
});

describe("ssoCallbackUrl", () => {
  it.each([
    "/device?user_code=ABCD1234",
    "/books/1#chapter-2",
    "/library/1?tab=files#top",
    "/find?q=a:b",
    "/find?q=%C3%A9#%23",
  ])("keeps the deep link %p", (target) => {
    expect(ssoCallbackUrl(target)).toBe(target);
  });

  // The server puts the value in a Location header, which takes ASCII safely.
  it("percent-encodes what a header cannot carry", () => {
    expect(ssoCallbackUrl("/find?q=é x#漢")).toBe(
      "/find?q=%C3%A9%20x#%E6%BC%A2",
    );
    expect(ssoCallbackUrl("/a#x\u0085")).toBe("/a#x%C2%85");
  });

  it.each([
    undefined,
    "//evil.example#a",
    "/\\evil.example#a",
    "/a#\\evil.example",
    "/\t/evil.example#a",
    "/a#x\r\nSet-Cookie: a=1",
    "/.//evil.example#a",
    "/%2e//evil.example#a",
    "https://evil.example/#a",
    "javascript:alert(1)#a",
    "#a",
    // better-auth refuses to start SSO for encoded path separators.
    "/%2fevil.example#a",
    "/a%5Cb#a",
  ])("falls back to / for %p", (target) => {
    expect(ssoCallbackUrl(target)).toBe("/");
  });
});

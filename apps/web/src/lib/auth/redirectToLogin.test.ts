import { describe, expect, it } from "vitest";
import { redirectToLogin } from "./redirectToLogin";
import { safeRedirect } from "./safeRedirect";

const target = (href: string) =>
  (redirectToLogin({ href }).options as { search: { redirect?: string } })
    .search.redirect;

describe("redirectToLogin", () => {
  it("carries the deep link through login, query and hash included", () => {
    const href = "/library/1?tab=files#top";
    expect(safeRedirect(target(href))).toBe(href);
  });

  it("adds no parameter for the home page", () => {
    expect(target("/")).toBeUndefined();
  });

  it("cannot send the visitor to another origin after login", () => {
    for (const href of ["//evil.example", "/.//evil.example"]) {
      expect(safeRedirect(target(href))).toBe("/");
    }
  });
});

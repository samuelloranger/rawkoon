import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { Route as DownloadsRoute } from "@/pages/settings/downloads/index";
import { Route as ImportsRoute } from "@/pages/settings/imports/index";

type RedirectOptions = { to?: string; search?: Record<string, unknown> };

function beforeLoadOf(route: { options: { beforeLoad?: unknown } }) {
  const beforeLoad = route.options.beforeLoad as (ctx: {
    location: { href: string };
    search: Record<string, unknown>;
  }) => Promise<unknown>;
  return beforeLoad;
}

describe("settings import routes", () => {
  it("accepts the legacy imports views on Downloads for redirecting", () => {
    const validate = DownloadsRoute.options.validateSearch as (
      search: Record<string, unknown>,
    ) => { view?: string };
    expect(validate({ view: "arr" })).toEqual({ view: "arr" });
    expect(validate({ view: "seerr" })).toEqual({ view: "seerr" });
    expect(validate({ view: "history" })).toEqual({ view: "history" });
    expect(validate({ view: "nope" })).toEqual({ view: undefined });
  });

  it.each([
    ["arr", undefined],
    ["seerr", "seerr"],
  ])(
    "redirects /settings/downloads?view=%s to Settings → Imports",
    async (view, redirectedView) => {
      let thrown: unknown;
      try {
        await beforeLoadOf(DownloadsRoute)({
          location: { href: `/settings/downloads?view=${view}` },
          search: { view },
        });
      } catch (error) {
        thrown = error;
      }
      expect(isRedirect(thrown)).toBe(true);
      const options = (thrown as Response & { options: RedirectOptions })
        .options;
      expect(options.to).toBe("/settings/imports");
      expect(options.search).toEqual(
        redirectedView ? { view: redirectedView } : { view: undefined },
      );
    },
  );

  it("validates the Imports page view", () => {
    const validate = ImportsRoute.options.validateSearch as (
      search: Record<string, unknown>,
    ) => { view?: string };
    expect(validate({ view: "arr" })).toEqual({ view: "arr" });
    expect(validate({ view: "seerr" })).toEqual({ view: "seerr" });
    expect(validate({ view: "nope" })).toEqual({ view: undefined });
  });
});

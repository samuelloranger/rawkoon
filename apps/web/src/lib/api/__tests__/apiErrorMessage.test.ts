import { describe, expect, it } from "vitest";
import {
  HttpError,
  apiErrorMessage,
  isTmdbNotConfiguredError,
} from "@/lib/api/httpClient";

describe("apiErrorMessage", () => {
  it("prefers the server's error string", () => {
    const err = new HttpError("x", 400, undefined, { error: "Bad URL" });
    expect(apiErrorMessage(err, "fallback")).toBe("Bad URL");
  });

  it("surfaces the message field when no error field is present", () => {
    const err = new HttpError("x", 400, undefined, {
      message: "Name is required",
    });
    expect(apiErrorMessage(err, "fallback")).toBe("Name is required");
  });

  it("keeps error priority over message", () => {
    const err = new HttpError("x", 400, undefined, {
      error: "Bad URL",
      message: "less specific",
    });
    expect(apiErrorMessage(err, "fallback")).toBe("Bad URL");
  });

  it("falls back when the message field is not a string", () => {
    const err = new HttpError("x", 400, undefined, { message: 42 });
    expect(apiErrorMessage(err, "fallback")).toBe("fallback");
  });

  it("falls back when the error carries no API message", () => {
    expect(apiErrorMessage(new HttpError("x", 500), "fallback")).toBe(
      "fallback",
    );
    expect(apiErrorMessage(new Error("x"), "fallback")).toBe("fallback");
  });
});

describe("isTmdbNotConfiguredError", () => {
  it("matches the API's tmdb_not_configured code", () => {
    const err = new HttpError("TMDB is not configured", 400, undefined, {
      error: "TMDB is not configured",
      code: "tmdb_not_configured",
    });
    expect(isTmdbNotConfiguredError(err)).toBe(true);
  });

  it("matches the 400 message when no code is present", () => {
    expect(
      isTmdbNotConfiguredError(new HttpError("TMDB is not configured", 400)),
    ).toBe(true);
    expect(
      isTmdbNotConfiguredError({
        status: 400,
        message: "TMDB is not configured",
      }),
    ).toBe(true);
  });

  it("does not match other failures", () => {
    const err = new HttpError("TMDB discover request failed", 502, undefined, {
      error: "TMDB discover request failed",
    });
    expect(isTmdbNotConfiguredError(err)).toBe(false);
    expect(isTmdbNotConfiguredError(new HttpError("x", 500))).toBe(false);
    expect(isTmdbNotConfiguredError(new Error("network"))).toBe(false);
    expect(isTmdbNotConfiguredError(null)).toBe(false);
    expect(isTmdbNotConfiguredError(undefined)).toBe(false);
  });
});

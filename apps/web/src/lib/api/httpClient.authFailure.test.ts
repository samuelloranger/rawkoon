import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "./httpClient";

const answer = (status: number) =>
  vi.stubGlobal("fetch", async () => new Response("{}", { status }));
afterEach(() => vi.unstubAllGlobals());

describe("cookie client on a refused request", () => {
  it.each([
    [401, 1],
    [403, 0],
  ])("calls onAuthFailure for %i: %i time(s)", async (status, calls) => {
    answer(status);
    const onAuthFailure = vi.fn();
    const client = createHttpClient({ authMode: "cookie", onAuthFailure });
    await expect(client.get("/api/library")).rejects.toMatchObject({ status });
    expect(onAuthFailure).toHaveBeenCalledTimes(calls);
  });
});

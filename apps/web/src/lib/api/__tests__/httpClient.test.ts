import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient, HttpError } from "@/lib/api/httpClient";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createHttpClient error messages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("surfaces the server's message field when no error field is present", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(400, { message: "Name is required" })),
    );
    const client = createHttpClient({ authMode: "cookie" });
    await expect(client.post("/api/auth/sign-up/email", {})).rejects.toThrow(
      "Name is required",
    );
  });

  it("prefers the error field over the message field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(400, { error: "Bad URL", message: "less specific" }),
      ),
    );
    const client = createHttpClient({ authMode: "cookie" });
    await expect(client.get("/api/x")).rejects.toThrow("Bad URL");
  });

  it("falls back to the generic status message when the body has neither field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(400, { code: "SOMETHING" })),
    );
    const client = createHttpClient({ authMode: "cookie" });
    const err = await client.get("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).message).toBe("HTTP error! status: 400");
  });
});

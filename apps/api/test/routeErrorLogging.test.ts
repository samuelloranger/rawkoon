import { describe, expect, it, spyOn } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";
import { loggedServerError } from "@rawkoon/api/errors";

const routes = join(import.meta.dir, "../src/routes");

/** The text of the block opened just before `start`. */
function blockAt(source: string, start: number): string {
  let depth = 1;
  let end = start;
  while (depth > 0 && end < source.length) {
    if (source[end] === "{") depth++;
    if (source[end] === "}") depth--;
    end++;
  }
  return source.slice(start, end);
}

describe("route error logging", () => {
  it("logs the cause and answers with the message only", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const cause = new Error("connection refused");

    const res = loggedServerError("Failed to list things", cause);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to list things" });
    expect(log.mock.calls[0]?.[0]).toBe("[route] Failed to list things");
    expect(log.mock.calls[0]?.[1]).toContain("connection refused");
    log.mockRestore();
  });

  it("keeps API keys in a failed request's URL out of the log", () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const cause = Object.assign(new Error("Unable to connect"), {
      path: "https://example.test/x?api_key=s3cret&page=2&apikey=s3cret",
      url: "https://example.test/y?key=s3cret&token=s3cret&api-key=s3cret",
    });

    loggedServerError("Failed to search", cause);

    const logged = String(log.mock.calls[0]?.[1]);
    expect(logged).not.toContain("s3cret");
    expect(logged).toContain("page=2");
    log.mockRestore();
  });

  it("has no route that answers serverError from a catch block", async () => {
    const silent: string[] = [];
    for await (const file of new Glob("**/*.ts").scan(routes)) {
      if (file.endsWith(".test.ts")) continue;
      const source = await Bun.file(join(routes, file)).text();
      for (const match of source.matchAll(/catch\s*(\([^)]*\))?\s*\{/g)) {
        const body = blockAt(source, match.index + match[0].length);
        if (/\bserverError\(/.test(body) && !body.includes("console.")) {
          silent.push(file);
        }
      }
    }
    expect(silent).toEqual([]);
  });
});

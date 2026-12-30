import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { redactCredentials } from "@rawkoon/api/utils/redactLogs";

const SECRET_URL = "http://usr:s3cret@a.invalid/x?api_key=s3cret&page=2";

describe("redactCredentials", () => {
  it.each([
    "https://a.invalid/x?api_key=s3cret&page=2",
    "https://a.invalid/x?page=2&apikey=s3cret",
    "https://a.invalid/x?api-key=s3cret",
    "https://a.invalid/x?key=s3cret",
    "https://a.invalid/x?token=s3cret",
    "https://a.invalid/x?jackett_apikey=s3cret&passkey=s3cret",
    "https://user:s3cret@a.invalid/x",
    "redis://:s3cret@a.invalid:6379/0",
    "https://api.telegram.org/bot123:s3cret/sendMessage",
    "https://discord.com/api/webhooks/123/s3cret",
    "https://hooks.slack.com/services/s3cret/s3cret",
  ])("removes the credential from %s", (url) => {
    const clean = redactCredentials(`failed: "${url}"`);
    expect(clean).not.toContain("s3cret");
    expect(clean).toContain("[redacted]");
  });

  // What Bun prints for a URL or search params held by something else.
  it.each([
    ["a URL in an object", () => ({ url: new URL(SECRET_URL) })],
    ["a URL in an array", () => [new URL(SECRET_URL)]],
    [
      "a URL on an error",
      () => Object.assign(new Error("x"), { url: new URL(SECRET_URL) }),
    ],
    [
      "a token-only userinfo",
      () => ({ url: new URL("http://s3cret@a.invalid/") }),
    ],
    ["search params", () => new URLSearchParams("api_key=s3cret&token=s3cret")],
    [
      "nested search params",
      () => ({ params: new URLSearchParams("apikey=s3cret") }),
    ],
  ])("removes the credential from the printout of %s", (_name, value) => {
    const clean = redactCredentials(Bun.inspect(value()));
    expect(clean).not.toContain("s3cret");
    expect(clean).toContain("[redacted]");
  });

  it("keeps escaped quotes around a redacted value", () => {
    const json = JSON.stringify({
      sent: 'GET "https://a.invalid/x?key=s3cret"',
    });
    expect(JSON.parse(redactCredentials(json))).toEqual({
      sent: 'GET "https://a.invalid/x?key=[redacted]"',
    });
  });

  it("leaves a URL without credentials alone", () => {
    const text =
      'GET https://a.invalid/x?query=keys&page=2 by someone@a.invalid "mailto:a@a.invalid"';
    expect(redactCredentials(text)).toBe(text);
  });
});

// A fresh process: the console wrapper has to be in place without the test asking.
describe("process logs", () => {
  it("never print a key from a failed request's URL", () => {
    // Bun quotes source lines above an error: words asserted on are upper-cased at run time.
    const script = `
      await import("@rawkoon/api/db/kysely");
      const { honoOnError } = await import("@rawkoon/api/honoEnv");
      const { loggedServerError } = await import("@rawkoon/api/errors");
      const error = await fetch("http://127.0.0.1:1/x?api_key=s3cret").catch((e) => e);
      honoOnError(error, {});
      loggedServerError("Failed to search", error);
      console.warn("[provider] failed:", error);
      console.log("calling", new URL("http://user:s3cret@127.0.0.1:1/"));
      console.log([{ url: new URL("http://user:s3cret@127.0.0.1:1/?api_key=s3cret") }]);
      console.log(new URL("http://a.invalid/"), { a: { b: { c: { auth: "deepvalue".toUpperCase() } } } });
      const cause = new Error("middle cause".toUpperCase(), { cause: new Error("low cause".toUpperCase()) });
      console.error(new Error("top", { cause: Object.assign(cause, { path: "http://a.invalid/?key=s3cret" }) }));
    `;
    const run = Bun.spawnSync({
      cmd: [process.execPath, "-e", script],
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        NODE_ENV: "test",
        SECRET_KEY: "test-secret-key-that-is-long-enough-000",
      },
    });
    const output = run.stdout.toString() + run.stderr.toString();

    expect(run.exitCode).toBe(0);
    expect(output).toContain("[unhandled]");
    expect(output).toContain("[route] Failed to search");
    expect(output).toContain("api_key=[redacted]");
    expect(output).not.toContain("s3cret");
    // Same depth as console: nothing that used to be folded gets printed.
    expect(output).not.toContain("DEEPVALUE");
    expect(output).toContain("MIDDLE CAUSE");
    expect(output).toContain("LOW CAUSE");
  });
});

import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { NoResultError } from "kysely";
import { z } from "zod";
import { honoOnError } from "@rawkoon/api/honoEnv";
import { jsonV } from "@rawkoon/api/middleware/validate";

const app = new Hono()
  .post("/v", jsonV(z.object({ tmdb_id: z.number(), n: z.string() })), (c) =>
    c.json({ ok: true }),
  )
  .get("/boom", () => {
    throw new Error("secret");
  })
  .get("/teapot", () => {
    throw new HTTPException(418, { message: "short and stout" });
  })
  .get("/limit", () => {
    throw new HTTPException(413, {
      res: Response.json({ error: "Too large" }, { status: 413 }),
    });
  })
  .get("/p2025", () => {
    throw Object.assign(new Error("not found"), { code: "P2025" });
  })
  .get("/no-row", () => {
    throw new NoResultError({} as never);
  })
  .onError(honoOnError);

type Body = { error: string; issues: { path: string; message: string }[] };

const post = (body: string) =>
  app.request("/v", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

describe("honoOnError", () => {
  test("malformed JSON is a 400 with a JSON body", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
    expect(typeof ((await res.json()) as Body).error).toBe("string");
  });

  test("validation names the field and lists every issue", async () => {
    const res = await post(JSON.stringify({ tmdb_id: "x" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as Body;
    expect(body.error).toBe(body.issues[0].message);
    expect(body.issues.map((i) => i.path)).toEqual(["tmdb_id", "n"]);
  });

  test("an HTTPException with only a prepared response returns that response", async () => {
    const res = await app.request("/limit");
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Too large" });
  });

  test("HTTPException keeps its status and message", async () => {
    const res = await app.request("/teapot");
    expect(res.status).toBe(418);
    expect(await res.json()).toEqual({ error: "short and stout" });
  });

  test("Prisma P2025 maps to 404", async () => {
    const res = await app.request("/p2025");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  test("a missing Kysely row maps to 404", async () => {
    expect((await app.request("/no-row")).status).toBe(404);
  });

  test("other throws stay a neutral 500", async () => {
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
  });
});

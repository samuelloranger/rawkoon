import { describe, expect, it, beforeAll } from "bun:test";
import { app } from "../src/index";
import { db } from "../src/db/client";
import { hashPassword } from "../src/utils/password";

const hasDb = !!process.env.DATABASE_URL;

describe("Dashboard API", () => {
  const testEmail = "stats-test@example.com";
  const testPassword = "Password123!";
  let cookies = "";

  beforeAll(async () => {
    if (!hasDb) return;
    const existing = await db.orm.public.User.where({
      email: testEmail,
    }).first();

    if (!existing) {
      const pwdHash = await hashPassword(testPassword);
      await db.orm.public.User.create({
        email: testEmail,
        passwordHash: pwdHash,
        firstName: "Stats",
        lastName: "Test",
        isAdmin: false,
        createdAt: new Date(),
      });
    }

    const response = await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: testEmail, password: testPassword }),
      }),
    );
    cookies = response.headers.get("set-cookie") || "";
  });

  it("should return stats when authenticated", async () => {
    if (!hasDb) return;
    const response = await app.fetch(
      new Request("http://localhost/api/dashboard/stats", {
        headers: { Cookie: cookies },
      }),
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as any;
    expect(json.stats).toBeDefined();
    expect(Array.isArray(json.activities)).toBe(true);
  });

  it("should return 401 when unauthenticated", async () => {
    if (!hasDb) return;
    const response = await app.fetch(
      new Request("http://localhost/api/dashboard/stats"),
    );
    expect(response.status).toBe(401);
  });
});

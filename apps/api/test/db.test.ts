import { describe, expect, it } from "bun:test";
import { db } from "../src/db/client";

const hasDb = !!process.env.DATABASE_URL;

describe("Database Connection", () => {
  it("can query users table", async () => {
    if (!hasDb) return;
    const count = await (
      await db.orm.public.User.aggregate((a) => ({ n: a.count() }))
    ).n;
    console.log("User count:", count);
    expect(count).toBeGreaterThanOrEqual(0);
  });
});

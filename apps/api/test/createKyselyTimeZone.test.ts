import { afterAll, describe, expect, test } from "bun:test";
import { sql } from "kysely";
import { createKysely } from "@rawkoon/api/db/createKysely";

const url = process.env.DATABASE_URL;

/** The same database, opened by a server that runs in another time zone. */
function localTimeUrl(base: string) {
  const local = new URL(base);
  local.searchParams.set("options", "-c TimeZone=America/Toronto");
  return local.toString();
}

describe.skipIf(!url)("createKysely time zone", () => {
  const db = createKysely(url ? localTimeUrl(url) : undefined);
  afterAll(() => db.destroy());

  test("now() written to a timestamp column is UTC", async () => {
    const { rows } = await sql<{
      zone: string;
      stored: Date;
    }>`select current_setting('TimeZone') as zone, now()::timestamp as stored`.execute(
      db,
    );
    expect(rows[0]?.zone).toBe("UTC");
    expect(
      Math.abs((rows[0]?.stored.getTime() ?? 0) - Date.now()),
    ).toBeLessThan(60_000);
  });
});

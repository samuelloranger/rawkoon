/**
 * Only a real Postgres evaluates the in-flight guard. Skips without a
 * DATABASE_URL, matching the other integration-mode suites here.
 */
import { afterAll, describe, expect, it, mock } from "bun:test";
import { createKysely } from "../src/db/createKysely";

const hasDb = !!process.env.DATABASE_URL;

// test/preload.ts fakes the shared client, so a real connection is built here.
const db = createKysely(process.env.DATABASE_URL);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
const { endUpgradeIfIdle } = await import(
  "../src/services/library/endUpgradeIfIdle"
);

const TMDB_BASE = 992_000_000;
const tmdbIds: number[] = [];

async function upgradingMovie(download: "in flight" | "failed") {
  const tmdbId = TMDB_BASE + tmdbIds.length;
  tmdbIds.push(tmdbId);
  const { id } = await db
    .insertInto("libraryMedia")
    .values({
      tmdbId,
      type: "movie",
      title: "Fixture",
      listTitle: "Fixture",
      status: "upgrading",
      updatedAt: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("downloadHistory")
    .values({
      mediaId: id,
      releaseTitle: "Fixture",
      failed: download === "failed",
    })
    .execute();
  return id;
}

const statusOf = async (id: number) =>
  (
    await db
      .selectFrom("libraryMedia")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).status;

describe.skipIf(!hasDb)("endUpgradeIfIdle", () => {
  afterAll(async () => {
    await db
      .deleteFrom("libraryMedia")
      .where("tmdbId", "in", tmdbIds)
      .execute();
    await db.destroy();
  });

  it("leaves the upgrade running while a download is in flight", async () => {
    const id = await upgradingMovie("in flight");
    await endUpgradeIfIdle({ mediaId: id });
    expect(await statusOf(id)).toBe("upgrading");
  });

  it("returns to downloaded once nothing is in flight", async () => {
    const id = await upgradingMovie("failed");
    await endUpgradeIfIdle({ mediaId: id });
    expect(await statusOf(id)).toBe("downloaded");
  });
});

import { describe, expect, it, mock } from "bun:test";
import { fakeTables } from "./mocks/kysely";

let rows: Array<{ media_id: number | null; release_title: string }> = [];
let lastWhere: Record<string, unknown> = {};
let lastSql = "";
let postProcessing = true;
const { db } = fakeTables({
  "select media_settings": () => ({
    post_processing_enabled: postProcessing,
  }),
  "select download_history": (q) => {
    lastWhere = q.where;
    lastSql = q.sql;
    return rows;
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { activeShowGrabCover } = await import(
  "@rawkoon/api/services/activeShowGrab"
);

describe("activeShowGrabCover", () => {
  it("keeps a completed row in force until its import reports", async () => {
    rows = [];
    await activeShowGrabCover(1);
    expect(lastWhere).toMatchObject({
      "episode_id is": null,
      "season is": null,
      failed: false,
      "completed_at is": null,
      "post_process_destination_path is": null,
      "post_process_skip_reason is": null,
      "post_process_error is": null,
    });
    // Completed, but no destination, skip reason or error yet: still importing.
    expect(lastWhere["completed_at >="]).toBeInstanceOf(Date);
    // A failed row never counts, and the import checks bind to the grace window only.
    expect(lastSql.replaceAll('"download_history".', "")).toMatch(
      /"failed" = \$\d+ and \("completed_at" is null or \("completed_at" >= \$\d+ and "post_process_destination_path" is null and "post_process_skip_reason" is null and "post_process_error" is null\)\)/,
    );
  });

  it("is null without a row, whole-show for a label, ranged for a span", async () => {
    rows = [];
    expect(await activeShowGrabCover(1)).toBeNull();

    rows = [{ media_id: 1, release_title: "Show.Integrale.MULTi.1080p" }];
    expect((await activeShowGrabCover(1))?.(9)).toBe(true);

    rows = [{ media_id: 1, release_title: "Show.S01-S03.COMPLETE.1080p" }];
    const cover = await activeShowGrabCover(1);
    expect([cover?.(1), cover?.(3), cover?.(5)]).toEqual([true, true, false]);
  });

  it("has no import grace when post-processing is disabled", async () => {
    postProcessing = false;
    rows = [];
    await activeShowGrabCover(1);
    // Only the never-completed branch is left: no grace window, no import checks.
    expect(lastWhere["completed_at is"]).toBeNull();
    expect(lastWhere["completed_at >="]).toBeUndefined();
    expect(lastWhere["post_process_error is"]).toBeUndefined();
    postProcessing = true;
  });
});

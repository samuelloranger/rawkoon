import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeTables, type FakeQuery } from "../../../test/mocks/kysely";

const inserted: FakeQuery[] = [];
const deleted: FakeQuery[] = [];
let selectRows: Record<string, unknown>[] = [];

const { db } = fakeTables({
  "insert rss_runs": (q) => {
    inserted.push(q);
    return { id: 1 };
  },
  "delete rss_runs": (q) => {
    deleted.push(q);
    return [];
  },
  "select rss_runs": () => selectRows,
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { getLastRssRun, getRssRunHistory, saveRssRunResult } = await import(
  "./rssRunStatus"
);

const run = {
  status: "success" as const,
  started_at: "2026-06-16T00:00:00.000Z",
  completed_at: "2026-06-16T00:01:00.000Z",
  releases_found: 4,
  releases_grabbed: 2,
  releases_grabbed_by_ai: 1,
  indexers: [{ name: "Indexer", releases_found: 4 }],
  error: null,
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    status: "success",
    startedAt: new Date(run.started_at),
    completedAt: new Date(run.completed_at),
    error: null,
    releasesFound: run.releases_found,
    releasesGrabbed: run.releases_grabbed,
    releasesGrabbedByAi: run.releases_grabbed_by_ai,
    indexers: run.indexers,
    ...overrides,
  };
}

describe("rss run history", () => {
  beforeEach(() => {
    inserted.length = 0;
    deleted.length = 0;
    selectRows = [];
  });

  it("inserts a run and prunes beyond the 10-entry history", async () => {
    await saveRssRunResult(run);

    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.sql).toContain('insert into "rss_runs"');
    const params = inserted[0]!.parameters;
    expect(params[0]).toBe("success");
    const startedAt = params[1];
    expect(startedAt instanceof Date && startedAt.toISOString()).toBe(
      run.started_at,
    );
    expect(params.slice(3)).toEqual([
      null,
      run.releases_found,
      run.releases_grabbed,
      run.releases_grabbed_by_ai,
      JSON.stringify(run.indexers),
    ]);

    expect(deleted).toHaveLength(1);
    expect(deleted[0]!.sql).toContain('delete from "rss_runs"');
    expect(deleted[0]!.parameters).toEqual([10]);
  });

  it("maps the latest row to the shared response shape", async () => {
    selectRows = [row({ status: "error", error: "boom" })];

    expect(await getLastRssRun()).toEqual({
      status: "error",
      started_at: run.started_at,
      completed_at: run.completed_at,
      error: "boom",
      releases_found: run.releases_found,
      releases_grabbed: run.releases_grabbed,
      releases_grabbed_by_ai: run.releases_grabbed_by_ai,
      indexers: run.indexers,
    });
  });

  it("returns null when no run has been recorded", async () => {
    expect(await getLastRssRun()).toBeNull();
  });

  it("maps history rows in order", async () => {
    selectRows = [
      row(),
      row({ id: 2, status: "error", error: "boom", releasesFound: 0 }),
    ];

    expect(await getRssRunHistory()).toEqual([
      run,
      {
        ...run,
        status: "error",
        error: "boom",
        releases_found: 0,
      },
    ]);
  });
});

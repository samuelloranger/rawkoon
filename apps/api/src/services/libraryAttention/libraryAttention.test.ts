import { describe, expect, it, beforeEach, mock } from "bun:test";
import { prismaMock, clearPrismaMocks } from "../../../test/mocks/prisma";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

// Reads are routed by the WHERE they carry: the candidate sources differ by
// status, the validation read is the only one with `id in`.
let skippedMovies: object[] = [];
let stalledMovies: object[] = [];
let failedDownloads: object[] = [];
/** Successive results of the open-alert reads: the existing set, then the re-fetch. */
let openAlertReads: object[][] = [];
let validationMedia: object[] = [];
const inserts: Record<string, unknown>[] = [];
const updates: FakeQuery[] = [];

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_media": (q: FakeQuery) => {
      if (q.where["id in"]) return validationMedia;
      return q.where.status === "skipped" ? skippedMovies : stalledMovies;
    },
    "select download_history": (q: FakeQuery) =>
      q.where.failed === true ? failedDownloads : [],
    "select library_episodes": () => [],
    "select library_attention_alerts": (q: FakeQuery) =>
      "media_id" in q.where ? [] : (openAlertReads.shift() ?? []),
    "insert library_attention_alerts": (q: FakeQuery) => {
      inserts.push(q.values);
      return [];
    },
    "update library_attention_alerts": (q: FakeQuery) => {
      updates.push(q);
      return { id: 0 };
    },
  }).db,
}));
mock.module("@rawkoon/api/db", () => ({ prisma: prismaMock }));

const importTypes = async () =>
  await import("@rawkoon/api/services/libraryAttention/libraryAttentionTypes");
const importCandidatesSeason = async () =>
  await import(
    "@rawkoon/api/services/libraryAttention/libraryAttentionCandidatesSeason"
  );
const importSync = async () =>
  await import("@rawkoon/api/services/libraryAttention/libraryAttentionSync");

describe("attentionKindPriority", () => {
  it("ranks download_failed above auto_grab_stalled", async () => {
    const { attentionKindPriority } = await importTypes();
    expect(attentionKindPriority("download_failed")).toBeLessThan(
      attentionKindPriority("auto_grab_stalled"),
    );
  });
  it("ranks post_process_error above grab_skipped", async () => {
    const { attentionKindPriority } = await importTypes();
    expect(attentionKindPriority("post_process_error")).toBeLessThan(
      attentionKindPriority("grab_skipped"),
    );
  });
});

describe("inferSeasonFromReleaseTitle", () => {
  it("parses S02 from dotted release name", async () => {
    const { inferSeasonFromReleaseTitle } = await importCandidatesSeason();
    expect(inferSeasonFromReleaseTitle("Some.Show.S02E05.1080p")).toBe(2);
  });
  it("parses season word form", async () => {
    const { inferSeasonFromReleaseTitle } = await importCandidatesSeason();
    expect(inferSeasonFromReleaseTitle("Some Show Season 3 WEB")).toBe(3);
  });
  it("returns null when absent", async () => {
    const { inferSeasonFromReleaseTitle } = await importCandidatesSeason();
    expect(inferSeasonFromReleaseTitle("Movie.Name.2024.1080p")).toBeNull();
  });
});

describe("syncLibraryAttentionAlerts state machine", () => {
  beforeEach(() => {
    clearPrismaMocks();
    skippedMovies = [];
    stalledMovies = [];
    failedDownloads = [];
    openAlertReads = [];
    validationMedia = [];
    inserts.length = 0;
    updates.length = 0;
  });

  it("creates a new alert when none exists for the candidate", async () => {
    skippedMovies = [
      {
        id: 7,
        title: "Skipped Movie",
        type: "movie",
        searchAttempts: 3,
        status: "skipped",
      },
    ];

    const { syncLibraryAttentionAlerts } = await importSync();
    const r = await syncLibraryAttentionAlerts();

    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ media_id: 7, kind: "grab_skipped" });
    expect(r.created).toBe(1);
    expect(r.updated).toBe(0);
  });

  it("updates an existing open alert instead of creating a duplicate", async () => {
    skippedMovies = [
      {
        id: 7,
        title: "Skipped Movie",
        type: "movie",
        searchAttempts: 3,
        status: "skipped",
      },
    ];
    // Existing open alerts: alert 42 matches the candidate key. The re-fetch is empty.
    openAlertReads = [
      [
        {
          id: 42,
          kind: "grab_skipped",
          scopeType: "movie",
          mediaId: 7,
          episodeId: null,
          season: null,
          downloadHistoryId: null,
        },
      ],
      [],
    ];
    // buildValidationContext — media still skipped, so alert stays open
    validationMedia = [
      {
        id: 7,
        status: "skipped",
        type: "movie",
        monitored: true,
        searchAttempts: 3,
        fileCount: 0,
      },
    ];

    const { syncLibraryAttentionAlerts } = await importSync();
    const r = await syncLibraryAttentionAlerts();

    expect(inserts).toHaveLength(0);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.where).toEqual({ id: 42 });
    expect(r.created).toBe(0);
    expect(r.updated).toBe(1);
    expect(r.resolved).toBe(0);
  });

  it("auto-resolves an open alert whose underlying condition is no longer true", async () => {
    const openAlert = {
      id: 99,
      kind: "grab_skipped",
      scopeType: "movie",
      mediaId: 7,
      episodeId: null,
      season: null,
      downloadHistoryId: null,
    };
    // Existing set, then the re-fetch after the upsert loop (currentOpenAlerts).
    openAlertReads = [[openAlert], [openAlert]];
    // Validation: media status is now "wanted", not "skipped", so the alert is invalid.
    validationMedia = [
      {
        id: 7,
        status: "wanted",
        type: "movie",
        monitored: true,
        searchAttempts: 3,
        fileCount: 0,
      },
    ];

    const { syncLibraryAttentionAlerts } = await importSync();
    const r = await syncLibraryAttentionAlerts();

    const resolve = updates.find((q) => q.where["id in"] !== undefined);
    expect(resolve?.where).toEqual({ "id in": [99] });
    expect(resolve?.values).toMatchObject({ status: "resolved_auto" });
    expect(r.resolved).toBe(1);
  });

  it("skips show-level DH whose release title has no parseable season", async () => {
    failedDownloads = [
      {
        id: 1,
        media_id: 5,
        episode_id: null,
        release_title: "Some Pack Without Season",
        grabbed_at: new Date(),
        fail_reason: "x",
        post_process_error: null,
        failed: true,
        completed_at: null,
        m_id: 5,
        m_title: "Show",
        m_type: "show",
        m_status: "wanted",
        e_id: null,
        e_season: null,
        e_episode: null,
        e_status: null,
        em_id: null,
        em_title: null,
        em_type: null,
        em_status: null,
      },
    ];

    const { syncLibraryAttentionAlerts } = await importSync();
    const r = await syncLibraryAttentionAlerts();

    expect(inserts).toHaveLength(0);
    expect(r.created).toBe(0);
  });

  it("includes capped (>= MAX_CRON_GRAB_ATTEMPTS) items as auto_grab_stalled", async () => {
    stalledMovies = [
      {
        id: 9,
        title: "Stuck Movie",
        type: "movie",
        searchAttempts: 30,
        status: "wanted",
      },
    ];

    const { syncLibraryAttentionAlerts } = await importSync();
    const r = await syncLibraryAttentionAlerts();

    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      kind: "auto_grab_stalled",
      media_id: 9,
    });
    expect(r.created).toBe(1);
  });
});

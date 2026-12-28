import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

// The alert table is read in call order: each SELECT takes the next answer
// from `alertReads`, and every SELECT and write is recorded for the assertions.
let profile: { title: string; preferredLanguages: string[] } | null = null;
let episodeSeason: number | null = null;
let mediaFiles: { episodeId: number; audioTracks: unknown }[] = [];
let alertReads: object[][] = [];
const alertSelects: FakeQuery[] = [];
const alertUpdates: FakeQuery[] = [];
const alertInserts: FakeQuery[] = [];
let mediaSelects = 0;
let mediaFileSelects = 0;

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_media": () => {
      mediaSelects++;
      return profile ? { ...profile } : undefined;
    },
    "select library_episodes": () =>
      episodeSeason == null ? undefined : { season: episodeSeason },
    "select media_files": () => {
      mediaFileSelects++;
      return mediaFiles;
    },
    "select library_attention_alerts": (q: FakeQuery) => {
      alertSelects.push(q);
      return alertReads.shift() ?? [];
    },
    "update library_attention_alerts": (q: FakeQuery) => {
      alertUpdates.push(q);
      return { id: 0 };
    },
    "insert library_attention_alerts": (q: FakeQuery) => {
      alertInserts.push(q);
      return [];
    },
  }).db,
}));

/** The updates that were not by id: the bulk resolves. */
const bulkUpdates = () => alertUpdates.filter((q) => q.where.id === undefined);

const run = async (
  tracks: { language: string; title?: string | null }[] | null,
  episodeId: number | null = null,
) => {
  const { syncAudioLanguageAlert } = await import(
    "@rawkoon/api/services/libraryAttention/audioLanguageAlert"
  );
  await syncAudioLanguageAlert({
    mediaId: 7,
    episodeId,
    tracks: (tracks?.map((t, index) => ({
      index,
      title: null,
      codec: null,
      channels: null,
      channel_layout: null,
      bitrate_kbps: null,
      default: false,
      forced: false,
      language_name: t.language,
      ...t,
    })) ?? null) as never,
  });
};

const withProfile = (preferredLanguages: string[]) => {
  profile = { title: "Some Movie", preferredLanguages };
};

const resetState = () => {
  profile = null;
  episodeSeason = null;
  mediaFiles = [];
  alertReads = [];
  alertSelects.length = 0;
  alertUpdates.length = 0;
  alertInserts.length = 0;
  mediaSelects = 0;
  mediaFileSelects = 0;
};

describe("syncAudioLanguageAlert", () => {
  beforeEach(() => resetState());

  it("creates a mismatch alert naming title, file and preferred languages", async () => {
    withProfile(["VFF"]);
    await run([{ language: "eng" }]);
    expect(alertInserts).toHaveLength(1);
    const data = alertInserts[0]!.values;
    expect(data).toMatchObject({
      media_id: 7,
      scope_type: "movie",
      kind: "audio_language_mismatch",
      status: "open",
    });
    expect(data.detail).toBe(
      '"Some Movie": file audio is eng; profile prefers VFF.',
    );
  });

  it("raises the soft kind for France-French audio under a VFQ profile", async () => {
    withProfile(["VFQ"]);
    await run([{ language: "fre", title: "VFF" }], 3);
    expect(alertInserts).toHaveLength(1);
    expect(alertInserts[0]!.values).toMatchObject({
      scope_type: "episode",
      episode_id: 3,
      kind: "audio_language_warn",
    });
  });

  it("updates the open alert instead of duplicating it", async () => {
    withProfile(["VFF"]);
    alertReads = [[{ id: 42 }]];
    await run([{ language: "eng" }]);
    expect(alertInserts).toHaveLength(0);
    expect(alertUpdates).toHaveLength(1);
    expect(alertUpdates[0]!.where).toEqual({ id: 42 });
  });

  it("resolves an open alert when the new file passes", async () => {
    withProfile(["VFF"]);
    await run([{ language: "fre" }]);
    expect(alertInserts).toHaveLength(0);
    expect(bulkUpdates()).toHaveLength(1);
  });

  it("does nothing visible when the profile has no preferred languages", async () => {
    withProfile([]);
    await run([{ language: "eng" }]);
    expect(alertInserts).toHaveLength(0);
  });

  it("does not recreate an alert the user dismissed for the same detail", async () => {
    withProfile(["VFF"]);
    alertReads = [[], [{ id: 9 }]];
    await run([{ language: "eng" }]);
    expect(alertInserts).toHaveLength(0);
    expect(alertSelects[1]!.where).toMatchObject({
      status: "dismissed",
      kind: "audio_language_mismatch",
    });
  });

  it("resolves open alerts when media info is unavailable", async () => {
    await run(null);
    expect(bulkUpdates()).toHaveLength(1);
    expect(alertInserts).toHaveLength(0);
    expect(mediaSelects).toBe(0);
  });
});

describe("syncSeasonAudioLanguageAlert", () => {
  beforeEach(() => resetState());

  const track = (language: string) => [
    { index: 0, language, language_name: language, title: null },
  ];
  const seed = (files: { episodeId: number; language: string }[]) => {
    withProfile(["VFF"]);
    mediaFiles = files.map((f) => ({
      episodeId: f.episodeId,
      audioTracks: track(f.language),
    }));
  };
  const sync = async () => {
    const { syncSeasonAudioLanguageAlert } = await import(
      "@rawkoon/api/services/libraryAttention/audioLanguageAlert"
    );
    await syncSeasonAudioLanguageAlert({ mediaId: 7, season: 2 });
  };

  it("raises one season alert counting the affected episodes", async () => {
    seed([
      { episodeId: 1, language: "eng" },
      { episodeId: 2, language: "eng" },
      { episodeId: 3, language: "fre" },
    ]);
    await sync();
    expect(alertInserts).toHaveLength(1);
    const data = alertInserts[0]!.values;
    expect(data).toMatchObject({
      media_id: 7,
      episode_id: null,
      season: 2,
      scope_type: "season_pack",
      kind: "audio_language_mismatch",
    });
    expect(data.detail).toBe(
      '"Some Movie" season 2: 2 of 3 episodes have audio that is eng; profile prefers VFF.',
    );
  });

  it("supersedes open per-episode alerts of the pack's episodes", async () => {
    seed([{ episodeId: 1, language: "eng" }]);
    await sync();
    expect(bulkUpdates()[0]!.where).toMatchObject({
      scope_type: "episode",
      "episode_id in": [1],
    });
  });

  it("resolves the season alert once every file passes", async () => {
    seed([{ episodeId: 1, language: "fre" }]);
    await sync();
    expect(alertInserts).toHaveLength(0);
    expect(bulkUpdates()[1]!.where).toMatchObject({
      scope_type: "season_pack",
      season: 2,
      status: "open",
    });
  });

  it("does not recreate a dismissed season alert with the same detail", async () => {
    seed([{ episodeId: 1, language: "eng" }]);
    alertReads = [[], [{ id: 9 }]];
    await sync();
    expect(alertInserts).toHaveLength(0);
  });
  it("keeps a dismissed season alert dismissed when the counts change", async () => {
    seed([
      { episodeId: 1, language: "eng" },
      { episodeId: 2, language: "eng" },
    ]);
    alertReads = [[], [{ id: 9 }]];
    await sync();
    expect(alertInserts).toHaveLength(0);
    const where = alertSelects[1]!.where;
    expect(where).toMatchObject({ status: "dismissed", season: 2 });
    expect(where).not.toHaveProperty("detail");
  });
});

describe("episode import under an open season alert", () => {
  beforeEach(() => resetState());

  it("recomputes the season alert and raises no episode alert", async () => {
    // episode lookup (episode path), then season sync's own lookups
    episodeSeason = 2;
    alertReads = [[{ id: 5 }]];
    withProfile(["VFF"]);
    mediaFiles = [
      {
        episodeId: 1,
        audioTracks: [{ index: 0, language: "eng", language_name: "eng" }],
      },
    ];
    await run([{ language: "fre" }], 1);
    const created = alertInserts.map((q) => q.values.scope_type);
    expect(created).not.toContain("episode");
    expect(mediaFileSelects).toBe(1);
  });
});

describe("season audio alert validity", () => {
  it("stays valid while any episode of the season has a file", async () => {
    const { alertStillValidFromContext } = await import(
      "@rawkoon/api/services/libraryAttention/libraryAttentionSyncValidation"
    );
    const alert = {
      kind: "audio_language_mismatch",
      scopeType: "season_pack",
      mediaId: 7,
      episodeId: null,
      season: 2,
      downloadHistoryId: null,
    };
    const ctx = (fileCount: number) =>
      ({
        seasonEpisodes: new Map([["7|2", [{ fileCount }, { fileCount: 0 }]]]),
      }) as never;
    expect(alertStillValidFromContext(alert, ctx(1))).toBe(true);
    expect(alertStillValidFromContext(alert, ctx(0))).toBe(false);
  });
});

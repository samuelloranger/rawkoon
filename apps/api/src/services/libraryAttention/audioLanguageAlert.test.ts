import { beforeEach, describe, expect, it, mock } from "bun:test";
import { prismaMock, clearPrismaMocks } from "../../../test/mocks/prisma";
import { forwardingDb } from "../../../test/mocks/prismaForward";
import type { FakeQuery } from "../../../test/mocks/prisma8";

mock.module("@rawkoon/api/db", () => ({ prisma: prismaMock }));
mock.module("@rawkoon/api/db/client", () => ({
  db: forwardingDb(
    ["LibraryAttentionAlert", "LibraryMedia", "LibraryEpisode", "MediaFile"],
    ["LibraryMedia", "LibraryEpisode"],
  ),
}));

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

const withProfile = (preferredLanguages: string[]) =>
  prismaMock.libraryMedia.findUnique.mockImplementationOnce(async () => ({
    title: "Some Movie",
    qualityProfile: { preferredLanguages },
  }));

describe("syncAudioLanguageAlert", () => {
  beforeEach(() => clearPrismaMocks());

  it("creates a mismatch alert naming title, file and preferred languages", async () => {
    withProfile(["VFF"]);
    await run([{ language: "eng" }]);
    const arg = prismaMock.libraryAttentionAlert.create.mock
      .calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      mediaId: 7,
      scopeType: "movie",
      kind: "audio_language_mismatch",
      status: "open",
    });
    expect(arg.detail).toBe(
      '"Some Movie": file audio is eng; profile prefers VFF.',
    );
  });

  it("raises the soft kind for France-French audio under a VFQ profile", async () => {
    withProfile(["VFQ"]);
    await run([{ language: "fre", title: "VFF" }], 3);
    const arg = prismaMock.libraryAttentionAlert.create.mock
      .calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      scopeType: "episode",
      episodeId: 3,
      kind: "audio_language_warn",
    });
  });

  it("updates the open alert instead of duplicating it", async () => {
    withProfile(["VFF"]);
    prismaMock.libraryAttentionAlert.findFirst.mockImplementationOnce(
      async () => ({ id: 42 }),
    );
    await run([{ language: "eng" }]);
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    expect(prismaMock.libraryAttentionAlert.update).toHaveBeenCalledTimes(1);
  });

  it("resolves an open alert when the new file passes", async () => {
    withProfile(["VFF"]);
    await run([{ language: "fre" }]);
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    expect(prismaMock.libraryAttentionAlert.updateMany).toHaveBeenCalledTimes(
      1,
    );
  });

  it("does nothing visible when the profile has no preferred languages", async () => {
    withProfile([]);
    await run([{ language: "eng" }]);
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
  });

  it("does not recreate an alert the user dismissed for the same detail", async () => {
    withProfile(["VFF"]);
    prismaMock.libraryAttentionAlert.findFirst
      .mockImplementationOnce(async () => null)
      .mockImplementationOnce(async () => ({ id: 9 }));
    await run([{ language: "eng" }]);
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    const query = prismaMock.libraryAttentionAlert.findFirst.mock
      .calls[1]![0] as FakeQuery;
    expect(query.eq).toMatchObject({
      status: "dismissed",
      kind: "audio_language_mismatch",
    });
  });

  it("resolves open alerts when media info is unavailable", async () => {
    await run(null);
    expect(prismaMock.libraryAttentionAlert.updateMany).toHaveBeenCalledTimes(
      1,
    );
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    expect(prismaMock.libraryMedia.findUnique).not.toHaveBeenCalled();
  });
});

describe("syncSeasonAudioLanguageAlert", () => {
  beforeEach(() => clearPrismaMocks());

  const track = (language: string) => [
    { index: 0, language, language_name: language, title: null },
  ];
  const seed = (files: { episodeId: number; language: string }[]) => {
    withProfile(["VFF"]);
    prismaMock.mediaFile.findMany.mockImplementationOnce(async () =>
      files.map((f) => ({
        episodeId: f.episodeId,
        audioTracks: track(f.language),
      })),
    );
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
    expect(prismaMock.libraryAttentionAlert.create).toHaveBeenCalledTimes(1);
    const arg = prismaMock.libraryAttentionAlert.create.mock
      .calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      mediaId: 7,
      episodeId: null,
      season: 2,
      scopeType: "season_pack",
      kind: "audio_language_mismatch",
    });
    expect(arg.detail).toBe(
      '"Some Movie" season 2: 2 of 3 episodes have audio that is eng; profile prefers VFF.',
    );
  });

  it("supersedes open per-episode alerts of the pack's episodes", async () => {
    seed([{ episodeId: 1, language: "eng" }]);
    await sync();
    const first = prismaMock.libraryAttentionAlert.updateMany.mock
      .calls[0]![0] as FakeQuery;
    expect(first.eq).toMatchObject({ scopeType: "episode" });
    const alert = {
      mediaId: 7,
      scopeType: "episode",
      status: "open",
      kind: "audio_language_mismatch",
    };
    expect(first.matches({ ...alert, episodeId: 1 })).toBe(true);
    expect(first.matches({ ...alert, episodeId: 2 })).toBe(false);
  });

  it("resolves the season alert once every file passes", async () => {
    seed([{ episodeId: 1, language: "fre" }]);
    await sync();
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    const resolve = prismaMock.libraryAttentionAlert.updateMany.mock
      .calls[1]![0] as FakeQuery;
    expect(resolve.eq).toMatchObject({
      scopeType: "season_pack",
      season: 2,
      status: "open",
    });
  });

  it("does not recreate a dismissed season alert with the same detail", async () => {
    seed([{ episodeId: 1, language: "eng" }]);
    prismaMock.libraryAttentionAlert.findFirst
      .mockImplementationOnce(async () => null)
      .mockImplementationOnce(async () => ({ id: 9 }));
    await sync();
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
  });
  it("keeps a dismissed season alert dismissed when the counts change", async () => {
    seed([
      { episodeId: 1, language: "eng" },
      { episodeId: 2, language: "eng" },
    ]);
    prismaMock.libraryAttentionAlert.findFirst
      .mockImplementationOnce(async () => null)
      .mockImplementationOnce(async () => ({ id: 9 }));
    await sync();
    expect(prismaMock.libraryAttentionAlert.create).not.toHaveBeenCalled();
    const query = prismaMock.libraryAttentionAlert.findFirst.mock
      .calls[1]![0] as FakeQuery;
    expect(query.eq).toMatchObject({ status: "dismissed", season: 2 });
    expect(query.eq).not.toHaveProperty("detail");
  });
});

describe("episode import under an open season alert", () => {
  beforeEach(() => clearPrismaMocks());

  it("recomputes the season alert and raises no episode alert", async () => {
    // episode lookup (episode path), then season sync's own lookups
    prismaMock.libraryEpisode.findUnique.mockImplementationOnce(async () => ({
      season: 2,
    }));
    prismaMock.libraryAttentionAlert.findFirst.mockImplementationOnce(
      async () => ({ id: 5 }),
    );
    withProfile(["VFF"]);
    prismaMock.mediaFile.findMany.mockImplementationOnce(async () => [
      {
        episodeId: 1,
        audioTracks: [{ index: 0, language: "eng", language_name: "eng" }],
      },
    ]);
    await run([{ language: "fre" }], 1);
    const created = prismaMock.libraryAttentionAlert.create.mock.calls.map(
      (c) => (c[0] as { scopeType: string }).scopeType,
    );
    expect(created).not.toContain("episode");
    expect(prismaMock.mediaFile.findMany).toHaveBeenCalledTimes(1);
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

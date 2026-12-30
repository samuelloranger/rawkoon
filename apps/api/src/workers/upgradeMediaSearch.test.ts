import { describe, it, expect, mock, beforeEach } from "bun:test";
import { type FakeQuery, fakeTables } from "../../test/mocks/kysely";

const findUniqueMedia = mock(async (_q: FakeQuery) => null as unknown);
const findUniqueEpisode = mock(async (_q: FakeQuery) => null as unknown);
const updateMedia = mock(async (_q: FakeQuery) => ({ id: 0 }));
const updateEpisode = mock(async (_q: FakeQuery) => ({ id: 0 }));

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_media": findUniqueMedia,
    "select library_episodes": findUniqueEpisode,
    "update library_media": updateMedia,
    "update library_episodes": updateEpisode,
  }).db,
}));

const searchAndGrabWithTitleFallbackMock = mock(async () => ({
  grabbed: true,
}));

mock.module("@rawkoon/api/services/mediaGrabber/mediaGrabberSearch", () => ({
  searchAndGrabWithTitleFallback: searchAndGrabWithTitleFallbackMock,
  searchAndGrab: mock(async () => ({ grabbed: false })),
}));

describe("upgradeMediaSearch", () => {
  beforeEach(() => {
    findUniqueMedia.mockClear();
    findUniqueEpisode.mockClear();
    updateMedia.mockClear();
    updateEpisode.mockClear();
    searchAndGrabWithTitleFallbackMock.mockClear();
  });

  it("returns early without calling search when media is not found", async () => {
    findUniqueMedia.mockImplementationOnce(async () => null);

    const { upgradeMediaSearch } = await import("./upgradeMediaSearch");
    await upgradeMediaSearch({ mediaId: 99 });

    expect(findUniqueMedia).toHaveBeenCalledTimes(1);
    expect(searchAndGrabWithTitleFallbackMock).not.toHaveBeenCalled();
    expect(updateMedia).not.toHaveBeenCalled();
    expect(updateEpisode).not.toHaveBeenCalled();
  });

  it("reverts libraryEpisode status to 'downloaded' when search returns grabbed:false and episodeId is provided", async () => {
    findUniqueMedia.mockImplementationOnce(async () => ({
      title: "Breaking Bad",
      searchTitle: null,
      originalTitle: null,
      type: "tv",
      qualityProfileId: 1,
    }));
    findUniqueEpisode.mockImplementationOnce(async () => ({
      season: 3,
      episode: 7,
    }));
    searchAndGrabWithTitleFallbackMock.mockImplementationOnce(async () => ({
      grabbed: false,
      reason: "no release found",
    }));

    const { upgradeMediaSearch } = await import("./upgradeMediaSearch");
    await upgradeMediaSearch({ mediaId: 1, episodeId: 42 });

    expect(searchAndGrabWithTitleFallbackMock).toHaveBeenCalledTimes(1);
    expect(updateEpisode).toHaveBeenCalledTimes(1);
    const [episodeUpdate] = updateEpisode.mock.calls.map(([q]) => q);
    expect(episodeUpdate?.where).toEqual({ id: 42, status: "upgrading" });
    expect(episodeUpdate?.values).toMatchObject({ status: "downloaded" });
    expect(updateMedia).not.toHaveBeenCalled();
  });

  it("reverts libraryMedia status to 'downloaded' when search returns grabbed:false and no episodeId", async () => {
    findUniqueMedia.mockImplementationOnce(async () => ({
      title: "Inception",
      searchTitle: null,
      originalTitle: null,
      type: "movie",
      qualityProfileId: 2,
    }));
    searchAndGrabWithTitleFallbackMock.mockImplementationOnce(async () => ({
      grabbed: false,
      reason: "no release found",
    }));

    const { upgradeMediaSearch } = await import("./upgradeMediaSearch");
    await upgradeMediaSearch({ mediaId: 7 });

    expect(searchAndGrabWithTitleFallbackMock).toHaveBeenCalledTimes(1);
    expect(updateMedia).toHaveBeenCalledTimes(1);
    const [mediaUpdate] = updateMedia.mock.calls.map(([q]) => q);
    expect(mediaUpdate?.where).toEqual({ id: 7, status: "upgrading" });
    expect(mediaUpdate?.values).toMatchObject({ status: "downloaded" });
    expect(updateEpisode).not.toHaveBeenCalled();
  });

  it("does not revert any status when search returns grabbed:true", async () => {
    findUniqueMedia.mockImplementationOnce(async () => ({
      title: "Dune",
      searchTitle: null,
      originalTitle: null,
      type: "movie",
      qualityProfileId: 3,
    }));
    searchAndGrabWithTitleFallbackMock.mockImplementationOnce(async () => ({
      grabbed: true,
    }));

    const { upgradeMediaSearch } = await import("./upgradeMediaSearch");
    await upgradeMediaSearch({ mediaId: 5 });

    expect(searchAndGrabWithTitleFallbackMock).toHaveBeenCalledTimes(1);
    expect(updateMedia).not.toHaveBeenCalled();
    expect(updateEpisode).not.toHaveBeenCalled();
  });

  it("leaves the status alone when a download is already active", async () => {
    findUniqueMedia.mockImplementationOnce(async () => ({
      title: "Arrival",
      searchTitle: null,
      originalTitle: null,
      type: "movie",
      qualityProfileId: 3,
    }));
    searchAndGrabWithTitleFallbackMock.mockImplementationOnce(async () => ({
      grabbed: false,
      reason: "already downloading",
      refusal: "already_active",
    }));

    const { upgradeMediaSearch } = await import("./upgradeMediaSearch");
    await upgradeMediaSearch({ mediaId: 6 });

    expect(updateMedia).not.toHaveBeenCalled();
    expect(updateEpisode).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

const updateMedia = mock((_q: FakeQuery): { id: number }[] => []);
const addJob = mock(async () => undefined);

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({ "update library_media": updateMedia }).db,
}));
mock.module("@rawkoon/api/services/queueService", () => ({
  addJob,
  QUEUE_NAMES: { SCHEDULED_TASKS: "scheduled-tasks" },
  SCHEDULED_JOB_NAMES: { UPGRADE_MEDIA_SEARCH: "upgrade-media-search" },
}));

const movie = { id: 3, type: "movie", qualityProfileId: 1 };

describe("enqueueAutoUpgrade for a movie", () => {
  beforeEach(() => {
    updateMedia.mockClear();
    addJob.mockClear();
  });

  it("queues no search when the movie is not downloaded", async () => {
    const { enqueueAutoUpgrade } = await import(
      "@rawkoon/api/services/library/libraryGrabQueries"
    );

    expect(await enqueueAutoUpgrade(movie)).toBeNull();
    expect(updateMedia.mock.calls[0]?.[0].where).toEqual({
      id: 3,
      status: "downloaded",
    });
    expect(addJob).not.toHaveBeenCalled();
  });

  it("queues one search for a downloaded movie", async () => {
    updateMedia.mockImplementationOnce(() => [{ id: 3 }]);
    const { enqueueAutoUpgrade } = await import(
      "@rawkoon/api/services/library/libraryGrabQueries"
    );

    expect(await enqueueAutoUpgrade(movie)).toBe(1);
    expect(addJob).toHaveBeenCalledTimes(1);
  });
});

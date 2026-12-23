import { beforeEach, describe, expect, it, mock } from "bun:test";
import { formatDateInTimezone } from "@rawkoon/api/utils";
import { fakeDb, type FakeQuery } from "../../test/mocks/prisma8";
import { dbModule } from "../../test/mocks/prisma";

// Calendar day in the display timezone, the same clock the worker uses.
const ymd = (offsetDays: number) => {
  const [y, m, d] = formatDateInTimezone(new Date()).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays))
    .toISOString()
    .slice(0, 10);
};

type Item = {
  id: number;
  userId: string;
  tmdbId: number;
  title: string;
  posterUrl: null;
  movieReleaseDate: string | null;
  releaseReminderSentFor: string | null;
  user: { id: string; locale: string };
};
let items: Item[] = [];
const itemUpdate = mock(async (_data: unknown, _q: FakeQuery) => ({}));
const fetchDetails = mock(
  async (..._a: unknown[]): Promise<{ release_date: string | null }> => ({
    release_date: null,
  }),
);

const { db } = fakeDb({
  WatchlistItem: { all: () => items, updateFirst: itemUpdate },
});
// Modules outside the converted queries still read prisma; unlisted models return empty results.
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/utils/medias/tmdbFetcherCore", () => ({
  loadTmdbConfig: async () => ({ api_key: "k" }),
}));
mock.module("@rawkoon/api/utils/medias/tmdbFetcherDetails", () => ({
  fetchMediaDetails: fetchDetails,
}));
mock.module("@rawkoon/api/workers/notificationService", () => ({
  createAndQueueNotification: async () => true,
}));
mock.module("./notificationService", () => ({
  createAndQueueNotification: async () => true,
}));
mock.module(
  "@rawkoon/api/services/notification/notificationPreferences",
  () => ({
    getNotificationTarget: async () => null,
  }),
);

const { checkMovieReleaseReminders } = await import(
  "./checkMovieReleaseReminders"
);

const item = (over: Partial<Item>): Item => ({
  id: 1,
  userId: "u1",
  tmdbId: 10,
  title: "T",
  posterUrl: null,
  movieReleaseDate: null,
  releaseReminderSentFor: null,
  user: { id: "u1", locale: "en" },
  ...over,
});

beforeEach(() => {
  itemUpdate.mockClear();
  fetchDetails.mockClear();
  fetchDetails.mockImplementation(async () => ({ release_date: null }));
});

describe("checkMovieReleaseReminders", () => {
  it("keeps going after one item fails, wherever it fails", async () => {
    items = [item({ id: 1, tmdbId: 1 }), item({ id: 2, tmdbId: 2 })];
    fetchDetails.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    await checkMovieReleaseReminders();
    expect(fetchDetails).toHaveBeenCalledTimes(2);

    // A failure later in the item (the update) is contained too.
    fetchDetails.mockClear();
    itemUpdate.mockImplementationOnce(async () => {
      throw new Error("db");
    });
    fetchDetails.mockImplementation(async () => ({ release_date: ymd(30) }));
    await checkMovieReleaseReminders();
    expect(fetchDetails).toHaveBeenCalledTimes(2);
  });

  it("re-confirms on the day before release and stores a moved date", async () => {
    items = [item({ movieReleaseDate: ymd(1) })];
    fetchDetails.mockImplementation(async () => ({ release_date: ymd(30) }));
    await checkMovieReleaseReminders();
    expect(fetchDetails).toHaveBeenCalledTimes(1);
    expect(itemUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not write when the re-confirmed date is unchanged", async () => {
    items = [item({ movieReleaseDate: ymd(1) })];
    fetchDetails.mockImplementation(async () => ({ release_date: ymd(1) }));
    await checkMovieReleaseReminders();
    expect(fetchDetails).toHaveBeenCalledTimes(1);
    // Only the "reminder sent" write remains.
    expect(itemUpdate).toHaveBeenCalledTimes(1);
    expect(itemUpdate.mock.calls[0]?.[0]).toMatchObject({
      releaseReminderSentFor: ymd(1),
    });
  });

  it("does not re-fetch on other days or once reminded", async () => {
    items = [
      item({ id: 1, movieReleaseDate: ymd(3) }),
      item({ id: 2, movieReleaseDate: ymd(40) }),
      item({
        id: 3,
        movieReleaseDate: ymd(1),
        releaseReminderSentFor: ymd(1),
      }),
    ];
    await checkMovieReleaseReminders();
    expect(fetchDetails).not.toHaveBeenCalled();
  });
});

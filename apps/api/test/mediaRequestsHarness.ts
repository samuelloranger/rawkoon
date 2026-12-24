import { beforeEach, mock, afterAll } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

export type Req = {
  id: number;
  tmdbId?: number | null;
  type: string;
  status: string;
  requestedById: string;
  libraryMediaId: number | null;
  title?: string;
  googleVolumeId?: string | null;
  bookQualityProfileId?: number | null;
  libraryBookId?: number | null;
  seasonMode?: string | null;
  seasons?: number[];
};

export type EpisodeRow = {
  season: number;
  airDate: Date | null;
  monitored: boolean;
  status: string;
};

type EpisodeWhere = {
  mediaId: number;
  season?: { gt: number };
  monitored?: boolean;
  airDate?: { lte: Date };
  status?: { notIn: string[] };
};

/** Evaluates the subset of the episode filter that showAvailability uses. */
function countEpisodes(where: EpisodeWhere): number {
  return (state.episodesByMediaId[where.mediaId] ?? []).filter(
    (e) =>
      (where.season == null || e.season > where.season.gt) &&
      (where.monitored == null || e.monitored === where.monitored) &&
      (where.airDate == null ||
        (e.airDate != null && e.airDate <= where.airDate.lte)) &&
      (where.status == null || !where.status.notIn.includes(e.status)),
  ).length;
}

export const state: {
  library: Array<{ tmdbId: number; type: "movie" | "show" }>;
  libraryBooks: Array<{ googleVolumeId: string }>;
  requests: Req[];
  created: unknown[];
  notifications: Array<{ userId: string; type: string }>;
  admins: Array<{
    id: string;
    locale?: string | null;
    notificationPreferences?: null;
  }>;
  profiles: number[];
  bookProfiles: number[];
  mediaStatusById: Record<number, string>;
  mediaTmdbStatusById: Record<number, string>;
  episodesByMediaId: Record<number, EpisodeRow[]>;
  addedBooks: Array<{ volumeId: string; bookQualityProfileId?: number }>;
  bookEditionStatusByBookId: Record<number, string>;
  defaultProfiles: { movie: number | null; show: number | null };
  failLibraryAdd: boolean;
  searchQueued: number[];
  beforeDeleteMany: (() => void) | null;
  deletedLibrary: string[];
  addOpts: Array<Record<string, unknown>>;
  settingsExtra: Record<string, unknown>;
} = {
  library: [],
  libraryBooks: [],
  requests: [],
  created: [],
  notifications: [],
  admins: [],
  profiles: [],
  bookProfiles: [],
  mediaStatusById: {},
  mediaTmdbStatusById: {},
  episodesByMediaId: {},
  addedBooks: [],
  bookEditionStatusByBookId: {},
  defaultProfiles: { movie: null, show: null },
  failLibraryAdd: false,
  searchQueued: [],
  beforeDeleteMany: null,
  deletedLibrary: [],
  addOpts: [],
  settingsExtra: {},
};

function installMediaRequestDbMock() {
  mock.module("@rawkoon/api/db", () => ({
    prisma: {
      libraryEpisode: {
        count: ({ where }: { where: EpisodeWhere }) =>
          Promise.resolve(countEpisodes(where)),
      },
      // Read by the season choice on approval, which is not converted yet.
      mediaSettings: {
        findUnique: () =>
          Promise.resolve({
            defaultMovieQualityProfileId: state.defaultProfiles.movie,
            defaultShowQualityProfileId: state.defaultProfiles.show,
            ...state.settingsExtra,
          }),
      },
    },
  }));
}

const realSearchOnAdd = {
  ...(await import("@rawkoon/api/services/searchOnAdd")),
};

/** Each test file installs these before importing the service, since bun's mock.module must precede it. */
/** The request, library, profile and user reads and writes, on the Prisma 8 client. */
function installMediaRequestClientMock() {
  const idRow = (id: number | undefined) => {
    if (id == null || state.mediaStatusById[id] == null) return null;
    return {
      id,
      status: state.mediaStatusById[id],
      type:
        state.mediaTmdbStatusById[id] != null ||
        state.episodesByMediaId[id] != null
          ? "show"
          : "movie",
      tmdbStatus: state.mediaTmdbStatusById[id] ?? null,
    };
  };
  const { db } = fakeDb({
    LibraryMedia: {
      first: (q: FakeQuery) =>
        q.eq.tmdbId != null
          ? (state.library.find(
              (m) => m.tmdbId === q.eq.tmdbId && m.type === q.eq.type,
            ) ?? null)
          : idRow(q.eq.id as number | undefined),
      updateFirst: (_data: unknown, q: FakeQuery) => ({ id: q.eq.id }),
      deleteFirst: (q: FakeQuery) => {
        state.deletedLibrary.push(`media:${q.eq.id}`);
        return { id: q.eq.id };
      },
    },
    LibraryBook: {
      first: (q: FakeQuery) =>
        state.libraryBooks.find(
          (b) => b.googleVolumeId === q.eq.googleVolumeId,
        ) ?? null,
      deleteFirst: (q: FakeQuery) => {
        state.deletedLibrary.push(`book:${q.eq.id}`);
        return { id: q.eq.id };
      },
    },
    QualityProfile: {
      first: (q: FakeQuery) =>
        state.profiles.includes(q.eq.id as number) ? { id: q.eq.id } : null,
    },
    BookQualityProfile: {
      first: (q: FakeQuery) =>
        state.bookProfiles.includes(q.eq.id as number) ? { id: q.eq.id } : null,
    },
    MediaRequest: {
      first: (q: FakeQuery) => state.requests.find((r) => q.matches(r)) ?? null,
      create: (data: Req) => {
        const row = { ...data, id: state.requests.length + 1 };
        state.requests.push(row);
        state.created.push(row);
        return row;
      },
      updateFirst: (data: Partial<Req>, q: FakeQuery) => {
        const row = state.requests.find((r) => q.matches(r));
        if (row) Object.assign(row, data);
        return row ?? null;
      },
      updateAll: (data: Partial<Req>, q: FakeQuery) => {
        const rows = state.requests.filter((r) => q.matches(r));
        for (const r of rows) Object.assign(r, data);
        return rows;
      },
      deleteAll: (q: FakeQuery) => {
        state.beforeDeleteMany?.();
        if (q.eq.libraryMediaId != null || q.eq.libraryBookId != null)
          state.deletedLibrary.push("requests");
        const rows = state.requests.filter((r) => q.matches(r));
        state.requests = state.requests.filter((r) => !rows.includes(r));
        return rows;
      },
    },
    BookEdition: {
      first: (q: FakeQuery) =>
        state.bookEditionStatusByBookId[q.eq.bookId as number] === q.eq.status
          ? { id: q.eq.bookId }
          : null,
    },
    // showAvailability counts through the Prisma 8 client; airDate reads as "YYYY-MM-DD".
    LibraryEpisode: {
      count: (q: FakeQuery) =>
        (state.episodesByMediaId[q.eq.mediaId as number] ?? []).filter((e) =>
          q.matches({
            mediaId: q.eq.mediaId,
            season: e.season,
            monitored: e.monitored,
            status: e.status,
            airDate: e.airDate?.toISOString().slice(0, 10) ?? null,
          }),
        ).length,
    },
    User: {
      all: (q: FakeQuery) =>
        state.admins
          .map((a) => ({
            id: a.id,
            locale: a.locale ?? null,
            notificationPreferences: a.notificationPreferences ?? null,
            isAdmin: true,
          }))
          .filter(q.matches),
      // Answers any id, as the old findUnique stub did.
      first: (q: FakeQuery) => ({
        id: q.eq.id,
        locale: null,
        notificationPreferences: null,
      }),
    },
    MediaSettings: {
      first: () => ({
        defaultMovieQualityProfileId: state.defaultProfiles.movie,
        defaultShowQualityProfileId: state.defaultProfiles.show,
        ...state.settingsExtra,
      }),
    },
  });
  // The Prisma 7 array transaction marked itself after its writes; keep that marker.
  const transact = db.transaction;
  db.transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    const result = await transact(fn);
    state.deletedLibrary.push("transaction");
    return result;
  };
  mock.module("@rawkoon/api/db/client", () => ({ db }));
}

export function installMediaRequestMocks() {
  installMediaRequestDbMock();
  installMediaRequestClientMock();

  mock.module("@rawkoon/api/services/libraryFromTmdb", () => ({
    addOrUpdateLibraryFromTmdb: (opts: { tmdb_id: number }) => {
      const { tmdb_id } = opts;
      state.addOpts.push(opts);
      return state.failLibraryAdd
        ? Promise.reject(new Error("TMDB unreachable"))
        : Promise.resolve({
            id: 900 + tmdb_id,
            tmdbId: tmdb_id,
            type: "movie",
            title: "T",
            status: "wanted",
            digitalReleaseDate: new Date("2020-01-01"),
          });
    },
  }));

  mock.module("@rawkoon/api/services/searchOnAdd", () => ({
    isMovieReleased: () => true,
    searchOnAddJobId: (id: number) => `search-on-add-${id}`,
    queueSearchOnAdd: (media: { id: number }) => {
      state.searchQueued.push(media.id);
      return Promise.resolve({
        search_queued: true,
        search_skipped_reason: null,
      });
    },
  }));

  mock.module("@rawkoon/api/utils/medias/tmdbRegion", () => ({
    getGlobalTmdbRegion: () => Promise.resolve("US"),
  }));

  mock.module("@rawkoon/api/services/books/bookLibrary", () => ({
    addBookFromVolume: ({
      volumeId,
      bookQualityProfileId,
    }: {
      volumeId: string;
      bookQualityProfileId?: number;
    }) => {
      state.addedBooks.push({ volumeId, bookQualityProfileId });
      return Promise.resolve({
        added: true,
        bookId: 5000 + state.addedBooks.length,
        created: true,
      });
    },
  }));

  // Full export surface — a partial mock here leaks globally (bun mock.module is
  // process-wide) and breaks other suites that use the real cache module.
  mock.module("@rawkoon/api/services/cache", () => ({
    getJsonCache: () => Promise.resolve(null),
    setJsonCache: () => Promise.resolve(),
    deleteCache: () => Promise.resolve(),
  }));

  mock.module("@rawkoon/api/utils/dashboard/tmdbUpcoming", () => ({
    TMDB_UPCOMING_CACHE_KEY: "tmdb:upcoming",
    invalidateUpcomingCache: () => Promise.resolve(),
  }));

  function installMediaRequestNotificationMock() {
    mock.module("@rawkoon/api/workers/notificationService", () => ({
      getAllUsers: () => Promise.resolve([]),
      createAndQueueNotification: (
        userId: string,
        _t: string,
        _b: string,
        type: string,
      ) => {
        state.notifications.push({ userId, type });
        return Promise.resolve(true);
      },
    }));
  }
  installMediaRequestNotificationMock();
}

export function useMediaRequestHooks() {
  afterAll(() => {
    mock.module("@rawkoon/api/services/searchOnAdd", () => realSearchOnAdd);
    mock.restore();
  });

  beforeEach(() => {
    state.library = [];
    state.libraryBooks = [];
    state.requests = [];
    state.created = [];
    state.notifications = [];
    state.admins = [{ id: "admin-1" }];
    state.profiles = [1, 3];
    state.bookProfiles = [7];
    state.mediaStatusById = {};
    state.mediaTmdbStatusById = {};
    state.episodesByMediaId = {};
    state.addedBooks = [];
    state.bookEditionStatusByBookId = {};
    state.defaultProfiles = { movie: null, show: null };
    state.failLibraryAdd = false;
    state.searchQueued = [];
    state.beforeDeleteMany = null;
    state.deletedLibrary = [];
    state.addOpts = [];
    state.settingsExtra = {};
  });
}

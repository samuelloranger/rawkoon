import { beforeEach, mock, afterAll } from "bun:test";
import { fakeTables, type FakeQuery } from "./mocks/kysely";
import { splitClaimCondition } from "./mocks/requestClaim";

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

/** Counts episodes for showAvailability's Kysely query, which filters on `air_date <=`. */
function countKyselyEpisodes(where: FakeQuery["where"]): number {
  const mediaId = where.media_id as number;
  const notIn = where["status not in"] as string[] | undefined;
  return (state.episodesByMediaId[mediaId] ?? []).filter(
    (e) =>
      (where["season >"] == null || e.season > (where["season >"] as number)) &&
      (where.monitored == null || e.monitored === where.monitored) &&
      e.airDate != null &&
      e.airDate <= (where["air_date <="] as Date) &&
      (notIn == null || !notIn.includes(e.status)),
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
  /** Runs while the library add is in flight. */
  duringAdd: (() => Promise<void>) | null;
  failBookLink: boolean;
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
  duringAdd: null,
  failBookLink: false,
  searchQueued: [],
  beforeDeleteMany: null,
  deletedLibrary: [],
  addOpts: [],
  settingsExtra: {},
};

const camel = (key: string) =>
  key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const camelize = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [camel(key), value]),
  );

/** The rows matching the query's conditions; keys are snake_case columns, with an operator after a space. */
function matching<T extends object>(
  rows: T[],
  where: Record<string, unknown>,
): T[] {
  return rows.filter((row) =>
    Object.entries(where).every(([key, value]) => {
      const [column = "", ...op] = key.split(" ");
      const actual = (row as Record<string, unknown>)[camel(column)];
      switch (op.join(" ")) {
        case "in":
          return (value as unknown[]).includes(actual);
        case "not in":
          return !(value as unknown[]).includes(actual);
        case "is":
          return actual == null;
        case "is not":
          return actual != null;
        default:
          return actual === value;
      }
    }),
  );
}

/** Rows an update or delete may write. */
function writable(query: FakeQuery): Req[] {
  const { where, allows } = splitClaimCondition(query);
  return matching(state.requests, where).filter(allows);
}

/** Kysely queries for the request tables, answered from `state`. */
const { db: kyselyDb } = fakeTables({
  "select users": ({ where }) => {
    if (where.is_admin)
      return state.admins.map((a) => ({
        id: a.id,
        locale: a.locale ?? null,
        notification_preferences: a.notificationPreferences ?? null,
      }));
    if ("id" in where)
      return { id: where.id, locale: null, notification_preferences: null };
    return state.admins.map((a) => ({ id: a.id, locale: a.locale ?? null }));
  },
  "select media_requests": ({ where }) => matching(state.requests, where)[0],
  "insert media_requests": ({ values }) => {
    const row = {
      ...camelize(values),
      id: state.requests.length + 1,
    } as Req;
    state.requests.push(row);
    state.created.push(row);
    return row;
  },
  "update media_requests": (query) => {
    const { values } = query;
    if (state.failBookLink && "library_book_id" in values) {
      throw new Error("write failed");
    }
    const rows = writable(query);
    for (const row of rows) Object.assign(row, camelize(values));
    return rows;
  },
  "delete media_requests": (query) => {
    const { where } = query;
    state.beforeDeleteMany?.();
    if (
      where.library_media_id !== undefined ||
      where.library_book_id !== undefined
    )
      state.deletedLibrary.push("requests");
    const gone = writable(query);
    state.requests = state.requests.filter((r) => !gone.includes(r));
    return gone;
  },
  "select library_media": ({ where }) => {
    if (where.id == null) {
      return (
        state.library.find(
          (m) => m.tmdbId === where.tmdb_id && m.type === where.type,
        ) ?? null
      );
    }
    return state.mediaStatusById[where.id] != null
      ? {
          id: where.id,
          status: state.mediaStatusById[where.id],
          type:
            state.mediaTmdbStatusById[where.id] != null ||
            state.episodesByMediaId[where.id] != null
              ? "show"
              : "movie",
          tmdbStatus: state.mediaTmdbStatusById[where.id] ?? null,
        }
      : null;
  },
  "update library_media": ({ where }) => ({ id: where.id }),
  "delete library_media": ({ where }) => {
    state.deletedLibrary.push(`media:${where.id}`);
    return { id: where.id };
  },
  "select library_books": ({ where }) =>
    state.libraryBooks.find(
      (b) => b.googleVolumeId === where.google_volume_id,
    ) ?? null,
  "delete library_books": ({ where }) => {
    state.deletedLibrary.push(`book:${where.id}`);
    return { id: where.id };
  },
  "select quality_profiles": ({ where }) =>
    state.profiles.includes(where.id) ? { id: where.id } : null,
  "select book_quality_profiles": ({ where }) =>
    state.bookProfiles.includes(where.id) ? { id: where.id } : null,
  "select book_editions": ({ where }) =>
    state.bookEditionStatusByBookId[where.book_id] === where.status
      ? { id: where.book_id }
      : null,
  "select media_settings": () => ({
    defaultMovieQualityProfileId: state.defaultProfiles.movie,
    defaultShowQualityProfileId: state.defaultProfiles.show,
    ...state.settingsExtra,
  }),
  "select library_episodes": ({ where }) =>
    where["air_date <="] === undefined
      ? undefined
      : { n: countKyselyEpisodes(where) },
});

/** Marks each transaction as finished after its statements, as the old $transaction mock did. */
const transactionDb = new Proxy(kyselyDb, {
  get(target, prop) {
    if (prop !== "transaction") {
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
    return () => ({
      execute: async <T>(work: (trx: typeof target) => Promise<T>) => {
        const result = await target.transaction().execute(work);
        state.deletedLibrary.push("transaction");
        return result;
      },
    });
  },
});

function installMediaRequestDbMock() {
  mock.module("@rawkoon/api/db/kysely", () => ({ db: transactionDb }));
}

const realSearchOnAdd = {
  ...(await import("@rawkoon/api/services/searchOnAdd")),
};

/** Each test file installs these before importing the service, since bun's mock.module must precede it. */
export function installMediaRequestMocks() {
  installMediaRequestDbMock();

  mock.module("@rawkoon/api/services/libraryFromTmdb", () => ({
    addOrUpdateLibraryFromTmdb: async (opts: { tmdb_id: number }) => {
      const { tmdb_id } = opts;
      state.addOpts.push(opts);
      await state.duringAdd?.();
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
    state.duringAdd = null;
    state.failBookLink = false;
    state.searchQueued = [];
    state.beforeDeleteMany = null;
    state.deletedLibrary = [];
    state.addOpts = [];
    state.settingsExtra = {};
  });
}

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTables } from "./mocks/kysely";
import { toColumns } from "./mocks/rows";

type Settings = {
  moviesLibraryPath: string | null;
  showsLibraryPath: string | null;
  postProcessingEnabled: boolean;
  fileOperation: string;
  movieTemplate: string;
  episodeTemplate: string;
};

const realDb = { ...(await import("@rawkoon/api/db/kysely")) };
let settingsRow: Settings | null = null;

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select media_settings": () =>
      settingsRow ? toColumns(settingsRow) : undefined,
    "select media_files": (q) => {
      if ("episode_id" in q.where || "episode_id is null" in q.where)
        return null;
      if ("file_path" in q.where) return null;
      return [];
    },
    "select book_files": () => [],
    "select library_episodes": () => null,
    "insert media_files": () => ({ id: 1 }),
    "update media_files": () => ({ id: 1 }),
    "update library_episodes": () => ({ id: 1 }),
    "update library_media": () => ({ id: 5 }),
  }).db,
}));
mock.module("@rawkoon/api/utils/medias/mediainfoScanner", () => ({
  remapPath: (p: string) => p,
  scanMediaInfo: async () => null,
}));
mock.module("@rawkoon/api/services/libraryFromTmdb", () => ({
  addOrUpdateLibraryFromTmdb: async () => ({
    id: 5,
    type: "movie",
    title: "Movie",
    year: 2020,
    tmdbStatus: null,
  }),
}));
mock.module("@rawkoon/api/services/jellyfin/jellyfinLibraryRefresh", () => ({
  triggerJellyfinLibraryScan: async () => {},
}));
mock.module("@rawkoon/api/services/mediaRequestNotifications", () => ({
  recheckRequestAvailable: async () => {},
  notifyRequestAvailable: async () => {},
}));

const { assignDownloadFromDisk } = await import(
  "@rawkoon/api/services/downloads/downloadsAssign"
);
const { invalidateDownloadsScannerCache, invalidateLibraryInodeKeySetCache } =
  await import("@rawkoon/api/services/downloads/downloadsScanner");

afterAll(() => {
  mock.module("@rawkoon/api/db/kysely", () => realDb);
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "assign-sidecars-"));
  const downloadsRoot = join(root, "downloads");
  const movies = join(downloadsRoot, "Movies");
  const shows = join(downloadsRoot, "Shows");
  mkdirSync(movies, { recursive: true });
  mkdirSync(shows, { recursive: true });
  settingsRow = {
    moviesLibraryPath: movies,
    showsLibraryPath: shows,
    postProcessingEnabled: true,
    fileOperation: "hardlink",
    movieTemplate: "{title} ({year})",
    episodeTemplate:
      "{show}/Season {season}/{show} - S{season:02}E{episode:02}",
  };
  invalidateDownloadsScannerCache();
  invalidateLibraryInodeKeySetCache();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  settingsRow = null;
  invalidateDownloadsScannerCache();
  invalidateLibraryInodeKeySetCache();
});

it("imports the assigned video's subtitles next to it", async () => {
  const downloadsRoot = join(root, "downloads");
  const incoming = join(downloadsRoot, "incoming");
  mkdirSync(join(incoming, "Subs", "French"), { recursive: true });
  const src = join(incoming, "Movie.2020.1080p.mkv");
  // Sparse 101 MiB file, above the scanner's minimum size.
  const fd = openSync(src, "w");
  ftruncateSync(fd, 101 * 1024 * 1024);
  closeSync(fd);
  writeFileSync(join(incoming, "Movie.2020.1080p.en.srt"), "english");
  writeFileSync(
    join(incoming, "Subs", "French", "Movie.2020.1080p.srt"),
    "french",
  );

  const result = await assignDownloadFromDisk({
    file_path: src,
    tmdb_id: 1,
    kind: "movie",
  });

  expect("error" in result).toBe(false);
  const destDir = join(downloadsRoot, "Movies");
  expect(existsSync(join(destDir, "Movie (2020).mkv"))).toBe(true);
  expect(readFileSync(join(destDir, "Movie (2020).en.srt"), "utf8")).toBe(
    "english",
  );
  expect(readFileSync(join(destDir, "Movie (2020).french.srt"), "utf8")).toBe(
    "french",
  );
  expect(existsSync(join(incoming, "Movie.2020.1080p.en.srt"))).toBe(true);
});

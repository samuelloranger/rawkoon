import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

type Download = {
  id: number;
  torrent_hash: string | null;
  release_title: string;
  episode_id: number | null;
  grabbed_at: Date;
  completed_at: Date | null;
  failed: boolean;
  fail_reason: string | null;
  post_process_error: string | null;
};
type Alert = Record<string, unknown> & { id: number; status: string };

const MEDIA_ID = 7;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

let isAdmin = true;
let mediaType = "movie";
let downloads: Download[] = [];
let alerts: Alert[] = [];
/** The row whose delete fails, as a lost database connection would. */
let undeletable: number | null = null;
/** What the download client holds, by hash. */
let torrents: string[] = [];
/** Client calls that fail, as when it is down or refuses the request. */
let failing: ("list" | "remove")[] = [];
let statusWrites = 0;
const removed: [hash: string, deleteData: boolean][] = [];

/** Applies a query's simple conditions to one stored row. */
function matches(row: Record<string, unknown>, where: FakeQuery["where"]) {
  return Object.entries(where).every(([key, value]) => {
    const [, column = "", op = "="] = key.match(/^(\w+) ?(.*)$/) ?? [];
    // `not (column = '')`, which FakeQuery reads as a plain `=`.
    if (value === "") return true;
    const actual = (row[column] ?? null) as never;
    switch (op || "=") {
      case "=":
        return actual === value;
      case "!=":
        return actual !== value;
      case "<":
        return actual < (value as never);
      case ">=":
        return actual >= (value as never);
      case "in":
        return (value as unknown[]).includes(actual);
      // `is null` and `<>` on one column come from "null or not equal".
      case "is":
        return actual === null || `${column} <>` in where;
      case "<>":
        return actual === null ? `${column} is` in where : actual !== value;
      case "is not":
        return actual !== null;
      default:
        throw new Error(`Unhandled condition ${key}`);
    }
  });
}

const downloadRow = (d: Download) => ({
  ...d,
  media_id: MEDIA_ID,
  post_process_destination_path: null,
  m_id: MEDIA_ID,
  m_title: "Title",
  m_type: mediaType,
  m_status: "wanted",
  e_id: d.episode_id,
  e_season: d.episode_id && 1,
  e_episode: d.episode_id,
  e_status: d.episode_id && "wanted",
  em_id: d.episode_id && MEDIA_ID,
  em_title: d.episode_id && "Title",
  em_type: d.episode_id && mediaType,
  em_status: d.episode_id && "wanted",
});

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select download_history": (q) => {
      const rows = downloads
        .map(downloadRow)
        .filter((d) => matches(d, q.where));
      return q.sql.includes("count(*)")
        ? { n: rows.length, count: rows.length }
        : rows;
    },
    "delete download_history": (q) => {
      if (q.where.id === undeletable) throw new Error("database gone");
      const gone = downloads.filter((d) => d.id === q.where.id);
      downloads = downloads.filter((d) => d.id !== q.where.id);
      return gone;
    },
    "select library_attention_alerts": (q) =>
      alerts.filter((a) => matches(a, q.where)),
    "insert library_attention_alerts": (q) => {
      const key = ["status", "media_id", "kind", "episode_id", "season"];
      if (
        alerts.some((a) =>
          key.every((column) => a[column] === q.values[column]),
        )
      ) {
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
      alerts.push({ ...q.values, id: alerts.length + 1 } as Alert);
      return [];
    },
    "update library_attention_alerts": (q) => {
      const hit = alerts.filter((a) => matches(a, q.where));
      for (const a of hit) Object.assign(a, q.values);
      return hit;
    },
    "update library_media": () => {
      statusWrites++;
      return [];
    },
  }).db,
}));
mock.module("@rawkoon/api/middleware/auth", () => ({
  resolveUser: async () => ({ id: "u1", is_admin: isAdmin }),
}));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => ({
    adapter: {
      listTorrents: async () => {
        if (failing.includes("list")) throw new Error("unreachable");
        return torrents.map((hash) => ({ hash, contentPath: `/dl/${hash}` }));
      },
      remove: async (hash: string, deleteData: boolean) => {
        if (failing.includes("remove")) throw new Error("unreachable");
        if (!torrents.includes(hash)) throw new Error("no such torrent");
        torrents = torrents.filter((h) => h !== hash);
        removed.push([hash, deleteData]);
      },
    },
  }),
}));
const realEvents = await import("@rawkoon/api/services/libraryEvents");
mock.module("@rawkoon/api/services/libraryEvents", () => ({
  ...realEvents,
  emitLibraryUpdate: () => {},
}));
mock.module("@rawkoon/api/workers/notifyLibraryEvents", () => ({
  notifyAdminsLibraryAttentionAlert: async () => {},
}));

const { REPLACED_FAIL_REASON } = await import(
  "@rawkoon/api/services/replacedDownload"
);
const { libraryAttentionRoutes } = await import("./libraryAttentionRoutes");
const { syncLibraryAttentionAlerts } = await import(
  "@rawkoon/api/services/libraryAttention/libraryAttentionSync"
);

/** A download that failed an hour ago, still in the client. */
function addDownload(id: number, over: Partial<Download> = {}) {
  const download: Download = {
    id,
    torrent_hash: `hash${id}`,
    release_title: "Title.2026.1080p",
    episode_id: null,
    grabbed_at: hoursAgo(1),
    completed_at: null,
    failed: true,
    fail_reason: "no seeds",
    post_process_error: null,
    ...over,
  };
  downloads.push(download);
  if (download.torrent_hash && !torrents.includes(download.torrent_hash)) {
    torrents.push(download.torrent_hash);
  }
}

const dismiss = (alertId: number, body?: string | object) =>
  libraryAttentionRoutes.request(`/attention/${alertId}/dismiss`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
const open = () => alerts.filter((a) => a.status === "open");
const downloadIds = () => downloads.map((d) => d.id);

describe("PATCH /attention/:alertId/dismiss", () => {
  beforeEach(() => {
    isAdmin = true;
    mediaType = "movie";
    downloads = [];
    alerts = [];
    undeletable = null;
    torrents = [];
    failing = [];
    statusWrites = 0;
    removed.length = 0;
  });

  it("removes the download and its alert, and the next sync stays quiet", async () => {
    addDownload(1);
    await syncLibraryAttentionAlerts();
    expect(open()).toHaveLength(1);

    const res = await dismiss(1, { remove_download: true, delete_files: true });

    expect(res.status).toBe(200);
    expect(downloads).toEqual([]);
    expect(removed).toEqual([["hash1", true]]);
    expect(open()).toEqual([]);
    expect((await syncLibraryAttentionAlerts()).created).toBe(0);
    expect(open()).toEqual([]);
  });

  it("removes every failed download that shares the alert", async () => {
    addDownload(1);
    addDownload(2, { grabbed_at: hoursAgo(5) });
    addDownload(3, { grabbed_at: hoursAgo(9) });
    await syncLibraryAttentionAlerts();
    expect(open()).toHaveLength(1);

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloads).toEqual([]);
    expect(removed.map(([hash]) => hash).sort()).toEqual([
      "hash1",
      "hash2",
      "hash3",
    ]);
    expect((await syncLibraryAttentionAlerts()).created).toBe(0);
  });

  it("removes a stuck download whose torrent is already gone", async () => {
    addDownload(1, { failed: false, grabbed_at: hoursAgo(48) });
    torrents = [];
    await syncLibraryAttentionAlerts();
    expect(open()[0]).toMatchObject({ kind: "download_stuck" });

    const res = await dismiss(1, { remove_download: true, delete_files: true });

    expect(res.status).toBe(200);
    expect(downloads).toEqual([]);
    expect(open()).toEqual([]);
  });

  it("leaves running and completed downloads of the same title alone", async () => {
    addDownload(1);
    addDownload(2, { failed: false });
    addDownload(3, { failed: false, completed_at: hoursAgo(1) });
    await syncLibraryAttentionAlerts();

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloadIds()).toEqual([2, 3]);
    expect(torrents).toEqual(["hash2", "hash3"]);
  });

  it("removes an import error's downloads and leaves good imports alone", async () => {
    const imported = { failed: false, fail_reason: null };
    addDownload(1, {
      ...imported,
      completed_at: hoursAgo(1),
      post_process_error: "No video file",
    });
    addDownload(2, {
      ...imported,
      completed_at: hoursAgo(2),
      post_process_error: "Destination not writable",
    });
    addDownload(3, { ...imported, completed_at: hoursAgo(3) });
    await syncLibraryAttentionAlerts();
    expect(open()).toMatchObject([{ kind: "post_process_error" }]);

    const res = await dismiss(1, { remove_download: true, delete_files: true });

    expect(res.status).toBe(200);
    expect(downloadIds()).toEqual([3]);
    expect(torrents).toEqual(["hash3"]);
    expect(open()).toEqual([]);
    expect((await syncLibraryAttentionAlerts()).created).toBe(0);
  });

  it("leaves a download that was replaced on purpose alone", async () => {
    addDownload(1);
    addDownload(2, { fail_reason: null });
    addDownload(3, { fail_reason: REPLACED_FAIL_REASON });
    await syncLibraryAttentionAlerts();

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloadIds()).toEqual([3]);
    expect(torrents).toEqual(["hash3"]);
  });

  it("leaves a stuck download alone once it has completed", async () => {
    addDownload(1, { failed: false, grabbed_at: hoursAgo(48) });
    await syncLibraryAttentionAlerts();
    downloads[0]!.completed_at = new Date();

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloadIds()).toEqual([1]);
    expect(removed).toEqual([]);
    expect(open()).toEqual([]);
  });

  it("keeps the torrent when a running download uses the same one", async () => {
    addDownload(1, { torrent_hash: "same" });
    addDownload(2, { torrent_hash: "same", failed: false });
    await syncLibraryAttentionAlerts();

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloadIds()).toEqual([2]);
    expect(torrents).toEqual(["same"]);
  });

  it("deletes the files of a torrent that only failed downloads share", async () => {
    addDownload(1, { torrent_hash: "same" });
    addDownload(2, { torrent_hash: "same" });
    await syncLibraryAttentionAlerts();

    await dismiss(1, { remove_download: true, delete_files: true });

    expect(downloads).toEqual([]);
    expect(removed).toEqual([["same", true]]);
  });

  it("only removes downloads of the same episode or season", async () => {
    mediaType = "show";
    addDownload(1, { release_title: "Show.S01.1080p" });
    addDownload(2, { release_title: "Show.S02.1080p" });
    addDownload(3, { release_title: "Show.S01E04.1080p", episode_id: 4 });
    await syncLibraryAttentionAlerts();
    expect(open()).toHaveLength(3);
    const seasonOne = open().find((a) => a.season === 1 && !a.episode_id);

    await dismiss(seasonOne!.id, { remove_download: true });

    expect(downloadIds()).toEqual([2, 3]);
    expect(open()).toHaveLength(2);
  });

  it("keeps the files unless asked to delete them", async () => {
    addDownload(1);
    await syncLibraryAttentionAlerts();
    await dismiss(1, { remove_download: true, delete_files: false });
    expect(removed).toEqual([["hash1", false]]);
  });

  it.each([
    ["no body", undefined],
    ["an empty object", {}],
    ["files ticked without removal", { delete_files: true }],
  ])("only dismisses with %s, and the alert returns", async (_, body) => {
    addDownload(1);
    await syncLibraryAttentionAlerts();

    const res = await dismiss(1, body);

    expect(res.status).toBe(200);
    expect(alerts[0]).toMatchObject({ status: "dismissed" });
    expect(downloadIds()).toEqual([1]);
    expect(removed).toEqual([]);
    expect((await syncLibraryAttentionAlerts()).created).toBe(1);
  });

  it("reports an error and keeps the alert open when a removal fails", async () => {
    addDownload(1, { grabbed_at: hoursAgo(5) });
    addDownload(2);
    await syncLibraryAttentionAlerts();
    expect(open()).toMatchObject([{ download_history_id: 1 }]);
    undeletable = 2;

    const res = await dismiss(1, { remove_download: true });

    expect(res.status).toBe(500);
    expect(open()).toHaveLength(1);

    undeletable = null;
    expect((await dismiss(1, { remove_download: true })).status).toBe(200);
    expect(downloads).toEqual([]);
    expect(open()).toEqual([]);
  });

  it.each([
    ["is unreachable", ["list", "remove"], true],
    ["is unreachable and the files stay", ["list", "remove"], false],
    ["refuses the removal", ["remove"], true],
    ["cannot say who owns the files", ["list"], true],
  ] as const)(
    "changes nothing when the client %s, and a retry works",
    async (_, calls, deleteFiles) => {
      addDownload(1);
      await syncLibraryAttentionAlerts();
      failing = [...calls];
      const body = { remove_download: true, delete_files: deleteFiles };

      const res = await dismiss(1, body);

      expect(res.status).toBe(500);
      expect(downloadIds()).toEqual([1]);
      expect(torrents).toEqual(["hash1"]);
      expect(open()).toHaveLength(1);
      expect(statusWrites).toBe(0);

      failing = [];
      expect((await dismiss(1, body)).status).toBe(200);
      expect(downloads).toEqual([]);
      expect(removed).toEqual([["hash1", deleteFiles]]);
      expect(statusWrites).toBeGreaterThan(0);
      expect(open()).toEqual([]);
    },
  );

  it("refuses a malformed body", async () => {
    addDownload(1);
    await syncLibraryAttentionAlerts();
    expect((await dismiss(1, "{")).status).toBe(400);
    expect((await dismiss(1, { remove_download: "yes" })).status).toBe(400);
    expect(open()).toHaveLength(1);
  });

  it("refuses anyone but an admin", async () => {
    addDownload(1);
    await syncLibraryAttentionAlerts();
    isAdmin = false;
    const res = await dismiss(1, { remove_download: true });
    expect(res.status).toBe(403);
    expect(downloadIds()).toEqual([1]);
  });
});

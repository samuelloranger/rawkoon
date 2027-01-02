import { beforeEach, describe, expect, it } from "bun:test";
import {
  addOrUpdateMock,
  applySeerrImport,
  config,
  previewSeerrImport,
  request,
  resetSeerrImportHarness,
  seerrEnv,
  state,
  user,
} from "../../../test/helpers/seerrImportHarness";

beforeEach(resetSeerrImportHarness);

describe("Seerr import", () => {
  it("previews users, request statuses, unmatched titles, differences and seerrEnv.watchlists without writing", async () => {
    const preview = await previewSeerrImport(config);
    expect(preview.version).toBe("2.0.0");
    expect(preview.users).toMatchObject({
      total: 4,
      create: 2,
      link: 1,
      linked: 0,
      conflict: 1,
      admins: 1,
      permission_differences: 2,
    });
    expect(
      preview.users.items.find((u) => u.seerr_user_id === 3)
        ?.permission_differences[0],
    ).toContain("read-only");
    const conflicted = preview.users.items.find((u) => u.seerr_user_id === 4);
    expect(conflicted).toMatchObject({
      action: "conflict",
      rawkoon_user_id: null,
    });
    expect(conflicted?.permission_differences[0]).toContain("skipped");
    expect(preview.requests).toMatchObject({
      total: 5,
      pending: 2,
      approved: 2,
      available: 1,
      skipped_declined: 1,
      skipped_4k: 1,
      blocklisted_titles: 0,
      merged_duplicates: 1,
      matched_in_library: 0,
      unmatched: 5,
    });
    expect(preview.requests.items.find((r) => r.tmdb_id === 200)?.action).toBe(
      "monitor",
    );
    expect(preview.requests.items.find((r) => r.tmdb_id === 300)?.action).toBe(
      "monitor",
    );
    expect(preview.requests.items.find((r) => r.tmdb_id === 600)?.action).toBe(
      "skip",
    );
    expect(preview.requests.items.find((r) => r.tmdb_id === 800)?.action).toBe(
      "update",
    );
    expect(preview.requests.unmatched_titles.map((t) => t.title)).toContain(
      "Pending Movie",
    );
    expect(preview.requests.unmatched_titles.map((t) => t.title)).not.toContain(
      "TMDB #700",
    );
    expect(preview.watchlists).toMatchObject({
      supported: true,
      total: 1,
    });
    expect(preview.watchlists.warnings[0]).toContain("only one watchlist");
    expect(state.users).toHaveLength(2);
    expect(state.mediaRequests).toHaveLength(1);
    expect(state.watchlistItems).toHaveLength(0);
  });

  it("skips a failing user watchlist without failing the preview", async () => {
    seerrEnv.watchlistFailures.add(2);
    const preview = await previewSeerrImport(config);
    expect(preview.watchlists).toMatchObject({
      supported: true,
      total: 0,
    });
    expect(preview.watchlists.warnings.join()).toContain(
      "Seerr user 2 (viewer@example.com) could not be read",
    );
  });

  it("reports blocklisted titles hidden from the request API", async () => {
    seerrEnv.blocklistItems = [
      { tmdbId: 900, type: "movie", title: "Blocked Movie" },
    ];
    const preview = await previewSeerrImport(config);
    expect(preview.requests.blocklisted_titles).toBe(1);
    expect(preview.requests.warnings.join()).toContain("Blocked Movie");
    expect(preview.requests.warnings.join()).toContain(
      "any requests for them are hidden from its request API",
    );

    seerrEnv.blocklistItems = [];
    seerrEnv.blocklistFailure = new Error("HTTP 403");
    const unavailable = await previewSeerrImport(config);
    expect(unavailable.requests.blocklisted_titles).toBe(0);
    expect(unavailable.requests.warnings.join()).toContain(
      "Could not check the Seerr blocklist",
    );
  });

  it("gives Jellyfin username accounts a valid placeholder email", async () => {
    seerrEnv.users = [user(5, "jellyname", 32)];
    seerrEnv.requests = [];
    seerrEnv.watchlists = {};
    const preview = await previewSeerrImport(config);
    expect(preview.users.items[0]).toMatchObject({
      email: "seerr-5@seerr.invalid",
      action: "create",
    });
    expect(preview.users.items[0]?.permission_differences.join()).toContain(
      "not a valid address",
    );
    const result = await applySeerrImport(config);
    expect(result.users.created).toBe(1);
    expect(
      state.users.find((u) => u.email === "seerr-5@seerr.invalid"),
    ).toMatchObject({ seerrUserId: 5 });
  });

  it("keeps a Seerr user with an empty email and warns in the preview", async () => {
    seerrEnv.users = [user(6, "", 32)];
    seerrEnv.requests = [];
    seerrEnv.watchlists = {};
    const preview = await previewSeerrImport(config);
    expect(preview.users.total).toBe(1);
    expect(preview.users.items[0]).toMatchObject({
      seerr_user_id: 6,
      email: "seerr-6@seerr.invalid",
      action: "create",
    });
    expect(preview.users.items[0]?.permission_differences.join()).toContain(
      'Seerr email "(empty)" is not a valid address',
    );
  });

  it("applies users, requests, monitored titles and seerrEnv.watchlists, and is idempotent", async () => {
    const first = await applySeerrImport(config);
    expect(first.users).toMatchObject({ created: 2, linked: 1, skipped: 1 });
    expect(first.users.errors.join()).toContain("conflict@example.com");
    expect(first.requests).toMatchObject({
      created: 3,
      updated: 1,
      monitored_added: 3,
      skipped: 1,
      skipped_4k: 1,
      blocklisted_titles: 0,
    });
    expect(first.watchlists).toMatchObject({
      supported: true,
      imported: 1,
      updated: 0,
      skipped: 0,
    });
    expect(first.watchlists.warnings[0]).toContain("only one watchlist");
    expect(addOrUpdateMock).toHaveBeenCalledTimes(3);
    expect(addOrUpdateMock.mock.calls[0]?.[0]).toMatchObject({
      tmdb_id: 200,
      type: "show",
      seasonChoice: {
        choice: { seasonMode: "pick", seasons: [1, 2] },
        monitorNewSeasons: true,
      },
    });
    expect(
      addOrUpdateMock.mock.calls.find((c) => c[0].tmdb_id === 800)?.[0],
    ).toMatchObject({
      tmdb_id: 800,
      type: "show",
      seasonChoice: {
        choice: { seasonMode: "pick", seasons: [1, 2] },
        monitorNewSeasons: true,
      },
    });

    const createdAdmin = state.users.find(
      (u) => u.email === "admin@example.com",
    );
    expect(createdAdmin).toMatchObject({
      isAdmin: true,
      seerrUserId: 1,
    });
    expect(state.baAccounts).toHaveLength(2);
    expect(
      state.users.find((u) => u.email === "viewer@example.com"),
    ).toMatchObject({ id: "rk-viewer", seerrUserId: 2 });
    expect(
      state.users.find((u) => u.email === "conflict@example.com"),
    ).toMatchObject({ id: "rk-other", seerrUserId: 99 });

    const byTmdb = new Map(state.mediaRequests.map((r) => [r.tmdbId, r]));
    expect(byTmdb.get(100)).toMatchObject({
      status: "pending",
      requestedById: "rk-viewer",
      title: "Pending Movie",
    });
    expect(byTmdb.get(200)).toMatchObject({
      status: "approved",
      libraryMediaId: expect.any(Number),
      requestedById: createdAdmin?.id,
      seasons: [1, 2],
    });
    expect(byTmdb.get(300)).toMatchObject({
      status: "available",
      requestedById: "rk-viewer",
      libraryMediaId: expect.any(Number),
    });
    expect(byTmdb.get(800)).toMatchObject({
      id: 1,
      requestedById: "rk-original",
      status: "approved",
      seasons: [1, 2],
      seasonMode: "pick",
      libraryMediaId: expect.any(Number),
    });
    expect(byTmdb.has(600)).toBe(false);
    expect(byTmdb.has(700)).toBe(false);
    expect(state.libraryMedia).toHaveLength(3);
    expect(state.watchlistItems).toHaveLength(1);
    expect(state.watchlistItems[0]).toMatchObject({
      userId: "rk-viewer",
      tmdbId: 500,
      mediaType: "movie",
      title: "Watch me",
    });

    const second = await applySeerrImport(config);
    expect(second.users).toMatchObject({ created: 0, linked: 0, skipped: 4 });
    expect(second.requests).toMatchObject({
      created: 0,
      updated: 4,
      monitored_added: 0,
      skipped: 1,
      skipped_4k: 1,
      blocklisted_titles: 0,
    });
    expect(second.watchlists).toMatchObject({
      supported: true,
      imported: 0,
      updated: 1,
      skipped: 0,
    });
    expect(second.watchlists.warnings[0]).toContain("only one watchlist");
    expect(state.users).toHaveLength(4);
    expect(state.mediaRequests).toHaveLength(4);
    expect(state.watchlistItems).toHaveLength(1);
    expect(state.libraryMedia).toHaveLength(3);
    expect(addOrUpdateMock).toHaveBeenCalledTimes(3);
  });
});

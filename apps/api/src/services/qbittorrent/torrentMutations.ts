import type { QbittorrentIntegrationConfig } from "./clientTypes";
import { qbFetchText } from "./clientFetch";

export type TorrentMutationResult = {
  enabled: boolean;
  connected: boolean;
  success: boolean;
  error?: string;
};

async function runTorrentMutation(
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  hash: string,
  fallbackError: string,
  send: (safeHash: string) => Promise<void>,
): Promise<TorrentMutationResult> {
  if (!enabled) return { enabled: false, connected: false, success: false };
  const safeHash = hash.trim();
  if (!safeHash) {
    return {
      enabled: true,
      connected: false,
      success: false,
      error: "Missing torrent hash",
    };
  }
  try {
    await send(safeHash);
    return { enabled: true, connected: true, success: true };
  } catch (error) {
    return {
      enabled: true,
      connected: false,
      success: false,
      error: error instanceof Error ? error.message : fallbackError,
    };
  }
}

export const setQbittorrentTorrentCategory = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string; category: string | null },
): Promise<TorrentMutationResult> =>
  runTorrentMutation(
    config,
    enabled,
    payload.hash,
    "Failed to update category",
    async (safeHash) => {
      const body = new URLSearchParams();
      body.set("hashes", safeHash);
      body.set("category", payload.category?.trim() ?? "");
      await qbFetchText(config, "/api/v2/torrents/setCategory", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    },
  );

export const setQbittorrentTorrentTags = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string; tags: string[]; previous_tags?: string[] | null },
): Promise<TorrentMutationResult> =>
  runTorrentMutation(
    config,
    enabled,
    payload.hash,
    "Failed to update tags",
    async (safeHash) => {
      const normalizeList = (list: string[] | null | undefined): string[] =>
        Array.isArray(list)
          ? list
              .map((tag) => (typeof tag === "string" ? tag.trim() : ""))
              .filter(Boolean)
              .slice(0, 50)
          : [];

      const nextTags = normalizeList(payload.tags);
      const prevTags = normalizeList(payload.previous_tags ?? null);

      if (prevTags.length > 0) {
        const removeBody = new URLSearchParams();
        removeBody.set("hashes", safeHash);
        removeBody.set("tags", prevTags.join(","));
        await qbFetchText(config, "/api/v2/torrents/removeTags", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: removeBody.toString(),
        });
      }

      if (nextTags.length > 0) {
        const addBody = new URLSearchParams();
        addBody.set("hashes", safeHash);
        addBody.set("tags", nextTags.join(","));
        await qbFetchText(config, "/api/v2/torrents/addTags", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: addBody.toString(),
        });
      }
    },
  );

export const deleteQbittorrentTorrent = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string; delete_files: boolean },
): Promise<TorrentMutationResult> =>
  runTorrentMutation(
    config,
    enabled,
    payload.hash,
    "Failed to delete torrent",
    async (safeHash) => {
      const body = new URLSearchParams();
      body.set("hashes", safeHash);
      body.set("deleteFiles", payload.delete_files ? "true" : "false");
      await qbFetchText(config, "/api/v2/torrents/delete", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    },
  );

// ponytail: qB 5.0 renamed pause→stop / resume→start. Try the 5.x path,
// fall back to the 4.x path on failure. Drop the fallback once 4.x is unsupported.
const toggleTorrentState = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string },
  paths: [primary: string, fallback: string],
  action: string,
): Promise<TorrentMutationResult> =>
  runTorrentMutation(
    config,
    enabled,
    payload.hash,
    `Failed to ${action} torrent`,
    async (safeHash) => {
      const body = new URLSearchParams();
      body.set("hashes", safeHash);
      const opts = {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      } as const;
      try {
        await qbFetchText(config, paths[0], opts);
      } catch {
        await qbFetchText(config, paths[1], opts);
      }
    },
  );

export const pauseQbittorrentTorrent = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string },
) =>
  toggleTorrentState(
    config,
    enabled,
    payload,
    ["/api/v2/torrents/stop", "/api/v2/torrents/pause"],
    "pause",
  );

export const resumeQbittorrentTorrent = (
  config: QbittorrentIntegrationConfig,
  enabled: boolean,
  payload: { hash: string },
) =>
  toggleTorrentState(
    config,
    enabled,
    payload,
    ["/api/v2/torrents/start", "/api/v2/torrents/resume"],
    "resume",
  );

import {
  connectionFailure,
  endpointLabel,
} from "@rawkoon/api/utils/describeError";
import {
  fetchMaindata,
  type MaindataDeps,
} from "@rawkoon/api/services/qbittorrent/clientFetch";
import { setLastMaindataSnapshot } from "@rawkoon/api/services/qbittorrent/clientSession";
import type { QbittorrentIntegrationConfig } from "@rawkoon/api/services/qbittorrent/clientTypes";
import {
  addQbittorrentMagnet,
  addQbittorrentTorrentFile,
} from "@rawkoon/api/services/qbittorrent/torrentAdd";
import {
  deleteQbittorrentTorrent,
  pauseQbittorrentTorrent,
  resumeQbittorrentTorrent,
} from "@rawkoon/api/services/qbittorrent/torrentMutations";
import { claimExistingQbTorrent } from "@rawkoon/api/services/qbittorrent/adoptExisting";
import { fetchQbittorrentTorrentFiles } from "@rawkoon/api/services/qbittorrent/torrentQueries";
import { normalizeQbState } from "./stateNormalize";
import {
  type AddTorrentInput,
  type DownloadClientAdapter,
  DownloadClientError,
  type NormalizedTorrent,
} from "./types";

const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

export function qbRawToNormalized(
  hash: string,
  raw: Record<string, unknown>,
): NormalizedTorrent {
  const contentPath = str(raw.content_path);
  return {
    hash,
    name: str(raw.name),
    state: normalizeQbState(str(raw.state)),
    progress: num(raw.progress),
    savePath: str(raw.save_path),
    contentPath: contentPath || null,
    seeds: num(raw.num_seeds),
    peers: num(raw.num_leechs),
    dlSpeed: num(raw.dlspeed),
    upSpeed: num(raw.upspeed),
    seedingTimeSecs:
      typeof raw.seeding_time === "number" ? raw.seeding_time : null,
    category: str(raw.category) || null,
    sizeBytes: num(raw.size),
    labels: str(raw.tags)
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean),
    ratio: typeof raw.ratio === "number" ? raw.ratio : null,
  };
}

/** Reads the sync server_state; null when the client can reach peers or the fields are missing. */
export function qbNetworkProblem(
  serverState: Record<string, unknown>,
): string | null {
  const status = serverState.connection_status;
  if (status === "disconnected") return "download client is disconnected";
  // Firewalled alone is normal without a forwarded port; with no DHT node and no
  // external address the client has reached nothing, e.g. it started before its VPN tunnel.
  if (
    status === "firewalled" &&
    serverState.dht_nodes === 0 &&
    serverState.last_external_address_v4 === "" &&
    (serverState.last_external_address_v6 ?? "") === ""
  ) {
    return "download client cannot reach any peer";
  }
  return null;
}

export function createQbittorrentAdapter(
  config: QbittorrentIntegrationConfig,
  deps?: { maindata?: MaindataDeps },
): DownloadClientAdapter {
  const fail = (message: string): never => {
    throw new DownloadClientError(message, "qbittorrent");
  };

  return {
    type: "qbittorrent",

    async testConnection() {
      try {
        await fetchMaindata(config, deps?.maindata);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "unreachable",
          ...connectionFailure(error, endpointLabel(config.website_url)),
        };
      }
    },

    async addTorrent(input: AddTorrentInput) {
      const tags = [input.tag];
      if (input.magnetOrUrl?.startsWith("magnet:")) {
        const result = await addQbittorrentMagnet(config, true, {
          magnet: input.magnetOrUrl,
          category: input.category ?? null,
          tags,
          save_path: input.savePath ?? null,
        });
        if (!result.success) fail(result.error ?? "magnet add failed");
      } else if (input.fileBuffer) {
        const file = new File(
          [input.fileBuffer],
          input.fileName ?? "torrent.torrent",
        );
        const result = await addQbittorrentTorrentFile(config, true, {
          torrent: file,
          category: input.category ?? null,
          tags,
          save_path: input.savePath ?? null,
        });
        if (!result.success) fail(result.error ?? "torrent add failed");
      } else {
        fail("addTorrent requires a magnet URI or torrent file");
      }
      return { hash: null };
    },

    async listTorrents() {
      const { torrents } = await fetchMaindata(config, deps?.maindata);
      return [...torrents].map(([hash, raw]) => qbRawToNormalized(hash, raw));
    },

    async networkProblem() {
      const { serverState } = await fetchMaindata(config, deps?.maindata);
      return qbNetworkProblem(serverState);
    },

    async getTorrent(hash: string) {
      const { torrents } = await fetchMaindata(config, deps?.maindata);
      const wanted = hash.toLowerCase();
      for (const [key, raw] of torrents) {
        if (key.toLowerCase() === wanted) return qbRawToNormalized(key, raw);
      }
      return null;
    },

    async listFiles(hash: string) {
      const files = await fetchQbittorrentTorrentFiles(config, hash);
      return files.length > 0 ? files : null;
    },

    async pause(hash: string) {
      const result = await pauseQbittorrentTorrent(config, true, { hash });
      if (!result.success) fail(result.error ?? "pause failed");
    },

    async resume(hash: string) {
      const result = await resumeQbittorrentTorrent(config, true, { hash });
      if (!result.success) fail(result.error ?? "resume failed");
    },

    async remove(hash: string, deleteData: boolean) {
      const result = await deleteQbittorrentTorrent(config, true, {
        hash,
        delete_files: deleteData,
      });
      // A list read before this call can't tell whether the torrent is still there.
      setLastMaindataSnapshot(null);
      if (!result.success) fail(result.error ?? "delete failed");
    },

    claimExisting: (opts) => claimExistingQbTorrent(config, opts),
  };
}

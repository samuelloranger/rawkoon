import type {
  IndexerManagerAdapter,
  IndexerSearchParams,
  IndexerWarning,
  NormalizedRelease,
  NormalizedIndexer,
  ReleaseTokenResolution,
  SearchResult,
} from "./types";
import { parsePublishDate } from "./publishDate";
import { httpUrlOrNull } from "./httpUrl";
import type { IndexerIntegrationConfig } from "../../utils/integrations/types";
import { randomUUID } from "crypto";
import { HttpStatusError } from "@rawkoon/api/utils/describeError";

const RELEASE_TTL_MS = 10 * 60 * 1000;

const releasePayloads = new Map<
  string,
  {
    url: string;
    isMagnet: boolean;
    title: string;
    indexer: string | null;
    sizeBytes: number | null;
    expiresAt: number;
  }
>();

function cleanupExpired() {
  const now = Date.now();
  for (const [token, entry] of releasePayloads.entries()) {
    if (entry.expiresAt <= now) releasePayloads.delete(token);
  }
}

// Sweep on a timer too — store/take may go idle after a burst, leaving expired
// entries pinned. unref so this never keeps the process alive.
setInterval(cleanupExpired, RELEASE_TTL_MS).unref?.();

function storeDownloadUrl(
  url: string,
  isMagnet: boolean,
  title: string,
  indexer: string | null,
  sizeBytes: number | null,
): string {
  cleanupExpired();
  const token = randomUUID();
  releasePayloads.set(token, {
    url,
    isMagnet,
    title,
    indexer,
    sizeBytes,
    expiresAt: Date.now() + RELEASE_TTL_MS,
  });
  return token;
}

function takeDownloadUrl(token: string): {
  url: string;
  isMagnet: boolean;
  title: string;
  indexer: string | null;
  sizeBytes: number | null;
} | null {
  cleanupExpired();
  const entry = releasePayloads.get(token);
  if (!entry) return null;
  releasePayloads.delete(token);
  return {
    url: entry.url,
    isMagnet: entry.isMagnet,
    title: entry.title,
    indexer: entry.indexer,
    sizeBytes: entry.sizeBytes,
  };
}

const JACKETT_PRIVACY: Record<string, string> = {
  public: "public",
  "semi-private": "semiPrivate",
  private: "private",
};

/**
 * Configured indexers from Jackett's torznab t=indexers XML. The <type> element
 * carries public / semi-private / private; a missing one counts as private.
 */
export function parseJackettIndexers(xml: string): NormalizedIndexer[] {
  const blocks = [
    ...xml.matchAll(/<indexer id="([^"]+)"[^>]*>([\s\S]*?)<\/indexer>/g),
  ];
  const indexers: NormalizedIndexer[] = [];
  for (const [, slug, body] of blocks) {
    const title = body.match(/<title>([^<]+)<\/title>/)?.[1];
    if (!title) continue;
    const type = body.match(/<type>([^<]+)<\/type>/)?.[1]?.trim() ?? "";
    indexers.push({
      id: indexers.length,
      slug,
      name: title,
      protocol: "torrent",
      enabled: true,
      privacy: JACKETT_PRIVACY[type] ?? "private",
    });
  }
  return indexers.sort((a, b) => a.name.localeCompare(b.name));
}

// Jackett gives each indexer its own 20-30 s budget; 30 s covers that plus the
// hop to Jackett, so a tracker that answers slowly but correctly still counts.
const INDEXER_SEARCH_TIMEOUT_MS = 30_000;
// The `all` fallback waits on every indexer at once, so it gets more room.
const ALL_SEARCH_TIMEOUT_MS = 45_000;
const INDEXER_LIST_TTL_MS = 60_000;

function describeFetchError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === "TimeoutError") {
    return `no answer within ${Math.round(timeoutMs / 1000)} s`;
  }
  return err instanceof Error ? err.message : String(err);
}

export class JackettAdapter implements IndexerManagerAdapter {
  readonly name = "jackett" as const;
  private readonly config: IndexerIntegrationConfig;
  private readonly indexerTimeoutMs: number;
  private indexerList: {
    promise: Promise<NormalizedIndexer[]>;
    at: number;
  } | null = null;

  constructor(
    config: IndexerIntegrationConfig,
    indexerTimeoutMs = INDEXER_SEARCH_TIMEOUT_MS,
  ) {
    this.config = config;
    this.indexerTimeoutMs = indexerTimeoutMs;
  }

  /**
   * Query each configured indexer on its own request and merge the answers.
   * A single `indexers/all` request waits for the slowest tracker, so one dead
   * tracker pushed the whole search past the timeout and lost every result.
   * Per-indexer requests cost a failing tracker only its own results plus a
   * warning naming it.
   */
  async search(params: IndexerSearchParams): Promise<SearchResult> {
    const indexers = await this.searchableIndexers();
    if (indexers.length === 0) {
      // No list means Jackett is down, the key is wrong or nothing is
      // configured; the `all` request reports which as a connection warning.
      return this.searchAll(params);
    }

    const results = await Promise.all(
      indexers.map((indexer) => this.searchIndexer(indexer, params)),
    );
    return {
      releases: results.flatMap((r) => r.releases),
      indexerWarnings: results.flatMap((r) => r.indexerWarnings),
    };
  }

  /**
   * The configured indexer list, shared by the searches a season or
   * complete-series lookup fires at once. An empty list (Jackett unreachable)
   * is not kept, so the next search asks again.
   */
  private searchableIndexers(): Promise<NormalizedIndexer[]> {
    const cached = this.indexerList;
    if (cached && Date.now() - cached.at < INDEXER_LIST_TTL_MS) {
      return cached.promise;
    }
    const promise = this.getIndexers().then((list) => {
      if (list.length === 0 && this.indexerList?.promise === promise) {
        this.indexerList = null;
      }
      return list;
    });
    this.indexerList = { promise, at: Date.now() };
    return promise;
  }

  private async searchIndexer(
    indexer: NormalizedIndexer,
    params: IndexerSearchParams,
  ): Promise<SearchResult> {
    const { slug } = indexer;
    const url = this.searchUrl(slug, params);
    const warn = (error: string): SearchResult => {
      console.warn(
        `[JackettAdapter] search failed for indexer "${slug}": ${error}`,
      );
      return {
        releases: [],
        indexerWarnings: [{ id: slug, name: indexer.name, error }],
      };
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(this.indexerTimeoutMs),
      });
    } catch (err) {
      return warn(describeFetchError(err, this.indexerTimeoutMs));
    }
    if (!res.ok) return warn(`Jackett returned HTTP ${res.status}`);

    try {
      return this.parseSearchBody(await res.json());
    } catch (err) {
      return warn(describeFetchError(err, this.indexerTimeoutMs));
    }
  }

  private async searchAll(params: IndexerSearchParams): Promise<SearchResult> {
    const url = this.searchUrl("all", params);
    let failure = "";
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(ALL_SEARCH_TIMEOUT_MS),
    }).catch((err: unknown) => {
      failure = describeFetchError(err, ALL_SEARCH_TIMEOUT_MS);
      return null;
    });

    // Surface a whole-Jackett connectivity/auth failure as a warning so it
    // reaches the UI instead of looking like an empty (but successful) search.
    if (!res) {
      console.error(
        `[JackettAdapter] search could not reach Jackett at ${this.config.website_url}: ${failure}`,
      );
      return { releases: [], indexerWarnings: [this.connectionWarning(null)] };
    }
    if (!res.ok) {
      console.error(
        `[JackettAdapter] search returned HTTP ${res.status} from ${this.config.website_url}`,
      );
      return {
        releases: [],
        indexerWarnings: [this.connectionWarning(res.status)],
      };
    }

    return this.parseSearchBody(await res.json().catch(() => null));
  }

  private searchUrl(indexerPath: string, params: IndexerSearchParams): string {
    const url = new URL(
      `/api/v2.0/indexers/${encodeURIComponent(indexerPath)}/results`,
      this.config.website_url,
    );
    url.searchParams.set("apikey", this.config.api_key);

    if (params.query) {
      url.searchParams.set("Query", params.query);
    }

    // Books and audiobooks both query 7000 + 3000: trackers file them
    // interchangeably (a real audiobook came back under 7000), so kind is
    // derived from the parsed release format rather than the category.
    if (params.mediaType === "movie") {
      url.searchParams.append("Category[]", "2000");
    } else if (
      params.mediaType === "book" ||
      params.mediaType === "audiobook"
    ) {
      url.searchParams.append("Category[]", "7000");
      url.searchParams.append("Category[]", "3000");
    } else if (params.mediaType === "tv" || params.type === "tvsearch") {
      url.searchParams.append("Category[]", "5000");
    }

    if (params.tmdbId != null) {
      url.searchParams.set("tmdbid", String(params.tmdbId));
    }
    return url.toString();
  }

  /** Releases plus Jackett's per-indexer errors from a results response. */
  private parseSearchBody(body: unknown): SearchResult {
    const record =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;

    const results = Array.isArray(record?.Results)
      ? record.Results
      : Array.isArray(body)
        ? body
        : [];

    const releases = (results as Record<string, unknown>[])
      .map((raw) => this.normalizeRelease(raw))
      .filter((r): r is NormalizedRelease => r !== null);

    const indexerWarnings: IndexerWarning[] = [];
    if (Array.isArray(record?.Indexers)) {
      for (const idx of record.Indexers as Record<string, unknown>[]) {
        if (
          typeof idx === "object" &&
          idx !== null &&
          idx.Status === 1 &&
          typeof idx.Error === "string" &&
          idx.Error.trim()
        ) {
          indexerWarnings.push({
            id:
              typeof idx.ID === "string"
                ? idx.ID
                : typeof idx.Id === "string"
                  ? idx.Id
                  : "unknown",
            name:
              typeof idx.Name === "string"
                ? idx.Name
                : typeof idx.ID === "string"
                  ? idx.ID
                  : "unknown",
            error: idx.Error.trim(),
          });
        }
      }
    }

    return { releases, indexerWarnings };
  }

  /** Build a UI-visible warning for a whole-Jackett connectivity/auth failure. */
  private connectionWarning(status: number | null): IndexerWarning {
    const auth = status === 401 || status === 403;
    const error = auth
      ? `Jackett rejected the request (HTTP ${status}) — check the API key in Settings.`
      : status != null
        ? `Jackett returned HTTP ${status} — check the Jackett server.`
        : `Could not reach Jackett at ${this.config.website_url} — check that it is running and the URL is correct.`;
    return { id: "jackett-connection", name: "Jackett", error };
  }

  async getIndexers(opts?: { strict?: boolean }): Promise<NormalizedIndexer[]> {
    // Use the Torznab t=indexers endpoint — returns configured indexers instantly
    // without triggering a search, so down/slow indexers can't cause a timeout.
    const url = new URL(
      "/api/v2.0/indexers/all/results/torznab/api",
      this.config.website_url,
    );
    url.searchParams.set("apikey", this.config.api_key);
    url.searchParams.set("t", "indexers");
    url.searchParams.set("configured", "true");

    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(10_000),
    }).catch((error) => {
      if (opts?.strict) throw error;
      return null;
    });

    if (!res?.ok) {
      if (opts?.strict && res) throw new HttpStatusError(res.status);
      return [];
    }

    const text = await res.text().catch(() => null);
    if (!text) return [];
    // Torznab reports a bad key as 200 + <error code="100">.
    if (opts?.strict && /<error\s[^>]*code="10[0-9]"/.test(text)) {
      throw new HttpStatusError(401);
    }

    return parseJackettIndexers(text);
  }

  async fetchRss(
    slugs: string[],
    categories: string[] = ["2000", "5000"],
  ): Promise<NormalizedRelease[]> {
    const results = await Promise.all(
      slugs.map((slug) => this.fetchOneRss(slug, categories)),
    );
    return results.flat();
  }

  private async fetchOneRss(
    slug: string,
    categories: string[],
  ): Promise<NormalizedRelease[]> {
    try {
      const url = new URL(
        `/api/v2.0/indexers/${slug}/results`,
        this.config.website_url,
      );
      url.searchParams.set("apikey", this.config.api_key);
      for (const category of categories) {
        url.searchParams.append("Category[]", category);
      }
      const res = await fetch(url.toString(), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      }).catch((err: unknown) => {
        console.warn(
          `[JackettAdapter] fetchRss failed for indexer "${slug}": ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
      if (!res) return [];
      if (!res.ok) {
        console.warn(
          `[JackettAdapter] fetchRss non-OK response for indexer "${slug}": ${res.status}`,
        );
        return [];
      }
      const body = (await res.json().catch(() => null)) as unknown;
      const record =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : null;
      const results = Array.isArray(record?.Results) ? record.Results : [];
      return (results as Record<string, unknown>[])
        .map((raw) => this.normalizeRelease(raw))
        .filter((r): r is NormalizedRelease => r !== null);
    } catch (err) {
      console.warn(
        `[JackettAdapter] fetchRss unexpected error for indexer "${slug}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  async grabRelease(token: string): Promise<ReleaseTokenResolution> {
    const stored = takeDownloadUrl(token);
    if (!stored) {
      return { success: false, error: "Release token expired or not found" };
    }

    if (stored.isMagnet) {
      return {
        success: true,
        magnetUrl: stored.url,
        title: stored.title,
        indexer: stored.indexer,
        sizeBytes: stored.sizeBytes,
      };
    }
    return {
      success: true,
      downloadUrl: stored.url,
      title: stored.title,
      indexer: stored.indexer,
      sizeBytes: stored.sizeBytes,
    };
  }

  storeReleaseToken(release: NormalizedRelease): string | null {
    const url = release.magnetUrl ?? release.downloadUrl;
    if (!url) return null;
    return storeDownloadUrl(
      url,
      url.startsWith("magnet:"),
      release.title,
      release.indexer,
      release.sizeBytes,
    );
  }

  private normalizeRelease(
    raw: Record<string, unknown>,
  ): NormalizedRelease | null {
    const title = toString(raw.Title) || toString(raw.title);
    const guid =
      toString(raw.Guid) || toString(raw.guid) || toString(raw.Link) || title;
    if (!guid || !title) return null;

    const magnetUrl =
      toString(raw.MagnetUri) || toString(raw.magnetUri) || null;
    const link = toString(raw.Link) || toString(raw.link) || null;
    const downloadUrl = link && !link.startsWith("magnet:") ? link : null;

    const trackerName = toString(raw.Tracker) || toString(raw.tracker) || null;

    const infoHash =
      toString(raw.InfoHash) ||
      toString(raw.infoHash) ||
      (magnetUrl ? extractInfoHash(magnetUrl) : null);

    const dvf = toNumber(raw.DownloadVolumeFactor);

    return {
      guid,
      title,
      indexer: trackerName,
      indexerId: null,
      languages: [],
      protocol: "torrent",
      sizeBytes: toNumber(raw.Size) ?? toNumber(raw.size) ?? null,
      age: null,
      publishedAt: parsePublishDate(raw.PublishDate ?? raw.publishDate),
      seeders: toNumber(raw.Seeders) ?? toNumber(raw.seeders) ?? null,
      leechers: toNumber(raw.Peers) ?? toNumber(raw.peers) ?? null,
      rejected: false,
      rejections: [],
      infoUrl: httpUrlOrNull(toString(raw.Details) || toString(raw.details)),
      downloadUrl,
      magnetUrl,
      infoHash,
      tmdbId: toNumber(raw.TMDb) ?? toNumber(raw.tmdb) ?? null,
      freeleech: dvf === 0,
    };
  }
}

function toString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t || null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function extractInfoHash(magnet: string): string | null {
  const m = /btih:([a-fA-F0-9]{40})/i.exec(magnet);
  return m ? m[1].toLowerCase() : null;
}

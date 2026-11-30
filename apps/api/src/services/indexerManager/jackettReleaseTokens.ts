import { randomUUID } from "crypto";

// Download targets for Jackett releases, keyed by the token handed to the UI.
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

export function storeDownloadUrl(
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

export function takeDownloadUrl(token: string): {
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

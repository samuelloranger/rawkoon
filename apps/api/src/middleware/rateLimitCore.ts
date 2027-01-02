import {
  getRequestSession,
  isInnerRequest,
} from "@rawkoon/api/middleware/auth";
import { HOUR_MS, MINUTE_MS } from "@rawkoon/shared/units";

/**
 * Rate-limit policy (windows, maxes, messages, skip predicates, client IP)
 * shared by the limiters in middleware/hono/rateLimit.ts, so they enforce the
 * same rules from one source.
 *
 * The `skip` predicates are pure `Request → boolean`; only the key generator
 * needs the connecting IP.
 */

export const RATE_LIMIT_WINDOW_MS = HOUR_MS;
export const GLOBAL_RATE_LIMIT_MAX = 1000;
export const STRICT_AUTH_RATE_LIMIT_MAX = 30;

export const GLOBAL_RATE_LIMIT_MESSAGE =
  "Too many requests. Please try again later.";
export const STRICT_AUTH_RATE_LIMIT_MESSAGE =
  "Too many authentication attempts. Please try again later.";

export function isPrivatePeer(addr: string): boolean {
  const a = addr.replace(/^::ffff:/i, "").toLowerCase();
  if (
    a === "::1" ||
    a.startsWith("fc") ||
    a.startsWith("fd") ||
    a.startsWith("fe80")
  )
    return true;
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  return (
    x === 10 ||
    x === 127 ||
    (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168)
  );
}

export function clientIp(
  req: Request,
  fallbackAddr: string | undefined,
): string {
  // The leftmost X-Forwarded-For entry is trusted, so the proxy in front must overwrite that header, not append to it.
  // Forwarded headers are only believable from a local proxy; a direct peer can forge them.
  if (!fallbackAddr || isPrivatePeer(fallbackAddr)) {
    return (
      req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
      req.headers.get("x-real-ip") ||
      fallbackAddr ||
      "unknown"
    );
  }
  return fallbackAddr;
}

function hasAuthCredential(req: Request): boolean {
  const cookie = req.headers.get("cookie") ?? "";
  if (cookie.includes("better-auth.session_token")) return true;
  const authorization = req.headers.get("authorization") ?? "";
  if (authorization.toLowerCase().startsWith("bearer ")) return true;
  return Boolean(req.headers.get("x-api-key"));
}

/**
 * Global limiter skip: authenticated requests (cookie session, Bearer, or a
 * valid x-api-key) and HMAC-granted chapter content bypass the anonymous IP
 * bucket entirely.
 */
export async function globalRateLimitSkip(req: Request): Promise<boolean> {
  // In-process MCP tool dispatches carry no credential headers by design;
  // they are throttled per key by the MCP limiter, never by the anonymous
  // IP bucket (one key at 60 reads/min would exhaust it for everyone).
  if (isInnerRequest(req)) return true;

  const path = new URL(req.url).pathname;
  if (/^\/api\/books\/files\/\d+\/content$/.test(path)) return true;

  if (!hasAuthCredential(req)) return false;
  try {
    const session = await getRequestSession(req);
    if (session !== null) return true;
  } catch {
    // fall through to x-api-key verify for Labby-style keys
  }
  // x-api-key first; some MCP clients (Codex) only send the key as a Bearer
  // token, so offer it to verifyApiKey too — a session bearer never reaches here.
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const apiKey = req.headers.get("x-api-key") ?? bearer ?? null;
  if (!apiKey) return false;
  try {
    const { apiKeyApi } = await import("@rawkoon/api/lib/apiKeyApi");
    const { valid } = await apiKeyApi.verifyApiKey({ body: { key: apiKey } });
    return valid;
  } catch {
    return false;
  }
}

export const JELLYFIN_SESSION_PATH = "/api/jellyfin/session";
export const JELLYFIN_LINK_PATH = "/api/profile/jellyfin";

/** TV clients re-exchange on their own, so they get a bucket apart from sign-in. */
export function strictAuthRateLimitBucket(req: Request): string {
  return new URL(req.url).pathname === JELLYFIN_SESSION_PATH
    ? "ip_jellyfin"
    : "ip_auth";
}

/** Strict limiter applies only to sign-in / sign-up / accept-invitation / Jellyfin session. */
export function strictAuthRateLimitSkip(req: Request): boolean {
  const path = new URL(req.url).pathname;
  const isSignIn = path.startsWith("/api/auth/sign-in");
  const isSignUp = path.startsWith("/api/auth/sign-up");
  const isAcceptInvitation = path === "/api/auth/accept-invitation";
  const isJellyfinSession = path === JELLYFIN_SESSION_PATH;
  // Linking takes a Jellyfin password, so it gets the sign-in limiter.
  const isJellyfinLink = path === JELLYFIN_LINK_PATH && req.method === "POST";
  return !(
    isSignIn ||
    isSignUp ||
    isAcceptInvitation ||
    isJellyfinSession ||
    isJellyfinLink
  );
}

export const JELLYFIN_USERNAME_RATE_LIMIT_WINDOW_MS = 15 * MINUTE_MS;
export const JELLYFIN_USERNAME_RATE_LIMIT_MAX = 10;
export const JELLYFIN_USERNAME_RATE_LIMIT_MESSAGE =
  "Too many sign-in attempts for this Jellyfin user. Please try again later.";

const JELLYFIN_SIGN_IN_PATH = "/api/auth/sign-in/jellyfin";

/** Per-username limiter covers the two endpoints that check a Jellyfin password. */
export function jellyfinUsernameRateLimitSkip(req: Request): boolean {
  if (req.method !== "POST") return true;
  const path = new URL(req.url).pathname;
  return path !== JELLYFIN_SIGN_IN_PATH && path !== JELLYFIN_LINK_PATH;
}

/** Bucket key from the request body, so one username can't be guessed across many IPs. */
export async function jellyfinUsernameRateLimitKey(
  req: Request,
  fallback: string,
): Promise<string> {
  try {
    const body = (await req.clone().json()) as { username?: unknown };
    if (typeof body.username === "string" && body.username.trim()) {
      return `jf_user:${body.username.trim().toLowerCase()}`;
    }
  } catch {
    // Unparseable bodies are rejected by validation; keep them on the IP bucket.
  }
  return `jf_user_ip:${fallback}`;
}

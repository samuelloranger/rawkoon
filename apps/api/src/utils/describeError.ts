import type { ConnectionCause, ConnectionFailure } from "@rawkoon/shared/types";

/**
 * One-line, credential-free causes for failed probes. Doctor summaries must
 * name the real problem, but never echo an API key, a password, or a URL with
 * credentials — `endpointLabel` and the redaction in the fallback keep that
 * guarantee even when an error message contains them.
 */

/** Thrown by doctor probes when an endpoint answered, but not with a 2xx. */
export class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = "HttpStatusError";
  }
}

/** "host:port" of a configured URL — never credentials. */
export function endpointLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return "the configured address";
  }
}

/** "webhook" targets authenticate by URL/token, so their wording never mentions an API key. */
export type TargetKind = "service" | "webhook";

function httpSummary(status: number, kind: TargetKind = "service"): string {
  if (status === 401 || status === 403) {
    return kind === "webhook"
      ? `the webhook URL or token was rejected (HTTP ${status})`
      : `the server rejected the request (HTTP ${status}) — the API key is likely invalid`;
  }
  if (status === 404) {
    return kind === "webhook"
      ? "the server answered 404 — the webhook URL is wrong or was deleted"
      : "the server answered 404 — the base URL or path is wrong";
  }
  if (status === 429) {
    return "the server rate-limited the request (HTTP 429)";
  }
  if (status >= 500) {
    return `the server errored (HTTP ${status})`;
  }
  return `the server answered HTTP ${status}`;
}

// fetch and the database driver wrap the interesting error in `cause`; walk the chain.
function causes(error: unknown, depth = 5): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  while (current && chain.length <= depth) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

/** Reduces every URL to scheme://host (paths carry webhook tokens) and strips bare key=value secrets. */
function redact(text: string): string {
  return text
    .replace(
      /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s@/]*@)?([^\s/?#"'<>)]+)[^\s"'<>)]*/gi,
      (_m, scheme: string, host: string) => `${scheme}${host}/…`,
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s@/:]+:[^\s@/]+@/gi, "$1***@")
    .replace(/\b(api_key|apikey|access_token|token)=([^&\s"']+)/gi, "$1=***");
}

function shortMessage(text: string, max = 120): string {
  const clean = redact(text).replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

// Prefixes our own dispatchers use for "<name> <status>: <body>".
const STATUS_IN_MESSAGE =
  /(?:\bHTTP |^(?:ntfy|telegram|discord|gotify|pushover|slack|webhook) )(\d{3})\b/;

type Diagnosis = { cause: ConnectionCause; text: string };

function diagnose(error: unknown, kind: TargetKind = "service"): Diagnosis {
  for (const cause of causes(error)) {
    if (cause instanceof HttpStatusError) return fromStatus(cause.status, kind);
    const e = cause as { name?: unknown; message?: unknown; code?: unknown };
    const name = typeof e.name === "string" ? e.name : "";
    const message = typeof e.message === "string" ? e.message : "";
    const code = typeof e.code === "string" ? e.code : "";

    if (
      name === "TimeoutError" ||
      code === "ETIMEDOUT" ||
      /\btimed out\b/i.test(message)
    ) {
      return { cause: "timeout", text: "timed out" };
    }
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
      return {
        cause: "dns",
        text: "DNS lookup failed — the hostname does not resolve",
      };
    }
    if (code === "ECONNREFUSED") {
      return {
        cause: "refused",
        text: "connection refused — nothing is listening on that host and port",
      };
    }
    if (code === "ECONNRESET") {
      return { cause: "unknown", text: "the connection was reset mid-request" };
    }
    if (code === "ENETUNREACH" || code === "EHOSTUNREACH") {
      return {
        cause: "unknown",
        text: "no route to that host from this container",
      };
    }
    if (code === "EACCES" || code === "EPERM") {
      return { cause: "unknown", text: "the OS denied permission" };
    }
    if (
      code.startsWith("ERR_TLS") ||
      code.includes("CERT") ||
      /certificate/i.test(message)
    ) {
      return {
        cause: "tls",
        text: `TLS handshake failed (${shortMessage(message)})`,
      };
    }
    if (name === "AbortError") {
      return {
        cause: "unknown",
        text: "the request was aborted before it finished",
      };
    }
    // Our adapters and dispatchers flatten HTTP failures into text: "... failed: HTTP 401", "ntfy 401: ...".
    const status = STATUS_IN_MESSAGE.exec(message)?.[1];
    if (status) return fromStatus(Number(status), kind);
    if (
      /\b(auth(entication)? failed|unauthorized|forbidden)\b/i.test(message)
    ) {
      return { cause: "auth", text: "the server rejected the credentials" };
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return { cause: "unknown", text: shortMessage(message) || "unknown error" };
}

function fromStatus(status: number, kind: TargetKind = "service"): Diagnosis {
  return {
    cause: status === 401 || status === 403 ? "auth" : "http",
    text: httpSummary(status, kind),
  };
}

/** Classifies a probe error into a plain-English cause (DNS, refused, timeout, TLS, HTTP…). */
export function describeError(error: unknown): string {
  return diagnose(error).text;
}

/** A stable cause plus a message naming `target` (a host:port or service name), for "Test connection" results. */
export function connectionFailure(
  error: unknown,
  target: string,
  kind: TargetKind = "service",
): ConnectionFailure {
  const { cause, text } = diagnose(error, kind);
  return { cause, message: `Could not connect to ${target}: ${text}` };
}

export function statusFailure(status: number, target: string) {
  return connectionFailure(new HttpStatusError(status), target);
}

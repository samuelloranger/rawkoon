/**
 * Keeps a post-login redirect inside the app: a single leading slash and no
 * backslashes or control characters, which some URL parsers treat as "//".
 */
export function safeRedirect(target: string | undefined): string {
  if (!target || !target.startsWith("/") || target.startsWith("//")) return "/";
  if (/[\\\u0000-\u001f\u007f]/.test(target)) return "/";
  // Dot segments can collapse into "//host", e.g. "/.//evil.example".
  if (new URL(target, "http://app.invalid").pathname.startsWith("//"))
    return "/";
  return target;
}

/** The SSO callbackURL: the safe redirect when better-auth accepts it, else "/". */
export function ssoCallbackUrl(target: string | undefined): string {
  const url = new URL(safeRedirect(target), "http://app.invalid");
  // better-auth answers 403 to the SSO start for encoded separators in the path.
  if (/%2f|%5c/i.test(url.pathname)) return "/";
  // Encoded: the server's Location header cannot carry characters like "漢".
  return url.pathname + url.search + url.hash;
}

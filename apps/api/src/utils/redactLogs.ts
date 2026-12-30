/**
 * Keeps credentials taken from a request URL out of the log. A failed `fetch`
 * carries its whole URL, and many providers take the key there. Importing this
 * module wraps `console`, so no call site has to remember.
 */

// Group 1 is what stays; the rest of each match is the credential.
const CREDENTIALS = [
  // Query parameters: api_key, apikey, api-key, key, token, passkey, password…
  /([?&;][\w.-]*(?:key|token|pass|password|passwd|secret)=)[^&\s"'<>]+/gi,
  // user:password@ (or token@) in a URL.
  /(:\/\/)[^\s/?#"'<>]+(?=@)/g,
  // Providers that take the token in the path: Telegram, Discord, Slack.
  /(\/bot)\d+:[\w-]+/g,
  /(\/webhooks\/\d+\/)[^/?\s"'<>]+/g,
  /(hooks\.slack\.com\/(?:services|triggers|workflows)\/)[^?\s"'<>]+/g,
];

export const redactCredentials = (text: string): string =>
  CREDENTIALS.reduce(
    (out, pattern) => out.replace(pattern, "$1[redacted]"),
    text,
  );

/** The argument itself, or its redacted printout when it holds a credential. */
function redactLogArg(arg: unknown): unknown {
  if (typeof arg === "string") return redactCredentials(arg);
  if (typeof arg !== "object" || arg === null) return arg;
  // A URL object prints its query a second time, under searchParams.
  const text = arg instanceof URL ? arg.href : Bun.inspect(arg);
  const clean = redactCredentials(text);
  return clean === text ? arg : clean;
}

for (const method of ["debug", "log", "info", "warn", "error"] as const) {
  const write = console[method].bind(console);
  console[method] = (...args: unknown[]) => write(...args.map(redactLogArg));
}

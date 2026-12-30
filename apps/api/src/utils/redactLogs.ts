/**
 * Keeps credentials taken from a request URL out of the log. A failed `fetch`
 * carries its whole URL, and many providers take the key there. Importing this
 * module wraps `console`, so no call site has to remember.
 */

// Group 1 is what stays; the rest of each match is the credential.
// A value never ends in `\`, which would break the escaping of a quote after it.
const CREDENTIALS = [
  // Query parameters: api_key, apikey, api-key, key, token, passkey, password…
  /([?&;][\w.-]*(?:key|token|pass|password|passwd|secret)=)[^&\s"'<>]*[^&\s"'<>\\]/gi,
  // user:password@ (or token@) in a URL.
  /(:\/\/)[^\s/?#"'<>]+(?=@)/g,
  // Providers that take the token in the path: Telegram, Discord, Slack.
  /(\/bot)\d+:[\w-]+/g,
  /(\/webhooks\/\d+\/)[^/?\s"'<>]*[^/?\s"'<>\\]/g,
  /(hooks\.slack\.com\/(?:services|triggers|workflows)\/)[^?\s"'<>]*[^?\s"'<>\\]/g,
  // How Bun prints a URL object's userinfo: username, then password.
  /(\busername: (["']))(?:\\.|(?!\2)[^\\\n])+(?=\2,\s*password:)/g,
  /(\bpassword: (["']))(?:\\.|(?!\2)[^\\\n])+(?=\2)/g,
  // How it prints URLSearchParams entries: 'key' => 'v', or "key": "v".
  /((["'])[\w.-]*(?:key|token|pass|password|passwd|secret)\2(?::| =>) (["']))(?:\\.|(?!\3)[^\\\n])+(?=\3)/gi,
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
  // console's own depth: going deeper would print what it keeps folded.
  const text = Bun.inspect(arg, { depth: 2 });
  const clean = redactCredentials(text);
  return clean === text ? arg : clean;
}

for (const method of ["debug", "log", "info", "warn", "error"] as const) {
  const write = console[method].bind(console);
  console[method] = (...args: unknown[]) => write(...args.map(redactLogArg));
}

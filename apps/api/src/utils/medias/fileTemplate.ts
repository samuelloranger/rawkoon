const COLON_RE = /:/g;
const INVALID_FILE_CHARS = /[/\\*?"<>|]/g;
// Marks where a token rendered empty, so only the space it leaves behind is cleaned.
const EMPTY_TOKEN = "\uE000";

/** Remove characters unsafe in path segments, matching Sonarr/Radarr's colon convention */
export function sanitizeFilenamePart(part: string): string {
  return part
    .replace(COLON_RE, " -")
    .replace(INVALID_FILE_CHARS, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function sanitizePathTemplateOutput(rendered: string): string {
  return rendered
    .split("/")
    .map((s) => sanitizeFilenamePart(s))
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
}

function padNum(n: number, width: number): string {
  return String(Math.trunc(n)).padStart(width, "0");
}

function replaceBraceTokens(
  template: string,
  vars: Record<string, string | number | null | undefined>,
): string {
  return template.replace(/\{([^}]+)\}/g, (_, raw: string) => {
    const trimmed = raw.trim();
    const colon = trimmed.indexOf(":");
    let key = trimmed;
    let pad: number | null = null;
    if (colon !== -1) {
      key = trimmed.slice(0, colon).trim();
      const padStr = trimmed.slice(colon + 1).trim();
      const p = parseInt(padStr.replace(/^0+/, "") || padStr, 10);
      if (Number.isFinite(p) && p > 0) pad = p;
    }
    const v = vars[key];
    if (v == null || v === "") return EMPTY_TOKEN;
    if (typeof v === "number" && pad != null) return padNum(v, pad);
    return String(v);
  });
}

function collapseTemplateNoise(s: string): string {
  return (
    s
      // "{source}{codec}" leaves the same single gap as one token.
      .replace(/\uE000{2,}/g, EMPTY_TOKEN)
      // "[1080p {source}]" -> "[1080p]"; padding the template wrote stays.
      .replace(/(?:\s+\uE000)+(?=[\])])/g, "")
      .replace(/(?<=[[(])(?:\uE000\s+)+/g, "")
      .replaceAll(EMPTY_TOKEN, "")
      .replace(/\[\s*\]/g, "")
      .replace(/\(\s*\)/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/^\s+-\s+|\s+-\s+$/g, "")
      .trim()
  );
}

export function renderMovieTemplate(
  template: string,
  data: {
    title: string;
    year: number | null;
    resolution: string | null;
    source: string | null;
    codec: string | null;
    ext: string;
  },
): string {
  const stem = replaceBraceTokens(template, {
    title: data.title,
    year: data.year,
    resolution: data.resolution,
    source: data.source,
    codec: data.codec,
    ext: data.ext.replace(/^\./, ""),
  });
  return sanitizeFilenamePart(collapseTemplateNoise(stem));
}

export function renderEpisodeTemplate(
  template: string,
  data: {
    show: string;
    season: number;
    episode: number;
    title: string | null;
    resolution: string | null;
    source: string | null;
    ext: string;
  },
): string {
  const stem = replaceBraceTokens(template, {
    show: data.show,
    season: data.season,
    episode: data.episode,
    title: data.title ?? "Episode",
    resolution: data.resolution,
    source: data.source,
    ext: data.ext.replace(/^\./, ""),
  });
  return sanitizePathTemplateOutput(collapseTemplateNoise(stem));
}

/**
 * Render a book or audiobook path template.
 *
 * Unlike the movie and episode renderers, this produces a PATH (the defaults
 * contain `/`), so it sanitizes per segment rather than as one filename.
 *
 * Multi-track audiobooks deliberately keep their original filenames inside the
 * rendered directory — renaming dozens of tracks risks destroying playback
 * order for downstream players, so the directory is the unit worth controlling.
 */
export function renderBookTemplate(
  template: string,
  data: {
    author: string | null;
    title: string;
    year: number | null;
    format: string | null;
    language: string | null;
  },
): string {
  const rendered = replaceBraceTokens(template, {
    author: data.author,
    title: data.title,
    year: data.year,
    format: data.format,
    language: data.language,
  });
  return sanitizePathTemplateOutput(
    rendered
      .split("/")
      .map((seg) => collapseTemplateNoise(seg))
      .join("/"),
  );
}

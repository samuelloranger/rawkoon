import { normalizeTitleForMatch } from "@rawkoon/api/utils/medias/filenameParser";
import { releaseYearFits } from "@rawkoon/shared/utils/releaseYear";
import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";

/**
 * Resolves ordered indexer query titles and the match set for release filtering.
 * Legacy rows (null search/original) keep English-only `title` behavior.
 */
export function resolveSearchTitles(media: {
  title: string;
  searchTitle: string | null;
  originalTitle: string | null;
}): { queries: string[]; matchTitles: string[] } {
  const queries: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const t = raw?.trim();
    if (!t) return;
    const key = t.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(t);
  };

  if (media.searchTitle || media.originalTitle) {
    push(media.searchTitle);
    push(media.originalTitle);
  } else {
    push(media.title);
  }

  return { queries, matchTitles: [...queries] };
}

/**
 * Pick the denormalized preferred search title from a QP language + TMDB data.
 * Order: translation for language → original title when language matches → English.
 */
export function resolvePreferredSearchTitle(input: {
  englishTitle: string;
  preferredLanguage: string;
  originalTitle: string | null;
  originalLanguage: string | null;
  translations: { language_code: string; title: string }[];
}): { title: string; language: string } {
  const lang = (input.preferredLanguage || "en").toLowerCase();
  const byLang = new Map(
    input.translations.map((t) => [
      t.language_code.toLowerCase(),
      t.title.trim(),
    ]),
  );
  const fromTranslation = byLang.get(lang);
  if (fromTranslation) return { title: fromTranslation, language: lang };

  const origLang = (input.originalLanguage || "").toLowerCase();
  const origTitle = input.originalTitle?.trim();
  if (lang === origLang && origTitle) {
    return { title: origTitle, language: lang };
  }

  return { title: input.englishTitle, language: "en" };
}

// What releases put between a show title and its season marker.
const RELEASE_TAGS = new Set(
  (
    "french truefrench multi vf vff vfq vfi vf2 vof voq vq vost vostfr subfrench fastsub custom " +
    "subbed english eng en german italian spanish nordic " +
    "proper repack rerip internal readnfo dirfix final limited uncut uncensored unrated " +
    "remastered extended miniseries complete doc anime " +
    "2160p 1080p 1080i 720p 576p 480p 4k 4klight uhd web webrip webdl dl bluray bdrip hdtv " +
    "dvdrip hdlight remux x264 x265 h264 h265 hevc av1 hdr hdr10 dv"
  ).split(" "),
);

// "The Office US". These name a different production, so RSS never drops them.
const COUNTRY_TAGS = new Set(
  "us usa uk ca au nz fr de es it nl be ch ie in jp kr cn br mx ar se no dk fi pl tr ru ua za".split(
    " ",
  ),
);

/**
 * A normalized show title as parsed, then with each trailing tag removed (and
 * the year those tags were hiding). The full title comes first, so a show
 * whose name ends in one of these words still matches itself.
 */
export function showTitleVariants(
  normalizedTitle: string,
  opts: { countries?: boolean } = {},
): string[] {
  const words = normalizedTitle
    .replace(/ mini series\b/g, " miniseries")
    .replace(/ blu ray\b/g, " bluray")
    .replace(/ real proper\b/g, " proper")
    .replace(/ (?:the complete|la serie complete)\b/g, " complete");
  const variants = [normalizedTitle];
  const rest = words.split(" ");
  const isTag = (word: string) =>
    RELEASE_TAGS.has(word) || (!!opts.countries && COUNTRY_TAGS.has(word));
  while (rest.length > 1 && isTag(rest[rest.length - 1])) {
    rest.pop();
    variants.push(rest.join(" "));
    if (rest.length > 1 && /^(?:19|20)\d{2}$/.test(rest[rest.length - 1])) {
      variants.push(rest.slice(0, -1).join(" "));
    }
  }
  return variants;
}

/**
 * True when a release title matches any expected media title (normalized).
 *
 * Default is a prefix match, for manual search where a short query may mean
 * a longer title. With `strict`, the parsed release title must equal an
 * expected title exactly — a trailing year or release tag is allowed, extra
 * title words are not — so an automatic search for "Lost" never grabs
 * "Lost in Space". The tradeoff: valid releases carrying extra words in
 * their name are dropped too.
 */
export function releaseMatchesExpectedTitles(
  releaseTitle: string,
  matchTitles: string[],
  opts: { strict?: boolean } = {},
): boolean {
  if (matchTitles.length === 0) return true;
  const expected = matchTitles
    .map((t) => normalizeTitleForMatch(t))
    .filter((t) => t.length > 0);
  // Titles were provided but none survived normalization — never treat "" as
  // a wildcard alias that matches every release.
  if (expected.length === 0) return false;
  if (opts.strict) {
    const parsed = parseReleaseStructure(releaseTitle);
    const candidates = [parsed.title, parsed.titleWithYear]
      .filter((t): t is string => t != null)
      .map((t) => normalizeTitleForMatch(t))
      .filter((t) => t.length > 0)
      .flatMap((t) => showTitleVariants(t, { countries: true }));
    return candidates.some((candidate) => expected.includes(candidate));
  }
  const normalizedRelease = normalizeTitleForMatch(releaseTitle);
  if (!normalizedRelease) return false;
  return expected.some(
    (title) =>
      normalizedRelease === title || normalizedRelease.startsWith(`${title} `),
  );
}

export { releaseYearFits } from "@rawkoon/shared/utils/releaseYear";

/** A multi-film pack named after a franchise; never the one movie that was asked for. */
const MOVIE_PACK = /\b(?:collection|int[eé]grale)\b/i;

/**
 * Whether a release is for this media: its title starts with an expected
 * title and, for a movie, it is no TV release, multi-film pack, sequel or
 * remake from another year.
 */
export function releaseMatchesMedia(
  releaseTitle: string,
  media: {
    type: string;
    year: number | null;
    matchTitles: string[];
    /** Exact parsed title required; automatic show searches set this. */
    strictTitle?: boolean;
  },
): boolean {
  if (
    !releaseMatchesExpectedTitles(releaseTitle, media.matchTitles, {
      strict: media.strictTitle,
    })
  )
    return false;
  if (media.type !== "movie") return true;
  if (parseReleaseStructure(releaseTitle).season != null) return false;
  if (
    MOVIE_PACK.test(releaseTitle) &&
    !media.matchTitles.some((t) => MOVIE_PACK.test(t))
  )
    return false;
  return releaseYearFits(releaseTitle, media.year, media.matchTitles);
}

const COMMON_TITLE_LANGUAGES = [
  "es",
  "de",
  "it",
  "pt",
  "ja",
  "ko",
  "zh",
  "ru",
] as const;

/**
 * Build the TMDB title option set used to validate per-media search title picks.
 * Mirrors web `buildTitleOptions` without season/episode suffix.
 */
export function buildSearchTitleOptions(input: {
  englishTitle: string;
  originalTitle?: string | null;
  originalLanguage?: string | null;
  translations?: { language_code: string; title: string }[];
}): { languageCode: string; title: string }[] {
  const platform = "en";
  const originalLanguage = (input.originalLanguage || "").toLowerCase();

  const translationByLang = new Map<string, string>();
  for (const entry of input.translations ?? []) {
    const code = entry.language_code?.toLowerCase();
    const title = entry.title?.trim();
    if (code && title && !translationByLang.has(code)) {
      translationByLang.set(code, title);
    }
  }

  type TitleCandidate = {
    languageCode: string;
    title: string | null;
    isPlatform: boolean;
  };

  const coveredCodes = new Set([platform, originalLanguage].filter(Boolean));
  const candidates: TitleCandidate[] = [
    {
      languageCode: platform,
      title: input.englishTitle,
      isPlatform: true,
    },
  ];
  for (const code of ["en", "fr"]) {
    if (!coveredCodes.has(code)) {
      candidates.push({
        languageCode: code,
        title: translationByLang.get(code) ?? null,
        isPlatform: false,
      });
    }
  }
  if (originalLanguage) {
    candidates.push({
      languageCode: originalLanguage,
      title:
        input.originalTitle?.trim() ||
        translationByLang.get(originalLanguage) ||
        null,
      isPlatform: false,
    });
  }
  for (const code of COMMON_TITLE_LANGUAGES) {
    if (!coveredCodes.has(code)) {
      candidates.push({
        languageCode: code,
        title: translationByLang.get(code) ?? null,
        isPlatform: false,
      });
    }
  }

  const options: { languageCode: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const base = candidate.title?.trim();
    const minLength = candidate.isPlatform ? 1 : 2;
    if (!base || base.length < minLength) continue;
    const dedupeKey = base.toLocaleLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    options.push({
      languageCode: candidate.languageCode,
      title: base,
    });
  }
  return options;
}

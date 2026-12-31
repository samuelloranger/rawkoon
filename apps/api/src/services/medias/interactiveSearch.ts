import type {
  InteractiveReleaseItem,
  LanguageFallbackSummary,
  ParsedQualityFields,
  ParsedReleaseStructureFields,
  ScoreBreakdownDto,
} from "@rawkoon/shared/types";
import { compareSeeders } from "@rawkoon/shared/utils/compareSeeders";
import { parseReleaseStructure } from "@rawkoon/shared/utils/releaseStructure";
import { db } from "@rawkoon/api/db/kysely";
import type { NormalizedRelease } from "@rawkoon/api/services/indexerManager";
import { profileToScoreInput } from "@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers";
import { profilesWithFormats } from "@rawkoon/api/services/qualityProfiles/profileRows";
import {
  parseAudioChannels,
  parseAudioFlags,
  parseEdition,
  parseReleaseTitle,
} from "@rawkoon/api/utils/medias/filenameParser";
import {
  buildLanguageFallbackSummary,
  classifyLanguageFallback,
} from "@rawkoon/api/utils/medias/languageFallback";
import {
  isCompleteSeries,
  isSeasonPack,
} from "@rawkoon/api/utils/medias/mappers";
import { scoreReleaseDetailed } from "@rawkoon/api/utils/medias/releaseScorer";

function buildParsedReleaseFields(title: string): {
  parsed: ReturnType<typeof parseReleaseTitle>;
  parsed_quality: ParsedQualityFields;
  parsed_structure: ParsedReleaseStructureFields;
} {
  const parsed = parseReleaseTitle(title);
  const audioChannels = parseAudioChannels(title);
  const audioFlags = parseAudioFlags(title);
  const edition = parseEdition(title);
  const structure = parseReleaseStructure(title);
  return {
    parsed,
    parsed_quality: {
      resolution: parsed.resolution,
      source: parsed.source,
      codec: parsed.codec,
      hdr: parsed.hdr,
      audio: parsed.audio,
      audio_channels: audioChannels,
      audio_flags: audioFlags.length > 0 ? audioFlags : undefined,
      group: parsed.group,
      streaming: parsed.streaming,
      edition,
      is_proper: parsed.isProper || undefined,
    },
    parsed_structure: {
      title: structure.title,
      year: structure.year,
      season: structure.season,
      episodes: structure.episodes,
    },
  };
}

export async function findEpisodeMediaId(
  episodeId: number,
): Promise<number | undefined> {
  const episode = await db
    .selectFrom("libraryEpisodes")
    .select("mediaId")
    .where("id", "=", episodeId)
    .executeTakeFirst();
  return episode?.mediaId;
}

/** The library item's type, or null when it does not exist. */
export async function findLibraryMediaType(id: number): Promise<string | null> {
  const media = await db
    .selectFrom("libraryMedia")
    .select("type")
    .where("id", "=", id)
    .executeTakeFirst();
  return media?.type ?? null;
}

/** The item with its quality profile and that profile's custom formats; null when the item is missing. */
export async function findMediaWithQualityProfile(id: number) {
  const media = await db
    .selectFrom("libraryMedia")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!media) return null;
  const qualityProfile =
    media.qualityProfileId == null
      ? null
      : ((await profilesWithFormats({ id: media.qualityProfileId }))[0] ??
        null);
  return { ...media, qualityProfile };
}

export function normalizedToInteractive(
  r: NormalizedRelease,
  source: "prowlarr" | "jackett",
  downloadToken: string | null,
): InteractiveReleaseItem {
  const { parsed_quality, parsed_structure } = buildParsedReleaseFields(
    r.title,
  );
  return {
    guid: r.guid,
    title: r.title,
    indexer: r.indexer,
    indexer_id: r.indexerId,
    languages: r.languages,
    protocol: r.protocol,
    size_bytes: r.sizeBytes,
    age: r.age,
    seeders: r.seeders,
    leechers: r.leechers,
    rejected: r.rejected,
    rejection_reason: r.rejections.length > 0 ? r.rejections.join(", ") : null,
    info_url: r.infoUrl,
    source,
    download_token: downloadToken,
    download_url: r.magnetUrl ?? r.downloadUrl ?? null,
    parsed_quality,
    parsed_structure,
    is_season_pack: isSeasonPack(r.title),
    is_complete_series: isCompleteSeries(r.title),
    freeleech: r.freeleech || undefined,
    language_fallback: false,
    language_fallback_tag: null,
  };
}

type ScoreProfile = ReturnType<typeof profileToScoreInput>;

/** Scores each release against the profile, then sorts accepted and best-scored first. */
export function applyQualityProfileToReleases(
  releases: InteractiveReleaseItem[],
  profile: ScoreProfile,
): {
  releases: InteractiveReleaseItem[];
  languageFallbackSummary: LanguageFallbackSummary | null;
} {
  let mapped = releases;
  let languageFallbackSummary: LanguageFallbackSummary | null = null;
  mapped = mapped.map((r) => {
    // normalizedToInteractive already parsed the display fields; only the
    // scorer's raw parse is missing, so don't redo the rest.
    const parsed = parseReleaseTitle(r.title);
    const parsed_quality =
      r.parsed_quality ?? buildParsedReleaseFields(r.title).parsed_quality;
    const parsed_structure =
      r.parsed_structure ?? buildParsedReleaseFields(r.title).parsed_structure;
    const breakdown = scoreReleaseDetailed(
      {
        parsed,
        rawTitle: r.title,
        sizeBytes: r.size_bytes,
        indexerName: r.indexer,
        seeders: r.seeders,
        freeleech: Boolean(r.freeleech),
      },
      profile,
    );
    const qualityReject = breakdown.rejected;
    // An indexer-side rejection keeps the release out of the fallback group.
    const fallbackTag =
      !r.rejected && breakdown.rejected
        ? classifyLanguageFallback(
            r.title,
            breakdown.reasons.map((x) => x.code),
            profile.preferredLanguages,
          )
        : null;
    const rejected = r.rejected || qualityReject;
    let rejection_reason = r.rejection_reason;
    if (qualityReject) {
      const qmsg = breakdown.reasons.map((x) => x.code).join(", ");
      rejection_reason = rejection_reason
        ? `${rejection_reason}; ${qmsg}`
        : qmsg;
    }
    const score_breakdown: ScoreBreakdownDto = breakdown.rejected
      ? {
          rejected: true,
          total: null,
          components: [],
          matched_formats: [],
        }
      : {
          rejected: false,
          total: breakdown.total,
          components: breakdown.components.map((c) => ({
            code: c.code,
            value: c.value,
            ...(c.params ? { params: c.params } : {}),
          })),
          matched_formats: breakdown.matchedFormats,
        };
    return {
      ...r,
      quality_score: qualityReject ? null : breakdown.total,
      quality_rejection_reasons: qualityReject
        ? breakdown.reasons.map((x) => x.code)
        : null,
      parsed_quality,
      parsed_structure,
      rejected,
      rejection_reason,
      score_breakdown,
      language_fallback: fallbackTag != null,
      language_fallback_tag: fallbackTag,
    };
  });
  if (!mapped.some((r) => !r.rejected)) {
    languageFallbackSummary = buildLanguageFallbackSummary(
      profile.preferredLanguages,
      mapped.flatMap((r) =>
        r.language_fallback_tag ? [r.language_fallback_tag] : [],
      ),
    );
  }
  mapped.sort((a, b) => {
    const ar = a.rejected ? 1 : 0;
    const br = b.rejected ? 1 : 0;
    if (ar !== br) return ar - br;
    const as = a.quality_score ?? -Number.MAX_SAFE_INTEGER;
    const bs = b.quality_score ?? -Number.MAX_SAFE_INTEGER;
    if (as !== bs) return bs - as;
    return (
      compareSeeders(a.seeders, b.seeders) || a.title.localeCompare(b.title)
    );
  });
  return { releases: mapped, languageFallbackSummary };
}

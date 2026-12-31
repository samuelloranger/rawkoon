import { classifyLanguageTags, normalizeLanguageCode } from "@rawkoon/shared";
import type { LibraryAudioTrack } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";
import type { MediaFileData } from "@rawkoon/api/utils/medias/mediainfoParser";
import {
  parseFilenameMetadata,
  refineFrenchAudioLabel,
  expandLanguageCode,
  type FilenameMetadata,
} from "@rawkoon/api/utils/medias/filenameParser";

export function normalizeVideoCodec(c: string | undefined): string | null {
  if (!c) return null;
  const m: Record<string, string> = {
    h265: "HEVC",
    x265: "HEVC",
    h264: "AVC",
    x264: "AVC",
    av1: "AV1",
    xvid: "XviD",
    divx: "DivX",
    mpeg2: "MPEG-2",
    vc1: "VC-1",
  };
  return m[c.toLowerCase()] ?? c;
}

export function normalizeHdrFormat(d: string | undefined): string | null {
  if (!d) return null;
  const m: Record<string, string> = {
    HDR: "HDR10",
    HDR10: "HDR10",
    HDR10Plus: "HDR10+",
    DolbyVision: "Dolby Vision",
    HLG: "HLG",
  };
  return m[d] ?? null;
}

export function parseChannelsLayout(n: number): string {
  if (n === 1) return "mono";
  if (n === 2) return "stereo";
  if (n === 6) return "5.1";
  if (n === 8) return "7.1";
  return `${n}ch`;
}

export function fileQualityScore(f: {
  resolution?: number | null;
  hdrFormat?: string | null;
  bitDepth?: number | null;
}): number {
  return (
    (f.resolution ?? 0) * 10 +
    (f.hdrFormat ? 1000 : 0) +
    ((f.bitDepth ?? 8) >= 10 ? 100 : 0)
  );
}

/**
 * Build audio tracks from Radarr/Sonarr flat mediaInfo fields + filename flags.
 * If `arrLanguages` is provided (movieFile.languages[]), use it as source of truth.
 */
export function buildAudioTracksFromArr(
  mediaInfo: {
    audioLanguages?: string;
    audioCodec?: string;
    audioChannels?: number;
  },
  fileName: string,
  arrLanguages?: Array<{ id: number; name: string }>,
): object[] {
  const fnData = parseFilenameMetadata(fileName);

  const languages: string[] =
    arrLanguages && arrLanguages.length > 0
      ? arrLanguages.map((l) => l.name)
      : (mediaInfo.audioLanguages ?? "")
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean);

  if (!languages.length) return [];

  let frenchIdx = 0;
  return languages.map((lang, i) => {
    const isoLang = normalizeLanguageCode(lang) || "und";
    const isFrench =
      /^(fre|fra|fr|french)$/i.test(isoLang) || /french/i.test(lang);

    let finalLang = isoLang;
    let finalName: string;
    if (isFrench) {
      const refined = refineFrenchAudioLabel(
        lang,
        null,
        fnData.audioFlags,
        frenchIdx++,
      );
      finalLang = refined.language;
      finalName = refined.language_name;
    } else {
      finalName =
        expandLanguageCode(isoLang) !== isoLang
          ? expandLanguageCode(isoLang)
          : lang;
    }

    return {
      index: i,
      language: finalLang,
      language_name: finalName,
      title: null,
      codec: i === 0 ? (mediaInfo.audioCodec ?? null) : null,
      channels: i === 0 ? (mediaInfo.audioChannels ?? null) : null,
      channel_layout:
        i === 0 && mediaInfo.audioChannels
          ? parseChannelsLayout(mediaInfo.audioChannels)
          : null,
      bitrate_kbps: null,
      default: i === 0,
      forced: false,
    };
  });
}

export function buildSubtitleTracksFromArr(mediaInfo: {
  subtitles?: string;
}): object[] {
  return (mediaInfo.subtitles ?? "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((lang, i) => {
      const normalized = normalizeLanguageCode(lang) || "und";
      return {
        index: i,
        language: normalized,
        language_name: expandLanguageCode(normalized) || lang,
        title: null,
        format: null,
        forced: false,
        hearing_impaired: false,
      };
    });
}

type ArrMediaInfo = {
  videoCodec?: string;
  width?: number;
  height?: number;
  videoBitDepth?: number;
  videoDynamicRangeType?: string;
  audioLanguages?: string;
  audioCodec?: string;
  audioChannels?: number;
  subtitles?: string;
};

type ExistingMediaFile = {
  id: number;
  resolution: number | null;
  hdrFormat: string | null;
  bitDepth: number | null;
};

type MediaFileValues = {
  mediaId: number;
  episodeId?: number | null;
  filePath: string;
  fileName: string;
  sizeBytes: bigint;
  durationSecs?: number | null;
  releaseGroup: string | null;
  videoCodec?: string | null;
  videoProfile?: string | null;
  width?: number | null;
  height?: number | null;
  frameRate?: number | null;
  bitDepth?: number | null;
  videoBitrate?: number | null;
  hdrFormat?: string | null;
  resolution?: number | null;
  source?: string | null;
  audioTracks: object[];
  subtitleTracks: object[];
  languageTags: string[];
};

async function upsertMediaFileRow(
  existingFile: ExistingMediaFile | undefined,
  values: MediaFileValues,
) {
  const columns = {
    ...values,
    audioTracks: jsonb(values.audioTracks as Json),
    subtitleTracks: jsonb(values.subtitleTracks as Json),
  };
  if (existingFile) {
    if (fileQualityScore(values) >= fileQualityScore(existingFile)) {
      await db
        .updateTable("mediaFiles")
        .set(columns)
        .where("id", "=", existingFile.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  } else {
    await db.insertInto("mediaFiles").values(columns).execute();
  }
}

/** Writes the mediainfo-scanned or Arr-fallback metadata for one imported file, keeping the better existing row. */
export async function upsertArrMediaFile(args: {
  existingFile: ExistingMediaFile | undefined;
  mediaId: number;
  /** Omitted for movies; null is a valid value for Sonarr's unmatched episodes. */
  episodeId?: number | null;
  filePath: string;
  fileName: string;
  releaseGroup: string | null;
  fnData: FilenameMetadata;
  mi: MediaFileData | null;
  arrFile: {
    size?: number;
    languages?: Array<{ id: number; name: string }>;
    mediaInfo?: ArrMediaInfo;
  };
}): Promise<void> {
  const {
    existingFile,
    mediaId,
    episodeId,
    filePath,
    fileName,
    releaseGroup,
    fnData,
    mi,
    arrFile,
  } = args;
  const identity =
    episodeId !== undefined ? { mediaId, episodeId } : { mediaId };

  if (mi) {
    await upsertMediaFileRow(existingFile, {
      ...identity,
      filePath,
      fileName,
      sizeBytes: mi.sizeBytes,
      durationSecs: mi.durationSecs,
      releaseGroup: releaseGroup ?? mi.releaseGroup,
      videoCodec: mi.videoCodec,
      videoProfile: mi.videoProfile,
      width: mi.width,
      height: mi.height,
      frameRate: mi.frameRate,
      bitDepth: mi.bitDepth,
      videoBitrate: mi.videoBitrate,
      hdrFormat: mi.hdrFormat ?? fnData.hdrFormat,
      resolution: mi.resolution ?? fnData.resolution,
      source: mi.source ?? fnData.source,
      audioTracks: mi.audioTracks as object[],
      subtitleTracks: mi.subtitleTracks as object[],
      languageTags: classifyLanguageTags(
        mi.audioTracks as LibraryAudioTrack[],
        null,
      ),
    });
    return;
  }

  const arrMi = arrFile.mediaInfo ?? {};
  const arrAudioTracks = buildAudioTracksFromArr(
    arrMi,
    fileName,
    arrFile.languages,
  );
  await upsertMediaFileRow(existingFile, {
    ...identity,
    filePath,
    fileName,
    sizeBytes: BigInt(arrFile.size ?? 0),
    releaseGroup,
    videoCodec: normalizeVideoCodec(arrMi.videoCodec),
    width: arrMi.width ?? null,
    height: arrMi.height ?? null,
    bitDepth: arrMi.videoBitDepth ?? null,
    hdrFormat:
      normalizeHdrFormat(arrMi.videoDynamicRangeType) ?? fnData.hdrFormat,
    resolution: fnData.resolution,
    source: fnData.source,
    audioTracks: arrAudioTracks,
    subtitleTracks: buildSubtitleTracksFromArr(arrMi),
    languageTags: classifyLanguageTags(
      arrAudioTracks as LibraryAudioTrack[],
      null,
    ),
  });
}

const TMDB_BASE = "https://api.themoviedb.org/3";

export async function tmdbFetch<T>(
  path: string,
  apiKey: string,
  params?: Record<string, string>,
): Promise<T> {
  const url = new URL(`${TMDB_BASE}/${path}`);
  url.searchParams.set("api_key", apiKey);
  if (params)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`TMDB ${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

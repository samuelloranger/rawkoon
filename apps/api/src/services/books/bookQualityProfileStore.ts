import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

export type BookQualityProfileInput = {
  name: string;
  kind: "ebook" | "audiobook" | "both";
  allowed_formats: string[];
  cutoff_format?: string | null;
  prefer_retail?: boolean;
  max_size_mb?: number | null;
  min_seeders?: number;
  min_audio_bitrate?: number | null;
  preferred_languages?: string[];
  prioritized_trackers?: string[];
  prefer_tracker_over_quality?: boolean;
};

export type BookQualityProfilePatch = Partial<BookQualityProfileInput>;

export const listBookQualityProfiles = async () =>
  await db
    .selectFrom("bookQualityProfiles")
    .selectAll()
    .orderBy("name", "asc")
    .execute();

export const findBookQualityProfile = async (id: number) => {
  const row = await db
    .selectFrom("bookQualityProfiles")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ?? null;
};

export const bookQualityProfileIdExists = async (id: number) =>
  (await db
    .selectFrom("bookQualityProfiles")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst()) !== undefined;

export const createBookQualityProfile = async (
  name: string,
  body: BookQualityProfileInput,
) => {
  try {
    const profile = await db
      .insertInto("bookQualityProfiles")
      .values({
        name,
        kind: body.kind,
        allowedFormats: body.allowed_formats,
        cutoffFormat: body.cutoff_format ?? null,
        preferRetail: body.prefer_retail ?? true,
        maxSizeMb: body.max_size_mb ?? null,
        minSeeders: body.min_seeders ?? 0,
        minAudioBitrate: body.min_audio_bitrate ?? null,
        preferredLanguages: body.preferred_languages ?? [],
        prioritizedTrackers: body.prioritized_trackers ?? [],
        preferTrackerOverQuality: body.prefer_tracker_over_quality ?? false,
        updatedAt: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { created: true as const, profile: profile };
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { created: false as const, reason: "duplicate_name" as const };
    }
    throw e;
  }
};

export const updateBookQualityProfile = async (
  id: number,
  body: BookQualityProfilePatch,
) => {
  const fields = {
    ...(body.name !== undefined ? { name: body.name.trim() } : {}),
    ...(body.kind !== undefined ? { kind: body.kind } : {}),
    ...(body.allowed_formats !== undefined
      ? { allowedFormats: body.allowed_formats }
      : {}),
    ...(body.cutoff_format !== undefined
      ? { cutoffFormat: body.cutoff_format }
      : {}),
    ...(body.prefer_retail !== undefined
      ? { preferRetail: body.prefer_retail }
      : {}),
    ...(body.max_size_mb !== undefined ? { maxSizeMb: body.max_size_mb } : {}),
    ...(body.min_seeders !== undefined ? { minSeeders: body.min_seeders } : {}),
    ...(body.min_audio_bitrate !== undefined
      ? { minAudioBitrate: body.min_audio_bitrate }
      : {}),
    ...(body.preferred_languages !== undefined
      ? { preferredLanguages: body.preferred_languages }
      : {}),
    ...(body.prioritized_trackers !== undefined
      ? { prioritizedTrackers: body.prioritized_trackers }
      : {}),
    ...(body.prefer_tracker_over_quality !== undefined
      ? { preferTrackerOverQuality: body.prefer_tracker_over_quality }
      : {}),
  };
  // An empty update leaves updated_at alone but still throws on a missing row.
  if (Object.keys(fields).length === 0) {
    return await db
      .selectFrom("bookQualityProfiles")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }
  return await touch(db, "bookQualityProfiles")
    .set(fields)
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirstOrThrow();
};

export const deleteBookQualityProfile = async (id: number) => {
  await db
    .deleteFrom("bookQualityProfiles")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
};

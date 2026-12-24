import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { camelRow } from "@rawkoon/api/db/rows";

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
  (
    await db
      .selectFrom("book_quality_profiles")
      .selectAll()
      .orderBy("name", "asc")
      .execute()
  ).map(camelRow);

export const findBookQualityProfile = async (id: number) => {
  const row = await db
    .selectFrom("book_quality_profiles")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
};

export const bookQualityProfileIdExists = async (id: number) =>
  (await db
    .selectFrom("book_quality_profiles")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst()) !== undefined;

export const createBookQualityProfile = async (
  name: string,
  body: BookQualityProfileInput,
) => {
  try {
    const profile = await db
      .insertInto("book_quality_profiles")
      .values({
        name,
        kind: body.kind,
        allowed_formats: body.allowed_formats,
        cutoff_format: body.cutoff_format ?? null,
        prefer_retail: body.prefer_retail ?? true,
        max_size_mb: body.max_size_mb ?? null,
        min_seeders: body.min_seeders ?? 0,
        min_audio_bitrate: body.min_audio_bitrate ?? null,
        preferred_languages: body.preferred_languages ?? [],
        prioritized_trackers: body.prioritized_trackers ?? [],
        prefer_tracker_over_quality: body.prefer_tracker_over_quality ?? false,
        updated_at: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { created: true as const, profile: camelRow(profile) };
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
      ? { allowed_formats: body.allowed_formats }
      : {}),
    ...(body.cutoff_format !== undefined
      ? { cutoff_format: body.cutoff_format }
      : {}),
    ...(body.prefer_retail !== undefined
      ? { prefer_retail: body.prefer_retail }
      : {}),
    ...(body.max_size_mb !== undefined
      ? { max_size_mb: body.max_size_mb }
      : {}),
    ...(body.min_seeders !== undefined
      ? { min_seeders: body.min_seeders }
      : {}),
    ...(body.min_audio_bitrate !== undefined
      ? { min_audio_bitrate: body.min_audio_bitrate }
      : {}),
    ...(body.preferred_languages !== undefined
      ? { preferred_languages: body.preferred_languages }
      : {}),
    ...(body.prioritized_trackers !== undefined
      ? { prioritized_trackers: body.prioritized_trackers }
      : {}),
    ...(body.prefer_tracker_over_quality !== undefined
      ? { prefer_tracker_over_quality: body.prefer_tracker_over_quality }
      : {}),
  };
  // An empty update left updated_at alone in Prisma but still threw on a missing row.
  if (Object.keys(fields).length === 0) {
    return camelRow(
      await db
        .selectFrom("book_quality_profiles")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow(),
    );
  }
  return camelRow(
    await touch(db, "book_quality_profiles")
      .set(fields)
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
};

export const deleteBookQualityProfile = async (id: number) => {
  await db
    .deleteFrom("book_quality_profiles")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
};

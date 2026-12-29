import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { Kysely } from "kysely";
import type { DB } from "@rawkoon/api/db/types";
import { profilesWithFormats } from "@rawkoon/api/services/qualityProfiles/profileRows";

export type QualityProfileInput = {
  name: string;
  min_resolution: number;
  preferred_sources: string[];
  preferred_codecs: string[];
  preferred_languages?: string[];
  prioritized_trackers?: string[];
  prefer_tracker_over_quality?: boolean;
  max_size_gb?: number | null;
  require_hdr: boolean;
  prefer_hdr: boolean;
  cutoff_resolution?: number | null;
  min_seeders?: number;
  grab_delay_minutes?: number;
  bypass_delay_if_cutoff_met?: boolean;
  custom_formats?: Array<{
    custom_format_id: number;
    score: number;
    required?: boolean;
    forbidden?: boolean;
  }>;
};

// Dedupe by custom_format_id so a repeated id doesn't trip the
// (quality_profile_id, custom_format_id) unique constraint, which surfaces as
// a unique violation that would otherwise be misreported as a profile-name conflict.
function dedupeCustomFormats<T extends { custom_format_id: number }>(
  formats: T[],
): T[] {
  return Array.from(
    new Map(formats.map((f) => [f.custom_format_id, f])).values(),
  );
}

const linkRows = (
  qualityProfileId: number,
  formats: NonNullable<QualityProfileInput["custom_formats"]>,
) =>
  dedupeCustomFormats(formats).map((a) => ({
    qualityProfileId,
    customFormatId: a.custom_format_id,
    score: a.score,
    required: a.required ?? false,
    forbidden: a.forbidden ?? false,
  }));

export const listQualityProfiles = () => profilesWithFormats();

/** The profile with its custom formats, read inside the caller's transaction. */
async function readProfile(client: Kysely<DB>, id: number) {
  const [profile] = await profilesWithFormats({ id, client });
  if (!profile) throw new Error(`quality profile ${id} not found`);
  return profile;
}

export const createQualityProfile = (
  body: QualityProfileInput,
  preferredSearchLanguage: string | null,
) =>
  db.transaction().execute(async (trx) => {
    const profile = await trx
      .insertInto("qualityProfiles")
      .values({
        name: body.name.trim(),
        minResolution: body.min_resolution,
        preferredSources: body.preferred_sources,
        preferredCodecs: body.preferred_codecs,
        preferredLanguages: body.preferred_languages ?? [],
        preferredSearchLanguage,
        prioritizedTrackers: body.prioritized_trackers ?? [],
        preferTrackerOverQuality: body.prefer_tracker_over_quality ?? false,
        maxSizeGb: body.max_size_gb ?? null,
        requireHdr: body.require_hdr,
        preferHdr: body.prefer_hdr,
        cutoffResolution: body.cutoff_resolution ?? null,
        minSeeders: body.min_seeders ?? 0,
        grabDelayMinutes: body.grab_delay_minutes ?? 0,
        bypassDelayIfCutoffMet: body.bypass_delay_if_cutoff_met ?? true,
        updatedAt: new Date(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (body.custom_formats !== undefined && body.custom_formats.length > 0) {
      await trx
        .insertInto("qualityProfileCustomFormats")
        .values(linkRows(profile.id, body.custom_formats))
        .execute();
    }
    return readProfile(trx, profile.id);
  });

/** Null when the profile does not exist. */
export const updateQualityProfile = (
  id: number,
  body: QualityProfileInput,
  preferredSearchLanguage: string | null,
) =>
  db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("qualityProfiles")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    if (!existing) return null;
    await touch(trx, "qualityProfiles")
      .set({
        name: body.name.trim(),
        minResolution: body.min_resolution,
        preferredSources: body.preferred_sources,
        preferredCodecs: body.preferred_codecs,
        preferredLanguages: body.preferred_languages ?? [],
        preferredSearchLanguage,
        prioritizedTrackers: body.prioritized_trackers ?? [],
        preferTrackerOverQuality: body.prefer_tracker_over_quality ?? false,
        maxSizeGb: body.max_size_gb ?? null,
        requireHdr: body.require_hdr,
        preferHdr: body.prefer_hdr,
        cutoffResolution: body.cutoff_resolution ?? null,
        minSeeders: body.min_seeders ?? existing.minSeeders,
        grabDelayMinutes: body.grab_delay_minutes ?? existing.grabDelayMinutes,
        bypassDelayIfCutoffMet:
          body.bypass_delay_if_cutoff_met ?? existing.bypassDelayIfCutoffMet,
      })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
    if (body.custom_formats !== undefined) {
      await trx
        .deleteFrom("qualityProfileCustomFormats")
        .where("qualityProfileId", "=", id)
        .execute();
      if (body.custom_formats.length > 0) {
        await trx
          .insertInto("qualityProfileCustomFormats")
          .values(linkRows(id, body.custom_formats))
          .execute();
      }
    }
    return readProfile(trx, id);
  });

export type DeleteQualityProfileResult =
  { status: "not_found" } | { status: "in_use" } | { status: "deleted" };

export async function deleteQualityProfile(
  id: number,
): Promise<DeleteQualityProfileResult> {
  const existing = await db
    .selectFrom("qualityProfiles")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return { status: "not_found" };
  const { n } = await db
    .selectFrom("libraryMedia")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("qualityProfileId", "=", id)
    .executeTakeFirstOrThrow();
  if (Number(n) > 0) return { status: "in_use" };
  await db
    .deleteFrom("qualityProfiles")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return { status: "deleted" };
}

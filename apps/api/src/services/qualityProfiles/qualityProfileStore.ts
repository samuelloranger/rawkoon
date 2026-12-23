import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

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

export const listQualityProfiles = () =>
  db.orm.public.QualityProfile.include("customFormats", (link) =>
    link.include("customFormat"),
  )
    .orderBy((p) => p.name.asc())
    .all();

export const createQualityProfile = (
  body: QualityProfileInput,
  preferredSearchLanguage: string | null,
) =>
  db.transaction(async (tx) => {
    const profile = await tx.orm.public.QualityProfile.create({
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
    });
    if (body.custom_formats !== undefined && body.custom_formats.length > 0) {
      await tx.orm.public.QualityProfileCustomFormat.createAndCount(
        linkRows(profile.id, body.custom_formats),
      );
    }
    return tx.orm.public.QualityProfile.whereUnique({ id: profile.id })
      .include("customFormats", (link) => link.include("customFormat"))
      .firstOrThrow();
  });

/** Null when the profile does not exist. */
export const updateQualityProfile = (
  id: number,
  body: QualityProfileInput,
  preferredSearchLanguage: string | null,
) =>
  db.transaction(async (tx) => {
    const existing = await tx.orm.public.QualityProfile.whereUnique({
      id,
    }).first();
    if (!existing) return null;
    requireRow(
      await tx.orm.public.QualityProfile.whereUnique({ id }).updateFirst({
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
      }),
    );
    if (body.custom_formats !== undefined) {
      await tx.orm.public.QualityProfileCustomFormat.where({
        qualityProfileId: id,
      }).deleteAndCount();
      if (body.custom_formats.length > 0) {
        await tx.orm.public.QualityProfileCustomFormat.createAndCount(
          linkRows(id, body.custom_formats),
        );
      }
    }
    return tx.orm.public.QualityProfile.whereUnique({ id })
      .include("customFormats", (link) => link.include("customFormat"))
      .firstOrThrow();
  });

export type DeleteQualityProfileResult =
  { status: "not_found" } | { status: "in_use" } | { status: "deleted" };

export async function deleteQualityProfile(
  id: number,
): Promise<DeleteQualityProfileResult> {
  const existing = await db.orm.public.QualityProfile.whereUnique({
    id,
  }).first();
  if (!existing) return { status: "not_found" };
  const { inUse } = await db.orm.public.LibraryMedia.where({
    qualityProfileId: id,
  }).aggregate((agg) => ({ inUse: agg.count() }));
  if (inUse > 0) return { status: "in_use" };
  requireRow(
    await db.orm.public.QualityProfile.whereUnique({ id }).deleteFirst(),
  );
  return { status: "deleted" };
}

import { db } from "@rawkoon/api/db/client";

export const DEFAULT_TMDB_REGION = "US";

export function normalizeTmdbRegion(
  value: string | null | undefined,
  fallback = DEFAULT_TMDB_REGION,
): string {
  const region = value?.trim().toUpperCase();
  return region && /^[A-Z]{2}$/.test(region) ? region : fallback;
}

export async function getGlobalTmdbRegion(): Promise<string> {
  const settings = await db.orm.public.AppSettings.select("countryCode").upsert(
    {
      create: { id: 1, countryCode: DEFAULT_TMDB_REGION },
      update: {},
      conflictOn: ["id"],
    },
  );
  return normalizeTmdbRegion(settings.countryCode);
}

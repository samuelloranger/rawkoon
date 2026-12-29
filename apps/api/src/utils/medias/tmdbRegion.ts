import { db } from "@rawkoon/api/db/kysely";

export const DEFAULT_TMDB_REGION = "US";

export function normalizeTmdbRegion(
  value: string | null | undefined,
  fallback = DEFAULT_TMDB_REGION,
): string {
  const region = value?.trim().toUpperCase();
  return region && /^[A-Z]{2}$/.test(region) ? region : fallback;
}

export async function getGlobalTmdbRegion(): Promise<string> {
  // Keeps updated_at on an existing row: an upsert without changes did not bump it.
  const settings = await db
    .insertInto("appSettings")
    .values({
      id: 1,
      countryCode: DEFAULT_TMDB_REGION,
      updatedAt: new Date(),
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        updatedAt: (eb) => eb.ref("appSettings.updatedAt"),
      }),
    )
    .returning("countryCode")
    .executeTakeFirstOrThrow();
  return normalizeTmdbRegion(settings.countryCode);
}

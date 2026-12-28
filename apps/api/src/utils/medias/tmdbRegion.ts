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
    .insertInto("app_settings")
    .values({
      id: 1,
      country_code: DEFAULT_TMDB_REGION,
      updated_at: new Date(),
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        updated_at: (eb) => eb.ref("app_settings.updated_at"),
      }),
    )
    .returning("country_code")
    .executeTakeFirstOrThrow();
  return normalizeTmdbRegion(settings.country_code);
}

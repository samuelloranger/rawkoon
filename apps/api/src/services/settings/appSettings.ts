import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { DEFAULT_TMDB_REGION } from "@rawkoon/api/utils/medias/tmdbRegion";

export function getOrCreateAppSettings() {
  return upsertAppSettings(null, {});
}

export type AppSettingsUpdate = {
  countryCode?: string;
  upcomingWindowMonths?: number;
  upcomingLanguages?: string;
  booksEnabled?: boolean;
};

export async function upsertAppSettings(
  countryCode: string | null,
  update: AppSettingsUpdate,
) {
  const now = new Date();
  const changes = toColumns(update);
  // updated_at moves only when the update has a field to write.
  const changed = Object.values(changes).some((value) => value !== undefined);
  const row = await db
    .insertInto("app_settings")
    .values({
      id: 1,
      country_code: countryCode ?? DEFAULT_TMDB_REGION,
      updated_at: now,
    })
    .onConflict((oc) =>
      oc
        .column("id")
        .doUpdateSet(
          changed
            ? { ...changes, updated_at: now }
            : { updated_at: (eb) => eb.ref("app_settings.updated_at") },
        ),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

export async function getBooksEnabled(): Promise<boolean> {
  const row = await db
    .selectFrom("app_settings")
    .select("books_enabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  return row?.books_enabled ?? false;
}

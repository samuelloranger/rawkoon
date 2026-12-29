import { db } from "@rawkoon/api/db/kysely";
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
  const changes = update;
  // updated_at moves only when the update has a field to write.
  const changed = Object.values(changes).some((value) => value !== undefined);
  const row = await db
    .insertInto("appSettings")
    .values({
      id: 1,
      countryCode: countryCode ?? DEFAULT_TMDB_REGION,
      updatedAt: now,
    })
    .onConflict((oc) =>
      oc
        .column("id")
        .doUpdateSet(
          changed
            ? { ...changes, updatedAt: now }
            : { updatedAt: (eb) => eb.ref("appSettings.updatedAt") },
        ),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

export async function getBooksEnabled(): Promise<boolean> {
  const row = await db
    .selectFrom("appSettings")
    .select("booksEnabled")
    .where("id", "=", 1)
    .executeTakeFirst();
  return row?.booksEnabled ?? false;
}

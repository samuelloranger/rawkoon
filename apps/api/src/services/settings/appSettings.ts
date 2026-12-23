import { db } from "@rawkoon/api/db/client";
import { DEFAULT_TMDB_REGION } from "@rawkoon/api/utils/medias/tmdbRegion";

export function getOrCreateAppSettings() {
  return db.orm.public.AppSettings.upsert({
    create: { id: 1, countryCode: DEFAULT_TMDB_REGION },
    update: {},
    conflictOn: ["id"],
  });
}

export type AppSettingsUpdate = {
  countryCode?: string;
  upcomingWindowMonths?: number;
  upcomingLanguages?: string;
  booksEnabled?: boolean;
};

export function upsertAppSettings(
  countryCode: string | null,
  update: AppSettingsUpdate,
) {
  return db.orm.public.AppSettings.upsert({
    create: { id: 1, countryCode: countryCode ?? DEFAULT_TMDB_REGION },
    update,
    conflictOn: ["id"],
  });
}

export async function getBooksEnabled(): Promise<boolean> {
  const row = await db.orm.public.AppSettings.whereUnique({ id: 1 })
    .select("booksEnabled")
    .first();
  return row?.booksEnabled ?? false;
}

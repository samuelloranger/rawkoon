import { z } from "zod";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { SeasonMode } from "@rawkoon/shared/types";
import { APP_DISPLAY_TIMEZONE, localDateYmd } from "@rawkoon/shared/utils/date";

export const seasonModeSchema = z.enum(["all", "future", "latest", "pick"]);

export type SeasonChoice = {
  seasonMode: SeasonMode;
  seasons?: number[];
};

type PlanEpisode = { id: number; season: number; airDate: Date | null };

/** Ids of the regular episodes a season choice monitors; specials are never picked. */
export function planMonitoredEpisodes(
  choice: SeasonChoice,
  episodes: PlanEpisode[],
  now: Date = new Date(),
  timeZone: string = APP_DISPLAY_TIMEZONE,
): Set<number> {
  const regular = episodes.filter((e) => e.season > 0);
  // airDate is date-only (UTC midnight): compare calendar days in the app's
  // timezone, so tonight's episode is still future and tomorrow's isn't aired.
  const today = localDateYmd(timeZone, now);
  const isFuture = (e: PlanEpisode) =>
    e.airDate == null || e.airDate.toISOString().slice(0, 10) >= today;
  let picked: PlanEpisode[];
  switch (choice.seasonMode) {
    case "all":
      picked = regular;
      break;
    case "future":
      picked = regular.filter(isFuture);
      break;
    case "latest": {
      // An announced season with nothing aired yet is not "latest"; its episodes are future anyway.
      const aired = regular.filter((e) => !isFuture(e));
      const latest = Math.max(0, ...aired.map((e) => e.season));
      picked = regular.filter((e) => e.season === latest || isFuture(e));
      break;
    }
    case "pick": {
      const wanted = new Set(choice.seasons ?? []);
      picked = regular.filter((e) => wanted.has(e.season));
      break;
    }
  }
  return new Set(picked.map((e) => e.id));
}

/** Sets every regular episode's monitored flag from a season choice. */
export async function applySeasonChoice(
  mediaId: number,
  choice: SeasonChoice,
): Promise<void> {
  const episodes = await db
    .selectFrom("library_episodes")
    .select(["id", "season", "air_date as airDate"])
    .where("media_id", "=", mediaId)
    .where("season", ">", 0)
    .execute();
  const ids = [...planMonitoredEpisodes(choice, episodes)];
  await db
    .updateTable("library_episodes")
    .set({ monitored: true })
    .where("media_id", "=", mediaId)
    .where("season", ">", 0)
    .where("id", "in", ids)
    .executeTakeFirstOrThrow();
  await db
    .updateTable("library_episodes")
    .set({ monitored: false })
    .where("media_id", "=", mediaId)
    .where("season", ">", 0)
    .where("id", "not in", ids)
    .executeTakeFirstOrThrow();
}

/** "future" only makes sense when later seasons are monitored, so it forces the flag on. */
export function effectiveMonitorNewSeasons(
  mode: SeasonMode,
  monitorNewSeasons: boolean,
): boolean {
  return mode === "future" ? true : monitorNewSeasons;
}

export type ResolvedSeasonChoice = {
  choice: SeasonChoice;
  monitorNewSeasons: boolean;
};

type SeasonDefaults = {
  defaultSeasonMode?: string | null;
  defaultMonitorNewSeasons?: boolean | null;
} | null;

/**
 * Merges a client's season input over the settings defaults. Returns an error
 * message for input the API rejects: seasons without "pick", or "pick" with none.
 */
export function resolveSeasonChoice(
  input: {
    seasonMode?: SeasonMode | null;
    seasons?: number[] | null;
    monitorNewSeasons?: boolean | null;
  },
  settings: SeasonDefaults,
): ResolvedSeasonChoice | { error: string } {
  const seasons = input.seasons ?? undefined;
  if (input.seasonMode === "pick") {
    if (!seasons || seasons.length === 0) {
      return { error: "seasons must not be empty when season_mode is pick" };
    }
  } else if (seasons !== undefined) {
    return { error: "seasons is only valid when season_mode is pick" };
  }
  const defaultMode = (settings?.defaultSeasonMode ?? "all") as SeasonMode;
  const seasonMode = input.seasonMode ?? defaultMode;
  const monitorNewSeasons = effectiveMonitorNewSeasons(
    seasonMode,
    input.monitorNewSeasons ?? settings?.defaultMonitorNewSeasons ?? true,
  );
  return { choice: { seasonMode, seasons }, monitorNewSeasons };
}

/** "Manage seasons": re-plans episode monitoring and saves the new-season flag. */
export async function setMonitoredSeasons(
  mediaId: number,
  choice: SeasonChoice,
  monitorNewSeasons: boolean,
): Promise<boolean> {
  const stored = effectiveMonitorNewSeasons(
    choice.seasonMode,
    monitorNewSeasons,
  );
  await applySeasonChoice(mediaId, choice);
  await touch(db, "library_media")
    .set({ monitor_new_seasons: stored })
    .where("id", "=", mediaId)
    .returning("id")
    .executeTakeFirstOrThrow();
  return stored;
}

/** Saves only the new-season flag; episode monitoring is untouched. */
export async function setMonitorNewSeasons(
  mediaId: number,
  monitorNewSeasons: boolean,
): Promise<boolean> {
  await touch(db, "library_media")
    .set({ monitor_new_seasons: monitorNewSeasons })
    .where("id", "=", mediaId)
    .returning("id")
    .executeTakeFirstOrThrow();
  return monitorNewSeasons;
}

/** The settings-backed form of resolveSeasonChoice, for callers that don't hold the settings row. */
export async function resolveSeasonChoiceWithSettings(
  input: Parameters<typeof resolveSeasonChoice>[0],
): Promise<ResolvedSeasonChoice | { error: string }> {
  const settings = await db
    .selectFrom("media_settings")
    .select([
      "default_season_mode as defaultSeasonMode",
      "default_monitor_new_seasons as defaultMonitorNewSeasons",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  return resolveSeasonChoice(input, settings ?? null);
}

/** The add-dialog switches, readable by any client before it decides to open the dialog. */
export async function getAddDialogFlags() {
  const row = await db
    .selectFrom("media_settings")
    .select([
      "ask_before_adding as askBeforeAdding",
      "requesters_choose_seasons as requestersChooseSeasons",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  return {
    ask_before_adding: row?.askBeforeAdding ?? true,
    requesters_choose_seasons: row?.requestersChooseSeasons ?? true,
  };
}

/** Whether non-admins may pick seasons when requesting a show. */
export async function requestersMayChooseSeasons(): Promise<boolean> {
  return (await getAddDialogFlags()).requesters_choose_seasons;
}

/**
 * The season input an approval resolves: the admin's own, else the request's.
 * A request without a choice means every season, never the add-dialog default.
 */
export function approvalSeasonInput(
  req: { seasonMode: string | null; seasons: number[] },
  input: {
    seasonMode?: SeasonMode;
    seasons?: number[];
    monitorNewSeasons?: boolean;
  },
): Parameters<typeof resolveSeasonChoice>[0] {
  if (input.seasonMode !== undefined || input.seasons !== undefined) {
    // Seasons sent alone can only mean a pick.
    return {
      seasonMode: input.seasonMode ?? "pick",
      seasons: input.seasons,
      monitorNewSeasons: input.monitorNewSeasons,
    };
  }
  return {
    seasonMode: (req.seasonMode as SeasonMode | null) ?? "all",
    seasons: req.seasons.length > 0 ? req.seasons : undefined,
    monitorNewSeasons: input.monitorNewSeasons,
  };
}

/** The season choice an approval applies, merged over the settings defaults. */
export function resolveApprovalSeasons(
  req: Parameters<typeof approvalSeasonInput>[0],
  input: Parameters<typeof approvalSeasonInput>[1],
) {
  return resolveSeasonChoiceWithSettings(approvalSeasonInput(req, input));
}

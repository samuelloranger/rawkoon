/**
 * Day-before theatrical release reminders for watchlist movies (TMDB release date).
 * Runs on a schedule; skips night hours (same window as other user notifications).
 */

import { APP_PATHS } from "@rawkoon/shared/constants";
import { buildNotificationUrl } from "@rawkoon/shared/utils";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import type { Models, Shape } from "@rawkoon/api/db/types";
import { loadTmdbConfig } from "@rawkoon/api/utils/medias/tmdbFetcherCore";
import { fetchMediaDetails } from "@rawkoon/api/utils/medias/tmdbFetcherDetails";
import { formatDateInTimezone } from "@rawkoon/api/utils";
import { createAndQueueNotification } from "./notificationService";
import { notificationCopy } from "@rawkoon/api/services/notification/notificationCopy";
import { getNotificationTarget } from "@rawkoon/api/services/notification/notificationPreferences";

type ReminderItem = Shape<
  Models.public_WatchlistItem,
  { user: { "+": "id" | "locale" } }
>;

/** Subtract 1 day timezone-safely in UTC. */
function dayBefore(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/** Returns true when a reminder was sent. */
async function remindIfDue(
  item: ReminderItem,
  apiKey: string,
  todayStr: string,
): Promise<boolean> {
  // movieReleaseDate is a "YYYY-MM-DD" string (a DATE column), so it needs no conversion.
  let releaseYmd: string | null = item.movieReleaseDate;
  let reminderSentFor = item.releaseReminderSentFor;

  // TMDB dates move; re-confirm a cached date on the one day a reminder can fire.
  const dueToday =
    releaseYmd !== null &&
    reminderSentFor !== releaseYmd &&
    dayBefore(releaseYmd) === todayStr;

  if (!releaseYmd || dueToday) {
    const details = await fetchMediaDetails(apiKey, "movie", item.tmdbId);
    const prevYmd = releaseYmd;
    releaseYmd = details.release_date;
    if (releaseYmd !== prevYmd) {
      if (releaseYmd) reminderSentFor = null;
      requireRow(
        await db.orm.public.WatchlistItem.whereUnique({
          id: item.id,
        }).updateFirst({
          movieReleaseDate: releaseYmd,
          ...(releaseYmd ? { releaseReminderSentFor: null } : {}),
        }),
      );
    }
    if (!releaseYmd) return false;
  }

  // Skip movies releasing more than 5 days from now
  const releaseMs = new Date(`${releaseYmd}T00:00:00.000Z`).getTime();
  if (releaseMs - Date.now() > 5 * 24 * 60 * 60 * 1000) return false;
  if (reminderSentFor === releaseYmd) return false;
  if (todayStr !== dayBefore(releaseYmd)) return false;

  const target = await getNotificationTarget(item.userId);
  const locale = target?.locale ?? item.user.locale ?? "en";
  const title = notificationCopy(locale, "movie_release_reminder_title", {
    title: item.title,
  });
  const body = notificationCopy(locale, "movie_release_reminder_body", {
    title: item.title,
  });

  const ok = await createAndQueueNotification(
    item.userId,
    title,
    body,
    "movie_release_reminder",
    buildNotificationUrl(APP_PATHS.findWatchlist),
    { tmdb_id: item.tmdbId, watchlist_item_id: item.id },
    item.posterUrl ?? undefined,
    { preferenceKey: "movie_release_reminder" },
  );
  if (!ok) return false;

  requireRow(
    await db.orm.public.WatchlistItem.whereUnique({ id: item.id }).updateFirst({
      releaseReminderSentFor: releaseYmd,
    }),
  );
  return true;
}

export async function checkMovieReleaseReminders(): Promise<void> {
  console.log("[CRON] Running checkMovieReleaseReminders...");

  const tmdbConfig = await loadTmdbConfig();
  if (!tmdbConfig?.api_key) {
    console.log("[CRON] checkMovieReleaseReminders: TMDB not configured, skip");
    return;
  }

  const rows = await db.orm.public.WatchlistItem.where({ mediaType: "movie" })
    .include("user", (u) => u.select("id", "locale"))
    .all();
  // user is a required relation; the include types it as nullable.
  const items = rows.map((item) => ({ ...item, user: requireRow(item.user) }));

  const todayStr = formatDateInTimezone(new Date());
  let sent = 0;

  for (const item of items) {
    // One failing item must not skip every later user's reminder.
    try {
      if (await remindIfDue(item, tmdbConfig.api_key, todayStr)) sent++;
    } catch (e) {
      console.warn(
        `[CRON] checkMovieReleaseReminders: failed for watchlist item ${item.id}:`,
        e,
      );
    }
  }

  if (sent > 0) {
    console.log(
      `[CRON] checkMovieReleaseReminders: sent ${sent} notification(s)`,
    );
  }
}

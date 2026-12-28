import { loadConfig } from "@rawkoon/api/config";
import { db } from "@rawkoon/api/db/kysely";
import {
  buildSeriesStats,
  calendarDateInTz,
  creditSeconds,
  isoWeekDays,
  streakDays,
  type SeriesBookInput,
} from "@rawkoon/api/services/books/listeningStatsMath";
import type { BookListeningStats } from "@rawkoon/shared/types";

export function ymdToUtcDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

export async function incrementDaily(
  userId: string,
  receivedAt: Date,
  seconds: number,
): Promise<void> {
  if (seconds <= 0) return;
  const day = ymdToUtcDate(calendarDateInTz(receivedAt, loadConfig().TZ));
  await db
    .insertInto("book_listening_daily")
    .values({ user_id: userId, day, seconds })
    .onConflict((oc) =>
      oc.columns(["user_id", "day"]).doUpdateSet((eb) => ({
        seconds: eb("book_listening_daily.seconds", "+", seconds),
      })),
    )
    .execute();
}

export async function applyListeningCredit(input: {
  userId: string;
  created: boolean;
  previous: { positionSecs: number; receivedAt: Date } | null;
  newPosition: number;
  receivedAt: Date;
}): Promise<void> {
  if (input.created || !input.previous) return;
  const elapsed =
    (input.receivedAt.getTime() - input.previous.receivedAt.getTime()) / 1000;
  const credited = creditSeconds(
    input.previous.positionSecs,
    input.newPosition,
    elapsed,
  );
  if (credited <= 0) return;
  try {
    await incrementDaily(input.userId, input.receivedAt, credited);
  } catch (error) {
    console.error("[listeningStats] credit failed:", error);
  }
}

/** Each book with its audiobook edition's progress for this user, grouped in code. */
async function loadSeriesBooks(userId: string): Promise<SeriesBookInput[]> {
  const books = await db
    .selectFrom("library_books")
    .select(["id", "title", "series_name"])
    .execute();
  const editions = await db
    .selectFrom("book_editions")
    .select(["id", "book_id"])
    .where("kind", "=", "audiobook")
    .where(
      "book_id",
      "in",
      books.map((b) => b.id),
    )
    .execute();
  const progress = await db
    .selectFrom("book_listening_progress")
    .select([
      "edition_id",
      "finished",
      "position_secs",
      "total_duration_secs",
      "updated_at",
    ])
    .where("user_id", "=", userId)
    .where(
      "edition_id",
      "in",
      editions.map((e) => e.id),
    )
    .execute();
  return books.map((book) => {
    const edition = editions.find((e) => e.book_id === book.id);
    const row = progress.find((p) => p.edition_id === edition?.id);
    return {
      seriesName: book.series_name,
      title: book.title,
      hasAudiobook: edition !== undefined,
      finished: row?.finished ?? false,
      positionSecs: row?.position_secs ?? 0,
      totalDurationSecs: row?.total_duration_secs ?? 0,
      updatedAtMs: row?.updated_at.getTime() ?? null,
    };
  });
}

export async function getListeningStats(
  userId: string,
  now = new Date(),
): Promise<BookListeningStats> {
  const timezone = loadConfig().TZ;
  const todayYmd = calendarDateInTz(now, timezone);

  const [dailyRows, books] = await Promise.all([
    db
      .selectFrom("book_listening_daily")
      .select(["day", "seconds"])
      .where("user_id", "=", userId)
      .orderBy("day", "asc")
      .execute(),
    loadSeriesBooks(userId),
  ]);

  const dailyMap = new Map<string, number>();
  for (const row of dailyRows) {
    const ymd = row.day.toISOString().slice(0, 10);
    dailyMap.set(ymd, row.seconds);
  }

  const since =
    dailyRows.length > 0 ? dailyRows[0].day.toISOString().slice(0, 10) : null;

  const week = isoWeekDays(todayYmd).map((day) => ({
    day,
    seconds: dailyMap.get(day) ?? 0,
  }));
  const today_secs = dailyMap.get(todayYmd) ?? 0;
  const week_secs = week.reduce((sum, entry) => sum + entry.seconds, 0);

  const daysWithSeconds = new Set(
    [...dailyMap.entries()]
      .filter(([, seconds]) => seconds > 0)
      .map(([day]) => day),
  );
  const streak_days = streakDays(daysWithSeconds, todayYmd);

  return {
    timezone,
    today_secs,
    week_secs,
    streak_days,
    since,
    week,
    series: buildSeriesStats(books),
  };
}

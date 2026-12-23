import { loadConfig } from "@rawkoon/api/config";
import { db } from "@rawkoon/api/db/client";
import {
  buildSeriesStats,
  calendarDateInTz,
  creditSeconds,
  isoWeekDays,
  streakDays,
  type SeriesBookInput,
} from "@rawkoon/api/services/books/listeningStatsMath";
import type { BookListeningStats } from "@rawkoon/shared/types";

export async function incrementDaily(
  userId: string,
  receivedAt: Date,
  seconds: number,
): Promise<void> {
  if (seconds <= 0) return;
  const day = calendarDateInTz(receivedAt, loadConfig().TZ);
  // One statement: an upsert cannot add to the existing seconds in Prisma 8.
  await db.execute(
    db.raw.sql`
    INSERT INTO book_listening_daily (user_id, day, seconds)
    VALUES (${userId}, ${day}::date, ${seconds})
    ON CONFLICT (user_id, day)
    DO UPDATE SET seconds = book_listening_daily.seconds + EXCLUDED.seconds
  `
      .affectedCount()
      .build(),
  );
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

export async function getListeningStats(
  userId: string,
  now = new Date(),
): Promise<BookListeningStats> {
  const timezone = loadConfig().TZ;
  const todayYmd = calendarDateInTz(now, timezone);

  const [dailyRows, books] = await Promise.all([
    db.orm.public.BookListeningDaily.where({ userId })
      .orderBy((d) => d.day.asc())
      .all(),
    db.orm.public.LibraryBook.select("title", "seriesName")
      .include("editions", (e) =>
        e
          .where({ kind: "audiobook" })
          .select("id")
          .include("progress", (p) =>
            p
              .where({ userId })
              .select(
                "finished",
                "positionSecs",
                "totalDurationSecs",
                "updatedAt",
              ),
          ),
      )
      .all(),
  ]);

  const dailyMap = new Map<string, number>();
  for (const row of dailyRows) {
    dailyMap.set(row.day, row.seconds);
  }

  const since = dailyRows.length > 0 ? dailyRows[0].day : null;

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

  const seriesBooks: SeriesBookInput[] = books.map((book) => {
    const progress = book.editions[0]?.progress[0];
    return {
      seriesName: book.seriesName,
      title: book.title,
      hasAudiobook: book.editions.length > 0,
      finished: progress?.finished ?? false,
      positionSecs: progress?.positionSecs ?? 0,
      totalDurationSecs: progress?.totalDurationSecs ?? 0,
      updatedAtMs: progress?.updatedAt.getTime() ?? null,
    };
  });

  return {
    timezone,
    today_secs,
    week_secs,
    streak_days,
    since,
    week,
    series: buildSeriesStats(seriesBooks),
  };
}

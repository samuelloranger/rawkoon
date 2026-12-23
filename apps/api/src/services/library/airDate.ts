/**
 * A @db.Date column reads as "YYYY-MM-DD" on Prisma 8. Callers were written for
 * the UTC-midnight Date Prisma 7 returned, so episode rows are converted back here.
 */
export function airDateToDate(ymd: string | null): Date | null {
  return ymd === null ? null : new Date(`${ymd}T00:00:00.000Z`);
}

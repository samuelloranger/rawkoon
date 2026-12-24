import type { LibraryHealthIssue, LibraryHealthSummary } from "@rawkoon/shared";
import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { Json } from "@rawkoon/api/db/types";
import { collectLibraryIntegrityIssues } from "@rawkoon/api/services/libraryIntegrity/libraryIntegrityCollectors";
import {
  libraryHealthEmptySummary,
  summarizeLibraryHealthIssues,
  type LibraryIntegrityResult,
  type LibraryIntegrityStatus,
} from "@rawkoon/api/services/libraryIntegrity/libraryIntegritySummary";

/** `jsonb()`'s SQL typed as a JSON column: its type rejects these shared interfaces. */
const jsonColumn = (value: unknown) =>
  sql<Json>`${JSON.stringify(value)}::jsonb`;

/** Maximum persisted library health runs before deleting oldest */
const MAX_LIBRARY_HEALTH_LOG_ROWS = 200;

let integrityCheckRunning = false;

async function pruneOldLibraryHealthLogs(): Promise<void> {
  const { n } = await db
    .selectFrom("library_health_log")
    .select((eb) => eb.fn.countAll().as("n"))
    .executeTakeFirstOrThrow();
  const total = Number(n);
  if (total <= MAX_LIBRARY_HEALTH_LOG_ROWS) return;
  const deleteCount = total - MAX_LIBRARY_HEALTH_LOG_ROWS;
  const stale = await db
    .selectFrom("library_health_log")
    .select("id")
    .orderBy("started_at", "asc")
    .limit(deleteCount)
    .execute();
  const ids = stale.map((s) => s.id);
  if (ids.length === 0) return;
  await db.deleteFrom("library_health_log").where("id", "in", ids).execute();
}

async function persistLibraryRun(data: {
  status: LibraryIntegrityStatus;
  trigger: string;
  startedAt: Date;
  completedAt: Date;
  durationMs: number;
  summary: LibraryHealthSummary;
  issues: LibraryHealthIssue[];
  warnings: string[];
  error: string | null;
}): Promise<void> {
  await db
    .insertInto("library_health_log")
    .values({
      status: data.status,
      trigger: data.trigger,
      started_at: data.startedAt,
      completed_at: data.completedAt,
      duration_ms: data.durationMs,
      summary: jsonColumn(data.summary),
      issues: jsonColumn(data.issues),
      warnings: data.warnings,
      error: data.error,
    })
    .execute();
  await pruneOldLibraryHealthLogs();
}

export async function checkLibraryIntegrity(): Promise<{
  issues: LibraryHealthIssue[];
  warnings: string[];
}> {
  return collectLibraryIntegrityIssues();
}

export async function runLibraryIntegrityCheck(options?: {
  trigger?: string;
  persist?: boolean;
}): Promise<LibraryIntegrityResult> {
  const trigger = options?.trigger ?? "manual";
  const persist = options?.persist ?? true;

  if (integrityCheckRunning) {
    console.warn(
      "[libraryIntegrity] check already running — skipping duplicate run",
    );
    const now = new Date();
    const skipped: LibraryIntegrityResult = {
      status: "skipped",
      trigger,
      started_at: now.toISOString(),
      completed_at: now.toISOString(),
      duration_ms: 0,
      summary: libraryHealthEmptySummary(),
      issues: [],
      warnings: [
        "Library integrity check already running — this run was skipped.",
      ],
      error: null,
    };

    if (persist) {
      await persistLibraryRun({
        status: skipped.status,
        trigger,
        startedAt: now,
        completedAt: now,
        durationMs: 0,
        summary: skipped.summary,
        issues: [],
        warnings: skipped.warnings,
        error: null,
      });
    }

    return skipped;
  }

  const startedAt = new Date();
  const started = Date.now();

  integrityCheckRunning = true;
  try {
    const { issues, warnings } = await checkLibraryIntegrity();
    const completedAt = new Date();
    const result: LibraryIntegrityResult = {
      status: "success",
      trigger,
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
      duration_ms: Date.now() - started,
      summary: summarizeLibraryHealthIssues(issues),
      issues,
      warnings,
      error: null,
    };

    if (persist) {
      await persistLibraryRun({
        status: result.status,
        trigger,
        startedAt,
        completedAt,
        durationMs: result.duration_ms,
        summary: result.summary,
        issues: result.issues,
        warnings,
        error: null,
      });
    }

    return result;
  } catch (error) {
    const completedAt = new Date();
    const message = error instanceof Error ? error.message : String(error);
    const result: LibraryIntegrityResult = {
      status: "failed",
      trigger,
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
      duration_ms: Date.now() - started,
      summary: libraryHealthEmptySummary(),
      issues: [],
      warnings: [],
      error: message,
    };

    if (persist) {
      await persistLibraryRun({
        status: result.status,
        trigger,
        startedAt,
        completedAt,
        durationMs: result.duration_ms,
        summary: result.summary,
        issues: [],
        warnings: [],
        error: message,
      });
    }

    return result;
  } finally {
    integrityCheckRunning = false;
  }
}

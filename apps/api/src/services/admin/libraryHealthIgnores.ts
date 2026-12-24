import type { LibraryHealthIgnore, LibraryHealthIssue } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { libraryHealthIssueKey } from "@rawkoon/api/services/libraryIntegrity/libraryHealthIgnoreFilter";
import { formatIso } from "@rawkoon/api/utils";

type IgnoreRow = {
  id: number;
  issueKey: string;
  kind: string;
  title: string | null;
  detail: string;
  createdAt: Date;
};

function toIgnore(row: IgnoreRow): LibraryHealthIgnore {
  return {
    id: row.id,
    issue_key: row.issueKey,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    created_at: formatIso(row.createdAt) ?? row.createdAt.toISOString(),
  };
}

export async function listIgnoredIssueKeys(): Promise<Set<string>> {
  const rows = await db
    .selectFrom("library_health_ignores")
    .select("issue_key")
    .execute();
  return new Set(rows.map((row) => row.issue_key));
}

export async function listLibraryHealthIgnores(): Promise<
  LibraryHealthIgnore[]
> {
  const rows = await db
    .selectFrom("library_health_ignores")
    .selectAll()
    .orderBy("created_at", "desc")
    .execute();
  return rows.map((row) => toIgnore(camelRow(row)));
}

/** Ignores an issue from the latest run; the key must name one of its issues. */
export async function ignoreLibraryHealthIssue(
  issueKey: string,
): Promise<
  { kind: "ok"; ignore: LibraryHealthIgnore } | { kind: "not_found" }
> {
  const latest = await db
    .selectFrom("library_health_log")
    .select((eb) =>
      eb.ref("issues").$castTo<LibraryHealthIssue[]>().as("issues"),
    )
    .orderBy("started_at", "desc")
    .limit(1)
    .executeTakeFirst();
  const issues = Array.isArray(latest?.issues) ? latest.issues : [];
  const issue = issues.find(
    (candidate) => libraryHealthIssueKey(candidate) === issueKey,
  );
  if (!issue) return { kind: "not_found" };

  // The no-op update returns the existing row when the issue is already ignored.
  const row = await db
    .insertInto("library_health_ignores")
    .values({
      issue_key: issueKey,
      kind: issue.kind,
      title: issue.title ?? null,
      detail: issue.detail,
    })
    .onConflict((oc) =>
      oc.column("issue_key").doUpdateSet({
        issue_key: (eb) => eb.ref("excluded.issue_key"),
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return { kind: "ok", ignore: toIgnore(camelRow(row)) };
}

/** Counts the issue again; false when there was no such ignore. */
export async function restoreLibraryHealthIssue(id: number): Promise<boolean> {
  const { numDeletedRows } = await db
    .deleteFrom("library_health_ignores")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  return Number(numDeletedRows) > 0;
}

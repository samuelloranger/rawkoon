import type { Selectable } from "kysely";
import type { LibraryHealthIgnores } from "@rawkoon/api/db/types";
import type { LibraryHealthIgnore, LibraryHealthIssue } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/kysely";
import { libraryHealthIssueKey } from "@rawkoon/api/services/libraryIntegrity/libraryHealthIgnoreFilter";
import { formatIso } from "@rawkoon/api/utils";

function toIgnore(row: Selectable<LibraryHealthIgnores>): LibraryHealthIgnore {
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
    .selectFrom("libraryHealthIgnores")
    .select("issueKey")
    .execute();
  return new Set(rows.map((row) => row.issueKey));
}

export async function listLibraryHealthIgnores(): Promise<
  LibraryHealthIgnore[]
> {
  const rows = await db
    .selectFrom("libraryHealthIgnores")
    .selectAll()
    .orderBy("createdAt", "desc")
    .execute();
  return rows.map((row) => toIgnore(row));
}

/** Ignores an issue from the latest run; the key must name one of its issues. */
export async function ignoreLibraryHealthIssue(
  issueKey: string,
): Promise<
  { kind: "ok"; ignore: LibraryHealthIgnore } | { kind: "not_found" }
> {
  const latest = await db
    .selectFrom("libraryHealthLog")
    .select((eb) =>
      eb.ref("issues").$castTo<LibraryHealthIssue[]>().as("issues"),
    )
    .orderBy("startedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  const issues = Array.isArray(latest?.issues) ? latest.issues : [];
  const issue = issues.find(
    (candidate) => libraryHealthIssueKey(candidate) === issueKey,
  );
  if (!issue) return { kind: "not_found" };

  // The no-op update returns the existing row when the issue is already ignored.
  const row = await db
    .insertInto("libraryHealthIgnores")
    .values({
      issueKey,
      kind: issue.kind,
      title: issue.title ?? null,
      detail: issue.detail,
    })
    .onConflict((oc) =>
      oc.column("issueKey").doUpdateSet({
        issueKey: (eb) => eb.ref("excluded.issueKey"),
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return { kind: "ok", ignore: toIgnore(row) };
}

/** Counts the issue again; false when there was no such ignore. */
export async function restoreLibraryHealthIssue(id: number): Promise<boolean> {
  const { numDeletedRows } = await db
    .deleteFrom("libraryHealthIgnores")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  return Number(numDeletedRows) > 0;
}

import type { LibraryHealthIgnore, LibraryHealthIssue } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/client";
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
  const rows = await db.orm.public.LibraryHealthIgnore.select("issueKey").all();
  return new Set(rows.map((row) => row.issueKey));
}

export async function listLibraryHealthIgnores(): Promise<
  LibraryHealthIgnore[]
> {
  const rows = await db.orm.public.LibraryHealthIgnore.orderBy((r) =>
    r.createdAt.desc(),
  ).all();
  return rows.map(toIgnore);
}

/** Ignores an issue from the latest run; the key must name one of its issues. */
export async function ignoreLibraryHealthIssue(
  issueKey: string,
): Promise<
  { kind: "ok"; ignore: LibraryHealthIgnore } | { kind: "not_found" }
> {
  const latest = await db.orm.public.LibraryHealthLog.orderBy((r) =>
    r.startedAt.desc(),
  )
    .select("issues")
    .first();
  const issues = Array.isArray(latest?.issues)
    ? (latest.issues as LibraryHealthIssue[])
    : [];
  const issue = issues.find(
    (candidate) => libraryHealthIssueKey(candidate) === issueKey,
  );
  if (!issue) return { kind: "not_found" };

  const row = await db.orm.public.LibraryHealthIgnore.upsert({
    create: {
      issueKey,
      kind: issue.kind,
      title: issue.title ?? null,
      detail: issue.detail,
    },
    update: {},
    conflictOn: ["issueKey"],
  });
  return { kind: "ok", ignore: toIgnore(row) };
}

/** Counts the issue again; false when there was no such ignore. */
export async function restoreLibraryHealthIssue(id: number): Promise<boolean> {
  const count = await db.orm.public.LibraryHealthIgnore.where({
    id,
  }).deleteAndCount();
  return count > 0;
}

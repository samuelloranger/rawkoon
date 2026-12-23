import { db } from "@rawkoon/api/db/client";

const WINDOW_DAYS = 30;

export async function loadJanitorStats() {
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  const groups = await db.orm.public.GrabBlocklist.where((r) =>
    r.blockedAt.gte(since),
  )
    .where((r) => r.kind.isNotNull())
    .groupBy("kind")
    .aggregate((a) => ({ n: a.count() }));
  const count = (kind: string) => groups.find((g) => g.kind === kind)?.n ?? 0;
  return {
    days: WINDOW_DAYS,
    stalled: count("stalled"),
    malware: count("malware"),
    import_rejected: count("import_rejected"),
  };
}

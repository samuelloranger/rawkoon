import { db } from "@rawkoon/api/db/kysely";

const WINDOW_DAYS = 30;

export async function loadJanitorStats() {
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  const groups = await db
    .selectFrom("grab_blocklist")
    .select((eb) => ["kind", eb.fn.countAll().as("count")])
    .where("blocked_at", ">=", since)
    .where("kind", "is not", null)
    .groupBy("kind")
    .execute();
  const count = (kind: string) =>
    Number(groups.find((g) => g.kind === kind)?.count ?? 0);
  return {
    days: WINDOW_DAYS,
    stalled: count("stalled"),
    malware: count("malware"),
    import_rejected: count("import_rejected"),
  };
}

import type { Json } from "@rawkoon/api/db/types";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import { nowUtc } from "@rawkoon/api/utils";

export async function findIntegrationRow(
  type: string,
  options: { enabledOnly?: boolean } = {},
) {
  const row = await db
    .selectFrom("integrations")
    .selectAll()
    .where("type", "=", type)
    .$if(Boolean(options.enabledOnly), (q) => q.where("enabled", "=", true))
    .limit(1)
    .executeTakeFirst();
  return row ?? null;
}

export async function upsertIntegrationRow(input: {
  type: string;
  enabled: boolean;
  config: Json;
}) {
  const now = nowUtc();
  const { type, enabled, config } = input;
  const row = await db
    .insertInto("integrations")
    .values({
      type,
      enabled,
      config: jsonb(config),
      createdAt: now,
      updatedAt: now,
    })
    .onConflict((oc) =>
      oc.column("type").doUpdateSet({
        enabled,
        config: jsonb(config),
        updatedAt: now,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return row;
}

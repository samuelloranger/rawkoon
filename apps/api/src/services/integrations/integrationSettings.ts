import type { Json } from "@rawkoon/api/db/types";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow, jsonb } from "@rawkoon/api/db/rows";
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
  return row ? camelRow(row) : null;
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
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) =>
      oc.column("type").doUpdateSet({
        enabled,
        config: jsonb(config),
        updated_at: now,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return camelRow(row);
}

import { db } from "@rawkoon/api/db/client";
import type { Json } from "@rawkoon/api/db/types";

export function findIntegrationRow(
  type: string,
  options: { enabledOnly?: boolean } = {},
) {
  return db.orm.public.Integration.where({ type })
    .with((q) => options.enabledOnly === true && q.where({ enabled: true }))
    .first();
}

export function upsertIntegrationRow(input: {
  type: string;
  enabled: boolean;
  config: Json;
}) {
  const now = new Date();
  const { type, enabled, config } = input;
  return db.orm.public.Integration.upsert({
    create: { type, enabled, config, createdAt: now, updatedAt: now },
    update: { enabled, config, updatedAt: now },
    conflictOn: ["type"],
  });
}

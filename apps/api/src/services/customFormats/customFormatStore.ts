import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import type { Json } from "@rawkoon/api/db/types";

export const listCustomFormats = () =>
  db.orm.public.CustomFormat.orderBy((f) => f.name.asc()).all();

export const createCustomFormat = (name: string, conditions: Json) =>
  db.orm.public.CustomFormat.create({ name, conditions });

export type UpdateCustomFormatResult =
  | { status: "not_found" }
  | { status: "updated"; row: Awaited<ReturnType<typeof createCustomFormat>> };

export async function updateCustomFormat(
  id: number,
  name: string,
  conditions: Json,
): Promise<UpdateCustomFormatResult> {
  const existing = await db.orm.public.CustomFormat.whereUnique({ id }).first();
  if (!existing) return { status: "not_found" };
  const row = requireRow(
    await db.orm.public.CustomFormat.whereUnique({ id }).updateFirst({
      name,
      conditions,
    }),
  );
  return { status: "updated", row };
}

export type DeleteCustomFormatResult =
  { status: "not_found" } | { status: "in_use" } | { status: "deleted" };

export async function deleteCustomFormat(
  id: number,
): Promise<DeleteCustomFormatResult> {
  const existing = await db.orm.public.CustomFormat.whereUnique({ id }).first();
  if (!existing) return { status: "not_found" };
  const { inUse } = await db.orm.public.QualityProfileCustomFormat.where({
    customFormatId: id,
  }).aggregate((agg) => ({ inUse: agg.count() }));
  if (inUse > 0) return { status: "in_use" };
  requireRow(
    await db.orm.public.CustomFormat.whereUnique({ id }).deleteFirst(),
  );
  return { status: "deleted" };
}

import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { camelRow, jsonb } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";

export const listCustomFormats = async () =>
  (
    await db
      .selectFrom("custom_formats")
      .selectAll()
      .orderBy("name", "asc")
      .execute()
  ).map((row) => camelRow(row));

export const createCustomFormat = async (name: string, conditions: Json) =>
  camelRow(
    await db
      .insertInto("custom_formats")
      .values({
        name,
        conditions: jsonb(conditions),
        updated_at: new Date(),
      })
      .returningAll()
      .executeTakeFirstOrThrow(),
  );

export type UpdateCustomFormatResult =
  | { status: "not_found" }
  | { status: "updated"; row: Awaited<ReturnType<typeof createCustomFormat>> };

export async function updateCustomFormat(
  id: number,
  name: string,
  conditions: Json,
): Promise<UpdateCustomFormatResult> {
  const existing = await db
    .selectFrom("custom_formats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return { status: "not_found" };
  const row = await touch(db, "custom_formats")
    .set({ name, conditions: jsonb(conditions) })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirstOrThrow();
  return { status: "updated", row: camelRow(row) };
}

export type DeleteCustomFormatResult =
  { status: "not_found" } | { status: "in_use" } | { status: "deleted" };

export async function deleteCustomFormat(
  id: number,
): Promise<DeleteCustomFormatResult> {
  const existing = await db
    .selectFrom("custom_formats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return { status: "not_found" };
  const { n } = await db
    .selectFrom("quality_profile_custom_formats")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("custom_format_id", "=", id)
    .executeTakeFirstOrThrow();
  if (Number(n) > 0) return { status: "in_use" };
  await db
    .deleteFrom("custom_formats")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return { status: "deleted" };
}

import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { jsonb } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";

export const listCustomFormats = async () =>
  await db
    .selectFrom("customFormats")
    .selectAll()
    .orderBy("name", "asc")
    .execute();

export const createCustomFormat = async (name: string, conditions: Json) =>
  await db
    .insertInto("customFormats")
    .values({
      name,
      conditions: jsonb(conditions),
      updatedAt: new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();

export type UpdateCustomFormatResult =
  | { status: "not_found" }
  | { status: "updated"; row: Awaited<ReturnType<typeof createCustomFormat>> };

export async function updateCustomFormat(
  id: number,
  name: string,
  conditions: Json,
): Promise<UpdateCustomFormatResult> {
  const existing = await db
    .selectFrom("customFormats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return { status: "not_found" };
  const row = await touch(db, "customFormats")
    .set({ name, conditions: jsonb(conditions) })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirstOrThrow();
  return { status: "updated", row: row };
}

export type DeleteCustomFormatResult =
  { status: "not_found" } | { status: "in_use" } | { status: "deleted" };

export async function deleteCustomFormat(
  id: number,
): Promise<DeleteCustomFormatResult> {
  const existing = await db
    .selectFrom("customFormats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return { status: "not_found" };
  const { n } = await db
    .selectFrom("qualityProfileCustomFormats")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("customFormatId", "=", id)
    .executeTakeFirstOrThrow();
  if (Number(n) > 0) return { status: "in_use" };
  await db
    .deleteFrom("customFormats")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return { status: "deleted" };
}

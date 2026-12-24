import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

export const getStoredMetadataSourceOrder = async () =>
  (
    await db
      .selectFrom("media_settings")
      .select("book_metadata_source_order as bookMetadataSourceOrder")
      .where("id", "=", 1)
      .executeTakeFirst()
  )?.bookMetadataSourceOrder;

export const saveMetadataSourceOrder = async (order: string[]) => {
  await touch(db, "media_settings")
    .set({ book_metadata_source_order: order })
    .where("id", "=", 1)
    .returning("id")
    .executeTakeFirstOrThrow();
};

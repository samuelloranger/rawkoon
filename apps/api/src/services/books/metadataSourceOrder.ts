import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

export const getStoredMetadataSourceOrder = async () =>
  (
    await db
      .selectFrom("mediaSettings")
      .select("bookMetadataSourceOrder")
      .where("id", "=", 1)
      .executeTakeFirst()
  )?.bookMetadataSourceOrder;

export const saveMetadataSourceOrder = async (order: string[]) => {
  await touch(db, "mediaSettings")
    .set({ bookMetadataSourceOrder: order })
    .where("id", "=", 1)
    .returning("id")
    .executeTakeFirstOrThrow();
};

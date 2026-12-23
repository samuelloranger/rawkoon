import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

export const getStoredMetadataSourceOrder = async () => {
  const settings = await db.orm.public.MediaSettings.whereUnique({ id: 1 })
    .select("bookMetadataSourceOrder")
    .first();
  return settings?.bookMetadataSourceOrder;
};

export const saveMetadataSourceOrder = async (order: string[]) => {
  requireRow(
    await db.orm.public.MediaSettings.whereUnique({ id: 1 }).updateFirst({
      bookMetadataSourceOrder: order,
    }),
  );
};

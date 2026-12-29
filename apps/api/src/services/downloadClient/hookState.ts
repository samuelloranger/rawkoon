import { db } from "@rawkoon/api/db/kysely";

export async function hasPendingDownloadForHash(
  hash: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("downloadHistory")
    .select("id")
    .where("torrentHash", "=", hash)
    .where("completedAt", "is", null)
    .where("failed", "=", false)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export async function stampHookSeen(): Promise<void> {
  // upsert, not update: nothing seeds media_settings row 1, so `update`
  // fails on a fresh install. See indexerManager/factory.ts:18.
  const downloadHookLastSeenAt = new Date();
  await db
    .insertInto("mediaSettings")
    .values({
      id: 1,
      downloadHookLastSeenAt,
      updatedAt: downloadHookLastSeenAt,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        downloadHookLastSeenAt,
        updatedAt: downloadHookLastSeenAt,
      }),
    )
    .execute();
}

export async function readHookSettings() {
  const settings = await db
    .selectFrom("mediaSettings")
    .select([
      "downloadHookCallbackUrl",
      "downloadHookAutoConfigure",
      "downloadHookLastSeenAt",
      "downloadPollActiveHookedSecs",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  return {
    callbackUrl: settings?.downloadHookCallbackUrl ?? null,
    autoConfigure: settings?.downloadHookAutoConfigure ?? true,
    lastSeenAt: settings?.downloadHookLastSeenAt ?? null,
    activeHookedSecs: settings?.downloadPollActiveHookedSecs ?? 120,
  };
}

export async function saveHookSettings(input: {
  callbackUrl: string | null;
  autoConfigure: boolean;
  activeHookedSecs: number;
}): Promise<void> {
  const now = new Date();
  // upsert, not update: nothing seeds media_settings row 1.
  await db
    .insertInto("mediaSettings")
    .values({
      id: 1,
      downloadHookCallbackUrl: input.callbackUrl,
      downloadHookAutoConfigure: input.autoConfigure,
      downloadPollActiveHookedSecs: input.activeHookedSecs,
      updatedAt: now,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        downloadHookCallbackUrl: input.callbackUrl,
        downloadHookAutoConfigure: input.autoConfigure,
        downloadPollActiveHookedSecs: input.activeHookedSecs,
        updatedAt: now,
      }),
    )
    .execute();
}

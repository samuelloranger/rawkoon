import { db } from "@rawkoon/api/db/kysely";

export async function hasPendingDownloadForHash(
  hash: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("download_history")
    .select("id")
    .where("torrent_hash", "=", hash)
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export async function stampHookSeen(): Promise<void> {
  // upsert, not update: nothing seeds media_settings row 1, so `update`
  // throws P2025 on a fresh install. See indexerManager/factory.ts:18.
  const downloadHookLastSeenAt = new Date();
  await db
    .insertInto("media_settings")
    .values({
      id: 1,
      download_hook_last_seen_at: downloadHookLastSeenAt,
      updated_at: downloadHookLastSeenAt,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        download_hook_last_seen_at: downloadHookLastSeenAt,
        updated_at: downloadHookLastSeenAt,
      }),
    )
    .execute();
}

export async function readHookSettings() {
  const settings = await db
    .selectFrom("media_settings")
    .select([
      "download_hook_callback_url",
      "download_hook_auto_configure",
      "download_hook_last_seen_at",
      "download_poll_active_hooked_secs",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  return {
    callbackUrl: settings?.download_hook_callback_url ?? null,
    autoConfigure: settings?.download_hook_auto_configure ?? true,
    lastSeenAt: settings?.download_hook_last_seen_at ?? null,
    activeHookedSecs: settings?.download_poll_active_hooked_secs ?? 120,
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
    .insertInto("media_settings")
    .values({
      id: 1,
      download_hook_callback_url: input.callbackUrl,
      download_hook_auto_configure: input.autoConfigure,
      download_poll_active_hooked_secs: input.activeHookedSecs,
      updated_at: now,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        download_hook_callback_url: input.callbackUrl,
        download_hook_auto_configure: input.autoConfigure,
        download_poll_active_hooked_secs: input.activeHookedSecs,
        updated_at: now,
      }),
    )
    .execute();
}

import { db } from "@rawkoon/api/db/client";

export async function hasPendingDownloadForHash(
  hash: string,
): Promise<boolean> {
  const row = await db.orm.public.DownloadHistory.where({
    torrentHash: hash,
    completedAt: null,
    failed: false,
  })
    .select("id")
    .first();
  return row !== null;
}

export async function stampHookSeen(): Promise<void> {
  // upsert, not update: nothing seeds media_settings row 1, so `update`
  // throws P2025 on a fresh install. See indexerManager/factory.ts:18.
  const downloadHookLastSeenAt = new Date();
  await db.orm.public.MediaSettings.upsert({
    create: { id: 1, downloadHookLastSeenAt },
    update: { downloadHookLastSeenAt },
    conflictOn: ["id"],
  });
}

export async function readHookSettings() {
  const settings = await db.orm.public.MediaSettings.whereUnique({ id: 1 })
    .select(
      "downloadHookCallbackUrl",
      "downloadHookAutoConfigure",
      "downloadHookLastSeenAt",
      "downloadPollActiveHookedSecs",
    )
    .first();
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
  const data = {
    downloadHookCallbackUrl: input.callbackUrl,
    downloadHookAutoConfigure: input.autoConfigure,
    downloadPollActiveHookedSecs: input.activeHookedSecs,
  };
  // upsert, not update: nothing seeds media_settings row 1.
  await db.orm.public.MediaSettings.upsert({
    create: { id: 1, ...data },
    update: data,
    conflictOn: ["id"],
  });
}

/**
 * Notification service for creating and enqueuing push notifications
 */

import { getBaseUrl } from "@rawkoon/api/config";
import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow, jsonb } from "@rawkoon/api/db/rows";
import type { JsonObject } from "@rawkoon/api/db/types";
import { nowUtc } from "@rawkoon/api/utils";
import { addJob, QUEUE_NAMES } from "@rawkoon/api/services/queueService";
import { emitUserNotification } from "@rawkoon/api/services/notification/notificationEvents";
import type { NotificationJobData } from "@rawkoon/api/services/jobs/notificationWorker";
import { normalizeNotificationUrl } from "@rawkoon/shared/utils";
import type { NotificationPreferenceKey } from "@rawkoon/shared/types/notificationPreferences";
import {
  getNotificationTarget,
  isNotificationEnabled,
} from "@rawkoon/api/services/notification/notificationPreferences";
import { notificationCopy } from "@rawkoon/api/services/notification/notificationCopy";
import { mergeGroupedMetadata } from "@rawkoon/api/services/notification/groupedNotificationMetadata";
import {
  mergeLifecycleMetadata,
  planLifecycleWrite,
} from "@rawkoon/api/services/notification/notificationLifecycle";

interface NotificationMetadata {
  [key: string]: unknown;
}

export type CreateNotificationOptions = {
  /** Merge into an unread notification of the same type within the window. */
  groupKey?: string;
  /**
   * One notification for one piece of work (a grab): each later stage rewrites
   * the row this key created and moves it back to the top, unread.
   */
  lifecycleKey?: string;
  /** False keeps the notification in the app without sending it to devices. */
  push?: boolean;
  /** With lifecycleKey: only rewrite an existing row, never start one. */
  updateOnly?: boolean;
  preferenceKey?: NotificationPreferenceKey;
  /** Skip the per-user preference lookup when the caller already checked. */
  skipPreferenceCheck?: boolean;
};

const GROUP_WINDOW_MS = 5 * 60 * 1000;

export async function createAndQueueNotification(
  userId: string,
  title: string,
  body: string,
  notificationType: string,
  url?: string,
  metadata?: NotificationMetadata,
  imageUrl?: string,
  options?: CreateNotificationOptions,
): Promise<boolean> {
  try {
    let enabled = true;
    if (!options?.skipPreferenceCheck) {
      const target = await getNotificationTarget(userId);
      enabled =
        !target ||
        isNotificationEnabled(
          target.notificationPreferences,
          notificationType,
          options?.preferenceKey,
        );
    }

    const lifecycleRow = options?.lifecycleKey
      ? await db
          .selectFrom("notifications")
          .selectAll()
          .where("user_id", "=", userId)
          .where(
            sql`notification_metadata #> '{lifecycle_key}'`,
            "=",
            sql`${JSON.stringify(options.lifecycleKey)}::jsonb`,
          )
          .orderBy("id", "desc")
          .limit(1)
          .executeTakeFirst()
      : undefined;
    const plan = planLifecycleWrite({
      hasRow: lifecycleRow != null,
      enabled,
      push: options?.push ?? true,
      updateOnly: options?.updateOnly ?? false,
    });
    if (plan.action === "skip") return false;

    const normalizedUrl = normalizeNotificationUrl(url, getBaseUrl());
    let meta: NotificationMetadata = metadata ? { ...metadata } : {};
    if (options?.lifecycleKey) {
      meta = mergeLifecycleMetadata(
        (lifecycleRow?.notification_metadata ?? {}) as Record<string, unknown>,
        { ...meta, lifecycle_key: options.lifecycleKey },
      );
    }
    if (options?.groupKey && !options.lifecycleKey) {
      meta.group_key = options.groupKey;
    }

    const lifecycleUpdate = lifecycleRow
      ? camelRow(
          await db
            .updateTable("notifications")
            .set({
              title,
              body,
              type: notificationType,
              url: normalizedUrl,
              image_url: imageUrl ?? lifecycleRow.image_url,
              notification_metadata: jsonb(meta as JsonObject),
              read: false,
              read_at: null,
              created_at: nowUtc(),
            })
            .where("id", "=", lifecycleRow.id)
            .returningAll()
            .executeTakeFirstOrThrow(),
        )
      : null;

    const grouped = lifecycleUpdate
      ? null
      : options?.groupKey && !options.lifecycleKey
        ? await tryMergeGroupedNotification({
            userId,
            groupKey: options.groupKey,
            notificationType,
            title,
            body,
            url: normalizedUrl,
            imageUrl,
            metadata: meta,
          })
        : null;

    const notification =
      lifecycleUpdate ??
      grouped ??
      camelRow(
        await db
          .insertInto("notifications")
          .values({
            user_id: userId,
            title,
            body,
            type: notificationType,
            url: normalizedUrl,
            image_url: imageUrl,
            notification_metadata: jsonb(meta as JsonObject),
            read: false,
            created_at: nowUtc(),
          })
          .returningAll()
          .executeTakeFirstOrThrow(),
      );

    console.log(
      `[NotificationService] Created notification ${notification.id} for user ${userId}. Enqueuing push job.`,
    );

    emitUserNotification({
      userId,
      id: notification.id,
      title: notification.title,
      body: notification.body,
      type: notificationType,
      url: normalizedUrl,
      imageUrl,
      metadata: notification.notificationMetadata as
        | Record<string, unknown>
        | undefined,
    });

    if (!plan.push) return true;

    await addJob<NotificationJobData>(
      QUEUE_NAMES.EXPRESS,
      `send-push:${notification.id}`,
      {
        notificationId: notification.id,
        userId,
        title: notification.title,
        body: notification.body,
        notificationType,
        url: normalizedUrl || undefined,
        imageUrl,
        metadata: notification.notificationMetadata as
          | Record<string, unknown>
          | undefined,
      },
    );

    return true;
  } catch (error) {
    console.error(
      `[NotificationService] Error creating/enqueuing notification for user ${userId}:`,
      error,
    );
    return false;
  }
}

async function tryMergeGroupedNotification(opts: {
  userId: string;
  groupKey: string;
  notificationType: string;
  title: string;
  body: string;
  url: string | null;
  imageUrl?: string;
  metadata: NotificationMetadata;
}) {
  const since = new Date(Date.now() - GROUP_WINDOW_MS);
  const recent = await db
    .selectFrom("notifications")
    .selectAll()
    .where("user_id", "=", opts.userId)
    .where("type", "=", opts.notificationType)
    .where("read", "=", false)
    .where("created_at", ">=", since)
    .orderBy("created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!recent?.notification_metadata) return null;

  const meta = recent.notification_metadata as Record<string, unknown>;
  if (meta.group_key !== opts.groupKey) return null;

  const merged = mergeGroupedMetadata(meta, opts.metadata, opts.groupKey);
  const count = merged.group_count;
  const show = typeof merged.show === "string" ? merged.show : "";
  const latestCode =
    typeof merged.latest_code === "string" ? merged.latest_code : "";

  const target = await getNotificationTarget(opts.userId);
  const locale = target?.locale ?? null;

  const mergedTitle =
    count > 1
      ? notificationCopy(locale, "groupedLibraryDownloadedTitle", { count })
      : opts.title;
  const mergedBody =
    count > 1
      ? notificationCopy(locale, "groupedLibraryDownloadedBody", {
          show,
          code: latestCode,
        })
      : opts.body;

  return camelRow(
    await db
      .updateTable("notifications")
      .set({
        title: mergedTitle,
        body: mergedBody,
        url: opts.url,
        image_url: opts.imageUrl ?? recent.image_url,
        notification_metadata: jsonb(merged as JsonObject),
        created_at: nowUtc(),
        read: false,
      })
      .where("id", "=", recent.id)
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

/**
 * Get all users (for sending broadcast notifications)
 */
export async function getAllUsers(): Promise<
  Array<{ id: string; locale: string | null }>
> {
  return db.selectFrom("users").select(["id", "locale"]).execute();
}

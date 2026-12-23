/**
 * Notification service for creating and enqueuing push notifications
 */

import { getBaseUrl } from "@rawkoon/api/config";
import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { param } from "@prisma/orm-postgres/runtime";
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

    // The ORM has no JSON path filter; this is `notification_metadata -> 'lifecycle_key' = <key>`, newest row first.
    const lifecycleRow = options?.lifecycleKey
      ? ((
          await db.query(
            db.raw.sql`
          SELECT id, image_url AS "imageUrl", notification_metadata AS "notificationMetadata"
          FROM notifications
          WHERE user_id = ${userId}
            AND notification_metadata #> '{lifecycle_key}' = ${param(options.lifecycleKey, { codecId: "pg/jsonb@1" })}
          ORDER BY id DESC
          LIMIT 1
        `
              .returnsRow({
                id: db.sql.public.notifications.columns.id,
                imageUrl: db.sql.public.notifications.columns.image_url,
                notificationMetadata:
                  db.sql.public.notifications.columns.notification_metadata,
              })
              .build(),
          )
        )[0] ?? null)
      : null;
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
        (lifecycleRow?.notificationMetadata ?? {}) as Record<string, unknown>,
        { ...meta, lifecycle_key: options.lifecycleKey },
      );
    }
    if (options?.groupKey && !options.lifecycleKey) {
      meta.group_key = options.groupKey;
    }

    const lifecycleUpdate = lifecycleRow
      ? requireRow(
          await db.orm.public.Notification.whereUnique({
            id: lifecycleRow.id,
          }).updateFirst({
            title,
            body,
            type: notificationType,
            url: normalizedUrl,
            imageUrl: imageUrl ?? lifecycleRow.imageUrl,
            notificationMetadata: JSON.parse(JSON.stringify(meta)),
            read: false,
            readAt: null,
            createdAt: new Date(nowUtc()),
          }),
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
      (await db.orm.public.Notification.create({
        userId,
        title,
        body,
        type: notificationType,
        url: normalizedUrl,
        imageUrl,
        notificationMetadata: JSON.parse(JSON.stringify(meta)),
        read: false,
        createdAt: new Date(nowUtc()),
      }));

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
  const recent = await db.orm.public.Notification.where({
    userId: opts.userId,
    type: opts.notificationType,
    read: false,
  })
    .where((r) => r.createdAt.gte(since))
    .orderBy((r) => r.createdAt.desc())
    .first();
  if (!recent?.notificationMetadata) return null;

  const meta = recent.notificationMetadata as Record<string, unknown>;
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

  return requireRow(
    await db.orm.public.Notification.whereUnique({ id: recent.id }).updateFirst(
      {
        title: mergedTitle,
        body: mergedBody,
        url: opts.url,
        imageUrl: opts.imageUrl ?? recent.imageUrl,
        notificationMetadata: JSON.parse(JSON.stringify(merged)),
        createdAt: new Date(nowUtc()),
        read: false,
      },
    ),
  );
}

/**
 * Get all users (for sending broadcast notifications)
 */
export async function getAllUsers(): Promise<
  Array<{ id: string; locale: string | null }>
> {
  return db.orm.public.User.select("id", "locale").all();
}

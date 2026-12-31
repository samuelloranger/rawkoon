import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import type {
  Notification,
  NotificationsResponse,
} from "@rawkoon/shared/types";

type NotificationsData =
  NotificationsResponse | InfiniteData<NotificationsResponse> | undefined;

export type NotificationsSnapshot = Array<[readonly unknown[], unknown]>;

/** Snapshots every cached notification list, then applies `mark` to each. */
export async function markNotificationsOptimistically(
  queryClient: QueryClient,
  mark: (notification: Notification) => Notification,
): Promise<{ previousNotifications: NotificationsSnapshot }> {
  await queryClient.cancelQueries({ queryKey: queryKeys.notifications.all });
  const previousNotifications = queryClient.getQueriesData({
    queryKey: queryKeys.notifications.all,
  });
  queryClient.setQueriesData(
    { queryKey: queryKeys.notifications.all },
    (old: NotificationsData) => {
      if (!old) return old;
      if ("pages" in old) {
        return {
          ...old,
          pages: old.pages.map((page: NotificationsResponse) => ({
            ...page,
            notifications: (page.notifications || []).map(mark),
          })),
        };
      }
      if (Array.isArray(old.notifications)) {
        return {
          ...old,
          notifications: old.notifications.map(mark),
        };
      }
      return old;
    },
  );
  return { previousNotifications };
}

export function restoreNotifications(
  queryClient: QueryClient,
  previous: NotificationsSnapshot | undefined,
): void {
  if (!previous) return;
  for (const [queryKey, data] of previous) {
    queryClient.setQueryData(queryKey, data);
  }
}

export function invalidateNotificationLists(queryClient: QueryClient): void {
  // Refresh only the notification lists (flat + infinite) and the unread
  // count — not devices/channels/vapid, which live under the same prefix.
  queryClient.invalidateQueries({
    queryKey: queryKeys.notifications.unreadCount(),
  });
  queryClient.invalidateQueries({
    queryKey: [...queryKeys.notifications.all, "list"],
  });
  queryClient.invalidateQueries({
    queryKey: [...queryKeys.notifications.all, "infinite"],
  });
}

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { NOTIFICATION_ENDPOINTS } from "@/lib/endpoints";
import {
  invalidateNotificationLists,
  markNotificationsOptimistically,
  restoreNotifications,
} from "@/lib/notifications/notificationReadOptimism";
import type { Notification, ApiResult } from "@rawkoon/shared/types";

export function useMarkAsReadOptimistic() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (notificationId: number) =>
      fetcher<ApiResult<{ message: string }>>(
        NOTIFICATION_ENDPOINTS.MARK_READ(notificationId),
        {
          method: "PUT",
        },
      ),
    onMutate: async (notificationId) => {
      const snapshot = await markNotificationsOptimistically(
        queryClient,
        (n: Notification) =>
          n.id === notificationId
            ? { ...n, read: true, read_at: new Date().toISOString() }
            : n,
      );

      queryClient.setQueryData(
        queryKeys.notifications.unreadCount(),
        (old: { unread_count: number } | undefined) => {
          if (!old) return { unread_count: 0 };
          return { unread_count: Math.max(0, old.unread_count - 1) };
        },
      );

      return snapshot;
    },
    onError: (_err, _notificationId, context) => {
      restoreNotifications(queryClient, context?.previousNotifications);
    },
    onSettled: () => {
      invalidateNotificationLists(queryClient);
    },
  });
}

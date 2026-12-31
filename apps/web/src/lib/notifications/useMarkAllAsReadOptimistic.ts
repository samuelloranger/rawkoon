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

export function useMarkAllAsReadOptimistic() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () =>
      fetcher<ApiResult<{ message: string }>>(
        NOTIFICATION_ENDPOINTS.MARK_ALL_READ,
        {
          method: "PUT",
        },
      ),
    onMutate: async () => {
      const snapshot = await markNotificationsOptimistically(
        queryClient,
        (n: Notification) => ({
          ...n,
          read: true,
          read_at: n.read_at || new Date().toISOString(),
        }),
      );
      queryClient.setQueryData(queryKeys.notifications.unreadCount(), {
        unread_count: 0,
      });
      return snapshot;
    },
    onError: (_err, _variables, context) => {
      restoreNotifications(queryClient, context?.previousNotifications);
    },
    onSettled: () => {
      invalidateNotificationLists(queryClient);
    },
  });
}

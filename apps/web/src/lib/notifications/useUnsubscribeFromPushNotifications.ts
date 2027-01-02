import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { NOTIFICATION_ENDPOINTS } from "@/lib/endpoints";
import type { PushSubscriptionData } from "@/lib/notifications/usePushSubscriptionUtils";

export function useUnsubscribeFromPushNotifications() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subscription?: Pick<PushSubscriptionData, "endpoint">) =>
      fetcher<{ success: boolean; message: string }>(
        NOTIFICATION_ENDPOINTS.UNSUBSCRIBE,
        {
          method: "POST",
          body: { subscription },
        },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.notifications.devices(),
      });
    },
  });
}

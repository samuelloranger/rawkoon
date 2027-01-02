import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { INTEGRATION_ENDPOINTS } from "@/lib/endpoints";
import type { SeerrIntegrationUpdateResponse } from "@rawkoon/shared/types";

export function useUpdateSeerrIntegration() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      website_url: string;
      api_key: string;
      enabled: boolean;
    }) =>
      fetcher<SeerrIntegrationUpdateResponse>(INTEGRATION_ENDPOINTS.SEERR, {
        method: "PUT",
        body: data,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.integrations.seerr(),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.admin.doctor(),
      });
    },
  });
}

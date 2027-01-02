import { useQuery } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { INTEGRATION_ENDPOINTS } from "@/lib/endpoints";
import type { SeerrIntegration } from "@rawkoon/shared/types";

export function useSeerrIntegration() {
  const fetcher = useFetcher();
  return useQuery({
    queryKey: queryKeys.integrations.seerr(),
    queryFn: () =>
      fetcher<{ integration: SeerrIntegration }>(INTEGRATION_ENDPOINTS.SEERR),
    refetchOnMount: "always",
    staleTime: 0,
  });
}

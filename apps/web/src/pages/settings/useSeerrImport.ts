import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { ADMIN_ENDPOINTS } from "@/lib/endpoints";
import type {
  SeerrImportApplyResponse,
  SeerrImportPreviewResponse,
} from "@rawkoon/shared/types";

export function useSeerrPreview() {
  const fetcher = useFetcher();
  return useMutation({
    mutationFn: () =>
      fetcher<SeerrImportPreviewResponse>(ADMIN_ENDPOINTS.SEERR_PREVIEW, {
        method: "POST",
      }),
  });
}

export function useApplySeerrImport() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      fetcher<SeerrImportApplyResponse>(ADMIN_ENDPOINTS.SEERR_IMPORT, {
        method: "POST",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.users() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.requests.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.integrations.all,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.admin.doctor(),
      });
    },
  });
}

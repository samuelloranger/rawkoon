import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import { LIBRARY_ENDPOINTS } from "@/lib/endpoints";

/** Also remove the downloads behind the alert. */
export type DismissRemoval = { deleteFiles: boolean };

type DismissVars = { alertId: number; removal?: DismissRemoval };

export function useDismissLibraryAttentionAlert() {
  const fetcher = useFetcher();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ alertId, removal }: DismissVars) =>
      fetcher<{ success: boolean }>(
        LIBRARY_ENDPOINTS.DISMISS_ATTENTION(alertId),
        {
          method: "PATCH",
          body:
            removal &&
            JSON.stringify({
              remove_download: true,
              delete_files: removal.deleteFiles,
            }),
        },
      ),
    // A removal that fails halfway has still removed some downloads.
    onSettled: (_data, _error, { removal }) => {
      queryClient.invalidateQueries({
        queryKey: removal
          ? queryKeys.library.all
          : queryKeys.library.attention(),
      });
    },
  });
}

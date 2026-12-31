import {
  type DefaultOptions,
  MutationCache,
  QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import i18n from "@/lib/i18n";
import { HttpError } from "@/lib/api/httpClient";
import { queryKeys } from "@/lib/queryKeys";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      silent?: boolean;
    };
  }
}

/**
 * Query defaults, kept here rather than inline in main.tsx so they can be
 * asserted in a test.
 *
 * `refetchOnMount: true` is load-bearing and easy to get wrong. A mutation on a
 * detail page invalidates the list, but `invalidateQueries` only refetches
 * queries that are currently mounted — the list is not, so it is merely marked
 * stale. It refetches when it mounts again on the way back, and ONLY if this is
 * true. With `false` the list stays stale indefinitely and shows deleted items
 * until the user presses refresh.
 *
 * `staleTime` is what keeps that from being expensive: data younger than 30s is
 * still considered fresh, so ordinary back-and-forth navigation does not refetch
 * and does not flash.
 */
export const QUERY_DEFAULTS: DefaultOptions = {
  queries: {
    refetchOnWindowFocus: false,
    // Refetch on mount only when the data is stale. See the note above.
    refetchOnMount: true,
    refetchOnReconnect: false,
    retry: 1,
    // Fresh for 30s, so navigating back and forth does not refetch or flash.
    staleTime: 30 * 1000,
    // Keep unused data for 5 minutes, so back navigation renders instantly.
    gcTime: 5 * 60 * 1000,
  },
};

function createMutationCache(): MutationCache {
  const cache = new MutationCache();
  // Ids of toasts this cache showed, so an unrelated failure with the same text is not mistaken for a caller's toast.
  const ownToastIds = new Set<string | number>();
  // Subscribers hear of a failure after every awaited callback; the cache's onError runs before onSettled.
  cache.subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "error") return;
    const { mutation, action } = event;
    if (mutation.meta?.silent) return;
    // Call-site onError already reports the failure; this covers callers without one.
    if (mutation.options.onError) return;
    const { error } = action;
    const api = error instanceof HttpError ? error.apiError() : undefined;
    const message = api ?? i18n.t("common.requestFailed");
    const liveIds = new Set(toast.getToasts().map((t) => t.id));
    for (const id of ownToastIds) if (!liveIds.has(id)) ownToastIds.delete(id);
    // Toasts already on screen belong to other failures, not this mutation.
    const preexistingIds = liveIds;
    // Deferred so a caller's catch toasts first; the same message is not repeated.
    setTimeout(() => {
      const reportedByCaller = toast
        .getToasts()
        .some(
          (t) =>
            "title" in t &&
            t.title === message &&
            !preexistingIds.has(t.id) &&
            !ownToastIds.has(t.id),
        );
      if (reportedByCaller) return;
      const id = toast.error(message);
      if (id !== undefined) ownToastIds.add(id);
    }, 0);
  });
  return cache;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: QUERY_DEFAULTS,
    mutationCache: createMutationCache(),
  });
}

let queryClientInstance: QueryClient | null = null;

export function setQueryClient(client: QueryClient): void {
  queryClientInstance = client;
}

export function getQueryClient(): QueryClient | null {
  return queryClientInstance;
}

export function invalidateAuthCache(): void {
  if (queryClientInstance) {
    queryClientInstance.invalidateQueries({ queryKey: queryKeys.auth.all });
    queryClientInstance.setQueryData(queryKeys.auth.me, null);
  }
}

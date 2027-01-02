import type {
  QueryClient,
  EnsureQueryDataOptions,
} from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import {
  DASHBOARD_ENDPOINTS,
  DOWNLOADS_ENDPOINTS,
  LIBRARY_ENDPOINTS,
  NOTIFICATION_ENDPOINTS,
} from "@/lib/endpoints";
import type { LibraryListResponse } from "@rawkoon/shared/types";
import { webFetcher } from "@/lib/api/fetcher";
import i18n from "@/lib/i18n";
import { normalizeTitleLanguage } from "@rawkoon/shared/constants";
import { fetchAuthMeUser } from "@/lib/auth/fetchAuthMeUser";
import { LIBRARY_PAGE_SIZE } from "@/features/medias/hooks/useInfiniteLibrary";
import { LIBRARY_DEFAULTS } from "@/pages/medias/_component/useLibraryPageState";

/**
 * The Library page reads an infinite query, so it can't go through the flat
 * ensureQueryData registry below — prefetch its first page explicitly.
 *
 * The route loader always calls this with no search params (see
 * "/library"'s loader), so this must match what LibraryPage requests on a
 * default/unfiltered load — same query key AND same request URL — or the
 * loader prefetch is stored under a key the page never reads, and the page
 * fires its own redundant request on mount.
 */
const libraryDefaultFilters = {
  sortBy: LIBRARY_DEFAULTS.sortBy as string,
  sortDir: LIBRARY_DEFAULTS.sortDir as string,
};

// Built per call: the title language is part of both the key and the URL, and
// it changes when the user switches locale.
const buildLibraryInfinitePrefetchArgs = () => {
  const titleLanguage = normalizeTitleLanguage(i18n.language);
  return {
    queryKey: queryKeys.library.infinite({
      ...libraryDefaultFilters,
      titleLanguage,
    }),
    queryFn: ({ pageParam }: { pageParam: number }) =>
      webFetcher<LibraryListResponse>(
        `${LIBRARY_ENDPOINTS.LIST}?page=${pageParam}&limit=${LIBRARY_PAGE_SIZE}&sort_by=${libraryDefaultFilters.sortBy}&sort_dir=${libraryDefaultFilters.sortDir}&title_language=${titleLanguage}`,
      ),
    initialPageParam: 1,
    getNextPageParam: (
      lastPage: LibraryListResponse,
      allPages: LibraryListResponse[],
    ) => (lastPage.has_more ? allPages.length + 1 : undefined),
  };
};

/**
 * Eager cache fill for `/` (home): every TanStack Query used by the home UI.
 * Runs in the route loader before paint (SPA analogue of a server prefetch / “server action” bootstrap).
 */
async function prefetchHomePageData(queryClient: QueryClient): Promise<void> {
  const standard = [
    {
      queryKey: queryKeys.auth.me,
      queryFn: () => fetchAuthMeUser(webFetcher),
    },
    {
      queryKey: queryKeys.dashboard.upcoming(),
      queryFn: () => webFetcher(DASHBOARD_ENDPOINTS.UPCOMING.LIST),
    },
    {
      queryKey: queryKeys.downloads.speed(),
      queryFn: () => webFetcher(DOWNLOADS_ENDPOINTS.SPEED),
    },
  ];

  await Promise.allSettled([
    ...standard.map((q) =>
      queryClient.ensureQueryData(q as EnsureQueryDataOptions<unknown>),
    ),
    queryClient.prefetchQuery({
      queryKey: queryKeys.dashboard.jellyfinNowPlaying(),
      queryFn: () => webFetcher(DASHBOARD_ENDPOINTS.JELLYFIN.NOW_PLAYING),
    }),
  ]);
}

/** Non-blocking home prefetch (e.g. nav hover). */
function prefetchHomePageDataOptimistic(queryClient: QueryClient): void {
  void queryClient.prefetchQuery({
    queryKey: queryKeys.auth.me,
    queryFn: () => fetchAuthMeUser(webFetcher),
  });
  void queryClient.prefetchQuery({
    queryKey: queryKeys.dashboard.upcoming(),
    queryFn: () => webFetcher(DASHBOARD_ENDPOINTS.UPCOMING.LIST),
  });
  void queryClient.prefetchQuery({
    queryKey: queryKeys.downloads.speed(),
    queryFn: () => webFetcher(DOWNLOADS_ENDPOINTS.SPEED),
  });
  void queryClient.prefetchQuery({
    queryKey: queryKeys.dashboard.jellyfinNowPlaying(),
    queryFn: () => webFetcher(DASHBOARD_ENDPOINTS.JELLYFIN.NOW_PLAYING),
  });
}

/**
 * Query definitions for each route
 * Returns array of {queryKey, queryFn} objects
 */
type RouteQueryDef = {
  queryKey: readonly unknown[];
  queryFn: () => unknown;
};

const routeQueryDefinitions: Record<
  string,
  ((params: Record<string, unknown>) => RouteQueryDef[]) | undefined
> = {
  "/activity/calendar": () => [
    {
      queryKey: queryKeys.dashboard.upcoming(),
      queryFn: () => webFetcher(DASHBOARD_ENDPOINTS.UPCOMING.LIST),
    },
  ],

  // "/library" is prefetched as an infinite query — see prefetchRouteData.

  "/activity": () => [
    {
      queryKey: queryKeys.notifications.unreadCount(),
      queryFn: () => webFetcher(NOTIFICATION_ENDPOINTS.UNREAD_COUNT),
    },
    // Note: notifications list uses useInfiniteQuery which is harder to prefetch
    // with ensureQueryData due to structure mismatch if not careful.
  ],

  "/activity/history": (params) => {
    const service =
      typeof params.service === "string" ? params.service : undefined;
    const type = typeof params.type === "string" ? params.type : undefined;
    return [
      {
        queryKey: queryKeys.dashboard.activityFeed({
          limit: 25,
          service,
          type,
        }),
        queryFn: () => {
          const search = new URLSearchParams({ limit: "25" });
          if (service) search.set("service", service);
          if (type) search.set("type", type);
          return webFetcher(
            `${DASHBOARD_ENDPOINTS.ACTIVITIES_FEED}?${search.toString()}`,
          );
        },
      },
    ];
  },
};

/**
 * Generic helper to prefetch queries for a route using ensureQueryData
 */
async function prefetchQueriesForRoute(
  queryClient: QueryClient,
  routeId: string,
  params: Record<string, unknown> = {},
): Promise<void> {
  const queryDef = routeQueryDefinitions[routeId];
  if (!queryDef) return;

  const queries = queryDef(params);
  await Promise.allSettled(
    queries.map((q) =>
      queryClient.ensureQueryData(q as EnsureQueryDataOptions<unknown>),
    ),
  );
}

/**
 * Prefetch data for a route
 * Used by router loaders - uses ensureQueryData (waits for data)
 */
export async function prefetchRouteData(
  queryClient: QueryClient,
  routeId: string,
  params: Record<string, unknown> = {},
): Promise<void> {
  const normalizedRouteId = routeId === "/dashboard" ? "/" : routeId;
  if (normalizedRouteId === "/") {
    await prefetchHomePageData(queryClient);
    return;
  }
  if (normalizedRouteId === "/library") {
    await queryClient.ensureInfiniteQueryData(
      buildLibraryInfinitePrefetchArgs(),
    );
    return;
  }
  await prefetchQueriesForRoute(queryClient, routeId, params);
}

/**
 * Optimistically prefetch data for a route (fire and forget)
 * Used by hover prefetching - uses prefetchQuery (non-blocking)
 */
export function prefetchRouteDataOptimistic(
  queryClient: QueryClient,
  routeId: string,
  params: Record<string, unknown> = {},
): void {
  const normalizedRouteId = routeId === "/dashboard" ? "/" : routeId;
  if (normalizedRouteId === "/") {
    prefetchHomePageDataOptimistic(queryClient);
    return;
  }

  if (normalizedRouteId === "/library") {
    void queryClient.prefetchInfiniteQuery(buildLibraryInfinitePrefetchArgs());
    return;
  }

  const queryDef = routeQueryDefinitions[normalizedRouteId];
  if (!queryDef) return;

  const queries = queryDef(params);
  queries.forEach((q) => {
    queryClient.prefetchQuery(q as EnsureQueryDataOptions<unknown>);
  });
}

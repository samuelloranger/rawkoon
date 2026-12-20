import { useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Settings2, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { useCurrentUser } from "@/lib/auth/useAuth";
import {
  apiErrorMessage,
  isTmdbNotConfiguredError,
} from "@/lib/api/httpClient";
import { useDiscoverMedias } from "@/features/medias/hooks/useDiscoverMedias";
import { useMediaGenres } from "@/features/medias/hooks/useMediaGenres";
import { useStreamingProviders } from "@/features/medias/hooks/useStreamingProviders";
import {
  DISCOVER_PAGE_SIZE,
  DISCOVER_SORTS,
} from "@/pages/medias/_component/discover/discoverConfig";
import {
  buildDiscoverFilterSignature,
  buildDiscoverGridKey,
} from "@/pages/medias/_component/discover/discoverSignatures";
import { useDiscoverScrollToAnchor } from "@/pages/medias/_component/useDiscoverScrollToAnchor";
import { useDiscoverPageState } from "@/pages/medias/_component/useDiscoverPageState";
import { DiscoverPagination } from "@/pages/medias/_component/discover/DiscoverPagination";
import { DiscoverResultsGrid } from "@/pages/medias/_component/discover/DiscoverResultsGrid";
import { DiscoverToolbar } from "@/pages/medias/_component/discover/DiscoverToolbar";

export function DiscoverPanel() {
  const { t, i18n } = useTranslation("common");
  const lang = i18n.language;

  const search = useSearch({ from: "/find/" });
  const { state, setState } = useDiscoverPageState(search);

  const mediaType = state.type;
  const providerId = state.provider;
  const genreId = state.genre;
  const sortBy = state.sort;
  const page = state.page;
  const originalLanguage = state.lang;
  const hideOwned = state.hide_owned;

  const topRef = useRef<HTMLDivElement>(null);
  const [retryingScope, setRetryingScope] = useState<string | null>(null);

  const filterSignature = buildDiscoverFilterSignature({
    lang,
    mediaType,
    providerId,
    genreId,
    sortBy,
    originalLanguage,
  });
  useDiscoverScrollToAnchor(topRef, filterSignature, page);
  // A retry only applies to the filters it started from, page and hide-owned included.
  const retryScope = `${filterSignature}|${page}|${hideOwned}`;
  const isRetrying = retryingScope === retryScope;

  const { data: me } = useCurrentUser();
  const isAdmin = me?.is_admin === true;
  const {
    data: providersData,
    error: providersError,
    refetch: refetchProviders,
  } = useStreamingProviders(mediaType, lang);
  const {
    data: genresData,
    error: genresError,
    refetch: refetchGenres,
  } = useMediaGenres(mediaType, lang);

  const { data, error, isError, isFetching, isPlaceholderData, refetch } =
    useDiscoverMedias({
      type: mediaType,
      provider_id: providerId,
      genre_id: genreId,
      sort_by: sortBy,
      page,
      language: lang,
      original_language: originalLanguage,
    });

  const visibleSorts = DISCOVER_SORTS.filter((s) => {
    if (mediaType === "tv" && s.movieOnly) return false;
    if (mediaType === "movie" && s.tvOnly) return false;
    return true;
  });

  const providers = providersData?.providers ?? [];
  const genres = genresData?.genres ?? [];
  const region = data?.region ?? providersData?.region ?? null;

  const activeProvider = providers.find((p) => p.id === providerId) ?? null;
  const activeGenre = genres.find((g) => g.id === genreId) ?? null;
  const activeSort = visibleSorts.find((s) => s.value === sortBy) ?? null;

  function switchType(type: "movie" | "tv") {
    let nextSort = sortBy;
    if (
      type === "tv" &&
      (nextSort === "revenue.desc" || nextSort === "primary_release_date.desc")
    )
      nextSort = "popularity.desc";
    if (type === "movie" && nextSort === "first_air_date.desc")
      nextSort = "popularity.desc";
    setState({ type, genre: null, sort: nextSort, page: 1 });
  }

  function setProvider(id: number | null) {
    setState({ provider: id, page: 1 });
  }
  function setGenre(id: number | null) {
    setState({ genre: id, page: 1 });
  }
  function changeSort(value: string) {
    setState({ sort: value, page: 1 });
  }
  function toggleLanguage(code: string) {
    setState({ lang: originalLanguage === code ? null : code, page: 1 });
  }

  // Retry everything that failed so filters recover with the grid.
  function retryDiscover() {
    if (isRetrying || isFetching) return;
    setRetryingScope(retryScope);
    void Promise.allSettled([
      refetch(),
      ...(genresError ? [refetchGenres()] : []),
      ...(providersError ? [refetchProviders()] : []),
    ]).finally(() =>
      setRetryingScope((current) => (current === retryScope ? null : current)),
    );
  }

  const totalPages = data?.total_pages ?? 1;
  const totalResults = data?.total_results;
  const gridKey = buildDiscoverGridKey({
    mediaType,
    providerId,
    genreId,
    sortBy,
    page,
    originalLanguage,
    dataPage: data?.page,
  });
  // A failed discover query must explain itself instead of leaving a blank grid.
  const tmdbNotConfigured =
    isTmdbNotConfiguredError(error) ||
    isTmdbNotConfiguredError(genresError) ||
    isTmdbNotConfiguredError(providersError);
  const hasDiscoverError = isError || tmdbNotConfigured;
  // Keep the alert mounted through a retry: refetching clears the query
  // error while in flight, so isRetrying carries the state until it settles.
  const showDiscoverError = !data && (hasDiscoverError || isRetrying);
  const showSkeletonGrid =
    !data && isFetching && !hasDiscoverError && !isRetrying;
  // Filters the page in view: the API has no "not in library" parameter.
  const items = hideOwned
    ? data?.items.filter((item) => !item.already_exists)
    : data?.items;
  const hasItems = (items?.length ?? 0) > 0;
  const hiddenCount = hideOwned
    ? (data?.items.length ?? 0) - (items?.length ?? 0)
    : 0;
  const allOwnedOnPage =
    hideOwned && !hasItems && (data?.items.length ?? 0) > 0;
  const hasNextPage = page < totalPages;

  return (
    <section className="relative space-y-5">
      <div ref={topRef} />

      <div className="flex items-baseline gap-2.5 px-0.5">
        <h2 className="text-base font-semibold text-neutral-100">
          {t("medias.discover.title")}
        </h2>
        {region && (
          <span className="text-xs text-neutral-400">
            {t("medias.discover.regionHint", { region })}
          </span>
        )}
        {totalResults != null && data != null && (
          <span className="text-xs tabular-nums text-neutral-400">
            {totalResults.toLocaleString()}{" "}
            {hideOwned ? t("find.countInList") : t("medias.discover.titles")}
          </span>
        )}
      </div>

      <div className="min-w-0 space-y-5">
        <DiscoverToolbar
          mediaType={mediaType}
          providerId={providerId}
          genreId={genreId}
          sortBy={sortBy}
          originalLanguage={originalLanguage}
          providers={providers}
          genres={genres}
          visibleSorts={visibleSorts}
          activeProvider={activeProvider}
          activeGenre={activeGenre}
          activeSort={activeSort}
          onMediaTypeChange={switchType}
          onProviderChange={setProvider}
          onGenreChange={setGenre}
          onSortChange={changeSort}
          onLanguageToggle={toggleLanguage}
        />
        <button
          type="button"
          aria-pressed={hideOwned}
          onClick={() => setState({ hide_owned: !hideOwned })}
          className={`focus-ring rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
            hideOwned
              ? "border-primary-500/50 bg-primary-500/10 text-primary-200"
              : "border-neutral-700 bg-neutral-900 text-neutral-300 hover:border-neutral-600"
          }`}
        >
          {t("find.hideOwned")}
        </button>
        {hiddenCount > 0 && (
          <p className="text-xs text-neutral-400">
            {t("find.hiddenOnPage", { count: hiddenCount })}
          </p>
        )}
      </div>

      {showDiscoverError ? (
        <div role="alert" aria-busy={isRetrying || undefined}>
          {tmdbNotConfigured ? (
            <EmptyState
              icon={Settings2}
              title={t("medias.discover.tmdbNotConfiguredTitle")}
              description={t(
                isAdmin
                  ? "medias.discover.tmdbNotConfiguredAdminDescription"
                  : "medias.discover.tmdbNotConfiguredMemberDescription",
              )}
              action={
                isAdmin ? (
                  <Link
                    to="/settings/connections"
                    className="focus-ring inline-block rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-neutral-950 hover:bg-primary-500"
                  >
                    {t("medias.discover.openConnectionsSettings")}
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              icon={TriangleAlert}
              title={t("medias.discover.loadFailedTitle")}
              description={apiErrorMessage(
                error,
                t("medias.discover.loadFailedDescription"),
              )}
              action={
                <button
                  type="button"
                  onClick={retryDiscover}
                  aria-disabled={isRetrying || isFetching}
                  className={`focus-ring rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-neutral-950 hover:bg-primary-500 ${isRetrying || isFetching ? "opacity-50" : ""}`}
                >
                  {t("common.retry")}
                </button>
              }
            />
          )}
        </div>
      ) : (
        <DiscoverResultsGrid
          discoverPageSize={DISCOVER_PAGE_SIZE}
          showSkeletonGrid={showSkeletonGrid}
          hasItems={hasItems}
          gridKey={gridKey}
          isPlaceholderData={isPlaceholderData}
          items={items}
          noResultsLabel={
            allOwnedOnPage
              ? t("find.allOwnedOnPage")
              : t("medias.discover.noResults")
          }
        />
      )}

      {allOwnedOnPage && hasNextPage && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setState({ page: page + 1 })}
            disabled={isFetching}
            className="focus-ring rounded-lg bg-neutral-800 px-4 py-2 text-sm font-medium text-neutral-100 hover:bg-neutral-700 disabled:opacity-50"
          >
            {t("find.nextPage")}
          </button>
        </div>
      )}

      <DiscoverPagination
        page={page}
        totalPages={totalPages}
        isFetching={isFetching}
        onPageChange={(next) => setState({ page: next })}
      />
    </section>
  );
}

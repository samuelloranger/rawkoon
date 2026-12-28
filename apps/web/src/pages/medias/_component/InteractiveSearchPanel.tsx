import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useInteractiveSearchState } from "@/features/medias/hooks/useInteractiveSearchState";
import { useAddToBlocklist } from "@/features/medias/hooks/useBlocklist";
import { useCurrentUser } from "@/lib/auth/useAuth";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";
import { useAiProviderIntegration } from "@/pages/settings/useAiProviderIntegration";
import {
  aiPickQueryKey,
  resolveAiTarget,
  type AiPickInput,
  useAiDismissal,
  useAiPick,
} from "@/pages/medias/_component/useAiPick";
import { AiPickBanner } from "@/pages/medias/_component/AiPickBanner";
import { useFetcher } from "@/lib/api/context";
import { MEDIAS_ENDPOINTS } from "@/lib/endpoints";
import { InteractiveSearchToolbar } from "./InteractiveSearchToolbar";
import { InteractiveSearchStatusStrip } from "./InteractiveSearchStatusStrip";
import { InteractiveSearchResultsList } from "./InteractiveSearchResultsList";
import type { MediaItem } from "@rawkoon/shared/types";
import type { LabeledTitleOption } from "@/lib/utils/interactive-search";

export interface InteractiveSearchPanelProps {
  isActive: boolean;
  media?: MediaItem | null;
  mode?: "arr" | "search";
  /** Native library row id — enables quality scoring on search results */
  libraryMediaId?: number | null;
  /** Prefill search query when opening (e.g. media title) — localized EN/FR (UI) title */
  defaultSearchQuery?: string | null;
  /** Per-language title options for the search-title picker (labels included) */
  titleOptions?: LabeledTitleOption[];
  /** Episode to link the grab to (shows only) */
  episodeId?: number | null;
  /** Season/episode numbers of `episodeId`, so the AI pick can target it */
  episodeTarget?: { season: number; episode: number } | null;
  /** Pre-select a season (number) or complete series ("complete") when opening */
  defaultSeason?: number | "complete" | null;
  /** Named on the pinned best-match card of the release list */
  profileName?: string | null;
  /** Resolution of the file on disk; upgrade mode pins only a higher one */
  currentResolution?: number | null;
  /** When true, grabs are sent with is_upgrade: true */
  isUpgradeMode?: boolean;
  /** Movie is downloading: grabs send replace and stop the running download. */
  replaceRunning?: boolean;
  onDownloadSuccess?: () => void;
}

export function InteractiveSearchPanel(props: InteractiveSearchPanelProps) {
  const state = useInteractiveSearchState(props);

  const { data: aiConfig } = useAiProviderIntegration();
  const aiEnabled =
    Boolean(aiConfig?.integration?.enabled) &&
    aiConfig?.integration?.features?.release_pick_interactive !== false;

  const mediaType =
    props.media?.media_type === "series"
      ? "tv"
      : (props.media?.media_type ?? "movie");

  const aiTarget = resolveAiTarget(props.episodeTarget, state.selectedSeason);

  const aiInput: AiPickInput = {
    // Language fallbacks stay manual picks.
    releases: state.releases.filter((r) => !r.language_fallback),
    mediaTitle: props.media?.title ?? props.defaultSearchQuery ?? "",
    mediaYear: props.media?.year ?? null,
    mediaType: mediaType as "movie" | "tv",
    libraryMediaId: props.libraryMediaId,
    ...aiTarget,
  };

  const aiPick = useAiPick({
    enabled:
      aiEnabled && state.releases.length > 0 && !state.activeQuery.isLoading,
    ...aiInput,
  });

  const { dismissed: aiDismissed, dismiss: dismissAi } = useAiDismissal(
    aiPickQueryKey(aiInput),
  );

  const pickedRelease =
    aiPick.data?.release_key != null
      ? (state.releases.find((r) => r.guid === aiPick.data?.release_key) ??
        null)
      : null;

  const { t } = useTranslation("common");
  const { data: currentUser } = useCurrentUser();
  const addToBlocklist = useAddToBlocklist();
  const [blockingReleaseKey, setBlockingReleaseKey] = useState<string | null>(
    null,
  );
  const [blockedTitles, setBlockedTitles] = useState<Set<string>>(new Set());

  const releaseKeyOf = (release: InteractiveReleaseItem) =>
    `${release.guid}-${release.indexer_id ?? "x"}`;

  const handleBlock = async (release: InteractiveReleaseItem) => {
    const key = releaseKeyOf(release);
    setBlockingReleaseKey(key);
    try {
      await addToBlocklist.mutateAsync({
        release_title: release.title,
        ...(release.indexer ? { indexer: release.indexer } : {}),
        ...(props.libraryMediaId != null
          ? { media_id: props.libraryMediaId }
          : {}),
        ...(props.episodeId != null ? { episode_id: props.episodeId } : {}),
      });
      setBlockedTitles((prev) =>
        new Set(prev).add(release.title.trim().toLowerCase()),
      );
      toast.success(t("medias.interactive.blockSuccess"));
    } catch (err: unknown) {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as Error).message)
          : t("medias.interactive.blockFailed");
      toast.error(msg);
    } finally {
      setBlockingReleaseKey(null);
    }
  };

  // Pre-warm the LLM as soon as the panel opens so the model is already loaded
  // by the time search results arrive (~1-3s later).
  const fetcher = useFetcher();
  const warmedRef = useRef(false);
  useEffect(() => {
    if (!aiEnabled || warmedRef.current) return;
    warmedRef.current = true;
    void fetcher(MEDIAS_ENDPOINTS.INTERACTIVE_SEARCH_AI_WARM).catch(() => {});
  }, [aiEnabled, fetcher]);

  if (!state.canRenderBody) return null;

  return (
    <div className="flex flex-col">
      <InteractiveSearchToolbar
        filterQuery={state.filterQuery}
        hideRejected={state.hideRejected}
        sortBy={state.sortBy}
        sortDir={state.sortDir}
        includedTrackers={state.includedTrackers}
        excludedTrackers={state.excludedTrackers}
        includedLanguages={state.includedLanguages}
        selectedSeason={state.selectedSeason}
        showPacksOnly={state.showPacksOnly}
        setFilters={state.setFilters}
        isShow={state.isShow}
        availableSeasons={state.availableSeasons}
        trackerOptions={state.trackerOptions}
        languageOptions={state.languageOptions}
        visibleCount={state.visibleCount}
        totalReleases={state.totalReleases}
        isFetching={state.activeQuery.isFetching}
        needsSearchQuery={state.needsSearchQuery}
        searchInputRef={state.searchInputRef}
        onRefetch={() => void state.activeQuery.refetch()}
        onResetFilters={state.resetFilters}
        onIncludedTrackersChange={state.handleIncludedTrackersChange}
        onExcludedTrackersChange={state.handleExcludedTrackersChange}
      />

      <div className="pt-3">
        <InteractiveSearchStatusStrip
          indexerWarnings={state.indexerWarnings}
          dismissed={state.indexerWarningsDismissed}
          onDismiss={() => state.setIndexerWarningsDismissed(true)}
          hiddenCount={state.hiddenCount}
          hasViewOverrides={state.hasViewOverrides}
          onResetView={state.resetView}
          visibleCount={state.visibleCount}
          totalReleases={state.totalReleases}
          isSearchMode={state.isSearchMode}
          searchApiQuery={state.searchApiQuery}
          canSelectTitle={state.canSelectTitle}
          titleOptions={state.titleOptions}
          selectedTitleQuery={state.selectedTitleQuery}
          onSelectTitle={state.selectSearchTitle}
        />

        {!aiDismissed && aiEnabled && (
          <AiPickBanner
            isLoading={aiPick.isLoading}
            isError={aiPick.isError}
            release={pickedRelease}
            reasoning={aiPick.data?.reasoning ?? null}
            grabBusy={state.grabBusy}
            onGrab={state.downloadRelease}
            onRetry={() => void aiPick.refetch()}
            onDismiss={() => dismissAi()}
          />
        )}

        <InteractiveSearchResultsList
          releases={state.releases}
          isLoading={state.activeQuery.isLoading}
          needsSearchQuery={state.needsSearchQuery}
          errorMessage={state.errorMessage}
          grabBusy={state.grabBusy}
          pendingReleaseKey={state.pendingReleaseKey}
          grabbedTitles={state.grabbedTitles}
          onDownload={state.downloadRelease}
          onBlock={
            currentUser?.is_admin ? (r) => void handleBlock(r) : undefined
          }
          blockingReleaseKey={blockingReleaseKey}
          blockedTitles={blockedTitles}
          onRefetch={() => void state.activeQuery.refetch()}
          totalReleases={state.totalReleases}
          isError={state.activeQuery.isError}
          onResetView={state.resetView}
          languageFallbackSummary={state.languageFallbackSummary}
          profileName={props.profileName ?? null}
          serverOrder={state.activeQuery.data?.releases}
          isUpgradeMode={props.isUpgradeMode}
          replaceRunning={props.replaceRunning}
          currentResolution={props.currentResolution ?? null}
          searchQuery={state.selectedTitleQuery || state.searchApiQuery}
          aiPickKey={
            !aiDismissed && aiEnabled
              ? (aiPick.data?.release_key ?? null)
              : null
          }
        />
      </div>
    </div>
  );
}

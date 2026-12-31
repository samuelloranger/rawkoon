import type {
  TmdbMediaDetailsResponse,
  TmdbCreditsResponse,
  TmdbTrailerResponse,
  TmdbWatchProvidersResponse,
} from "@rawkoon/shared/types";
import { MediaDetailInfoSections } from "./MediaDetailInfoSections";
import {
  MediaCastSection,
  MediaWhereToWatchSection,
} from "./MediaDetailTabParts";

type Props = {
  item: { title: string; tmdb_id: number; type: "movie" | "show" };
  detailsData: TmdbMediaDetailsResponse | null;
  creditsData: TmdbCreditsResponse | null;
  trailerData: TmdbTrailerResponse | null;
  providers: TmdbWatchProvidersResponse | null;
  mediaType: "movie" | "tv";
  isPending: boolean;
};

export function LibraryItemInfoTab({
  item,
  detailsData,
  creditsData,
  trailerData,
  providers,
  mediaType,
  isPending,
}: Props) {
  if (isPending && !detailsData) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-neutral-700 border-t-primary-400" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Trailer embed */}
      {trailerData?.key && (
        <div
          className="relative w-full overflow-hidden rounded-xl bg-black"
          style={{ aspectRatio: "16/9" }}
        >
          <iframe
            src={`https://www.youtube.com/embed/${trailerData.key}?rel=0`}
            title={trailerData.name ?? "Trailer"}
            allow="encrypted-media; fullscreen"
            allowFullScreen
            className="absolute inset-0 h-full w-full"
          />
        </div>
      )}

      {/* Cast */}
      <MediaCastSection cast={creditsData?.cast} />

      {/* Where to watch */}
      <MediaWhereToWatchSection providers={providers} />

      {detailsData && (
        <MediaDetailInfoSections
          details={detailsData}
          displayTitle={item.title}
          mediaType={mediaType}
          tmdbId={item.tmdb_id}
        />
      )}
    </div>
  );
}

import type { LanguageFallbackSummary } from "@rawkoon/shared/types";
import type { GrabRefusal } from "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab";

export type SearchGrab = {
  grabbed: true;
  releaseTitle: string;
  aiPicked?: boolean;
  /** Quality facts of the release that was grabbed, for the live search result. */
  release?: {
    title: string;
    resolution: number | null;
    source: string | null;
    sizeBytes: number | null;
  };
};

export type SearchMiss = {
  grabbed: false;
  reason: string;
  delayed?: true;
  /** Set when the grab was refused up front; callers branch on it, not on the reason. */
  refusal?: GrabRefusal;
  /** When a held grab is released by its delay. */
  delayUntil?: Date;
  /** Key of the held target, for grabbing it early. */
  delayTargetKey?: string;
  /** Set when only other versions of the preferred language were found. */
  languageFallback?: LanguageFallbackSummary;
};

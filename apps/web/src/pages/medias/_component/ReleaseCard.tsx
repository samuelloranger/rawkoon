import { useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  Download,
  Gauge,
  MoreHorizontal,
  Sparkles,
  Trophy,
} from "lucide-react";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";
import { formatBytes } from "@/lib/utils/format";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  bestMatchReasons,
  type BestMatchReason,
} from "@/features/medias/lib/bestMatch";
import {
  formatAudioSpec,
  formatEpisodeTag,
  formatLanguageLabel,
  formatQualityPrimary,
  formatQualitySecondary,
  getReleaseAlias,
  type ReleaseHintKind,
} from "@/features/medias/lib/releaseDisplay";
import { codeKey, REJECTION_CODE_KEYS } from "@/lib/i18n/scoringCodes";
import { ScoreBreakdownPanel } from "@/pages/medias/_component/ScoreBreakdownPanel";
import type { Translate } from "@/lib/i18n/types";

/** Insert <wbr> after dots/hyphens so long release titles wrap naturally without overflow. */
function BreakableTitle({ text }: { text: string }) {
  const parts = text.split(".");
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && "."}
          {i > 0 && <wbr />}
          {part}
        </span>
      ))}
    </>
  );
}

export function ReleaseCard({
  release,
  onDownload,
  onBlock,
  isDownloading,
  isBusy,
  isBlocking = false,
  blocked = false,
  alreadyGrabbed = false,
  isAiPick = false,
  replaceRunning = false,
  variant = "row",
  profileName = null,
  searchQuery = null,
  hintKind = null,
  t,
}: {
  release: InteractiveReleaseItem;
  onDownload: () => void;
  onBlock?: () => void;
  isDownloading: boolean;
  isBusy: boolean;
  isBlocking?: boolean;
  blocked?: boolean;
  alreadyGrabbed?: boolean;
  isAiPick?: boolean;
  /** A download is running: grabbing this release replaces it, after a confirm tap. */
  replaceRunning?: boolean;
  /** "best" pins the release a profile search would pick, with the reasons it won. */
  variant?: "row" | "best";
  profileName?: string | null;
  searchQuery?: string | null;
  hintKind?: ReleaseHintKind | null;
  t: Translate;
}) {
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Replace rides the library grab, which needs a download URL; a token-only release can't.
  const replaceUnavailable = replaceRunning && !release.download_url;
  const grabDisabled =
    isBusy ||
    replaceUnavailable ||
    (!release.download_url && !release.download_token);
  // A language fallback is rejected for grabbing automatically, but offered here.
  const showRejected = release.rejected && !release.language_fallback;
  const isBest = variant === "best";
  const canShowBreakdown =
    !release.rejected &&
    release.score_breakdown != null &&
    !release.score_breakdown.rejected;
  const profile = profileName ?? t("medias.interactive.profileFallback");
  const reasons = isBest ? bestMatchReasons(release) : [];

  const episode = formatEpisodeTag(release);
  const episodeLabel =
    episode.kind === "complete"
      ? t("medias.interactive.card.completeSeries")
      : episode.kind === "seasonPack"
        ? episode.label
          ? t("medias.interactive.card.seasonPack", { season: episode.label })
          : t("medias.interactive.card.seasonPackGeneric")
        : episode.label;

  const qualityPrimary = formatQualityPrimary(release);
  const qualitySecondary = formatQualitySecondary(release);
  const languageLabel = formatLanguageLabel(release);
  const audioSpec = formatAudioSpec(release);
  const alias = getReleaseAlias(release, searchQuery);

  const headlineParts = [episodeLabel, qualityPrimary].filter(Boolean);
  const cleanTitle = release.parsed_structure?.title?.trim();
  const headline =
    alias ??
    (headlineParts.length > 0
      ? headlineParts.join(" · ")
      : cleanTitle && cleanTitle !== release.title
        ? cleanTitle
        : null);

  const sharingSub = [release.indexer, release.parsed_quality?.group]
    .filter(Boolean)
    .join(" · ");
  const hasSeeders = (release.seeders ?? 0) > 0;
  const sizeSub = release.freeleech
    ? t("medias.interactive.card.freeleech")
    : release.age != null
      ? t("medias.interactive.age", { age: release.age })
      : t("medias.interactive.card.standardRatio");
  const fallbackNote = release.language_fallback
    ? t("medias.interactive.card.otherVersion")
    : null;

  const showBadge =
    (isAiPick && !isBest) ||
    (!isBest && !isAiPick && (hintKind != null || fallbackNote != null));
  const showHeader = isBest || headline != null || showBadge;

  return (
    <div
      className={`rounded-2xl border p-3.5 transition-colors ${
        isBest
          ? "border-primary-400/45 bg-neutral-800 shadow-[inset_3px_0_0_#e6d8bf]"
          : showRejected
            ? "border-[#df9b91]/35 bg-neutral-800/80"
            : "border-neutral-700/70 bg-neutral-800 hover:border-neutral-600"
      }`}
    >
      {/* Header row: parsed identity + single quiet decision badge */}
      {showHeader && (
        <div className="mb-2.5 flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            {isBest ? (
              <p className="flex items-center gap-1.5 text-sm font-semibold leading-snug text-neutral-50">
                <Trophy
                  size={13}
                  className="shrink-0 text-primary-400"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {profileName
                    ? t(
                        isAiPick
                          ? "medias.interactive.bestMatch.titleAi"
                          : "medias.interactive.bestMatch.title",
                        { profile: profileName },
                      )
                    : t(
                        isAiPick
                          ? "medias.interactive.bestMatch.titleAiNoProfile"
                          : "medias.interactive.bestMatch.titleNoProfile",
                      )}
                </span>
              </p>
            ) : headline ? (
              <p className="truncate text-sm font-semibold leading-snug text-neutral-50">
                {headline}
              </p>
            ) : null}
            {isBest && reasons.length > 0 && (
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                {reasons.map((reason) => (
                  <li
                    key={reason.key}
                    className="flex items-center gap-1 text-xs text-neutral-400"
                  >
                    <Check
                      size={11}
                      className="shrink-0 text-primary-400"
                      aria-hidden="true"
                    />
                    {reasonText(reason, t)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isAiPick && !isBest && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-primary-400/15 px-2 py-0.5 text-[11px] font-semibold text-primary-400">
                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                AI Pick
              </span>
            )}
            {!isBest && !isAiPick && hintKind === "smallest" && (
              <span className="inline-flex shrink-0 whitespace-nowrap rounded-md bg-[#a8bba0]/15 px-2 py-0.5 text-[11px] font-semibold text-[#a8bba0]">
                {t("medias.interactive.card.hintSmallest")}
              </span>
            )}
            {!isBest && !isAiPick && hintKind === "mostSeeders" && (
              <span className="inline-flex shrink-0 whitespace-nowrap rounded-md bg-[#a8bba0]/15 px-2 py-0.5 text-[11px] font-semibold text-[#a8bba0]">
                {t("medias.interactive.card.hintMostSeeders")}
              </span>
            )}
            {!isBest && !isAiPick && !hintKind && fallbackNote && (
              <span className="inline-flex shrink-0 whitespace-nowrap rounded-md bg-primary-600/15 px-2 py-0.5 text-[11px] font-medium text-primary-400">
                {fallbackNote}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Aligned 2×2 (mobile) / 4-col (desktop) comparison grid */}
      <dl className="grid grid-cols-2 gap-x-3.5 gap-y-2.5 border-y border-neutral-700/60 py-2.5 sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-[11px] text-neutral-400">
            {t("medias.interactive.card.quality")}
          </dt>
          <dd className="truncate text-[13px] font-semibold leading-tight text-neutral-50">
            {qualityPrimary ?? t("medias.interactive.card.unspecified")}
          </dd>
          {qualitySecondary && (
            <dd className="truncate text-[11.5px] leading-snug text-neutral-400">
              {qualitySecondary}
            </dd>
          )}
        </div>

        <div className="min-w-0">
          <dt className="text-[11px] text-neutral-400">
            {t("medias.interactive.card.audio")}
          </dt>
          <dd className="truncate text-[13px] font-semibold leading-tight text-neutral-50">
            {languageLabel ?? t("medias.interactive.card.unspecified")}
          </dd>
          <dd className="truncate text-[11.5px] leading-snug text-neutral-400">
            {audioSpec ?? t("medias.interactive.card.unspecified")}
          </dd>
        </div>

        <div className="min-w-0">
          <dt className="text-[11px] text-neutral-400">
            {t("medias.interactive.card.size")}
          </dt>
          <dd className="truncate text-[13px] font-semibold leading-tight tabular-nums text-neutral-50">
            {release.size_bytes != null
              ? formatBytes(release.size_bytes)
              : t("medias.interactive.card.unspecified")}
          </dd>
          <dd
            className={`truncate text-[11.5px] leading-snug ${
              release.freeleech
                ? "font-medium text-[#a8bba0]"
                : "text-neutral-400"
            }`}
          >
            {sizeSub}
          </dd>
        </div>

        <div className="min-w-0">
          <dt className="text-[11px] text-neutral-400">
            {t("medias.interactive.card.sharing")}
          </dt>
          <dd
            className={`flex items-center gap-0.5 truncate text-[13px] font-semibold leading-tight tabular-nums ${
              hasSeeders ? "text-[#a8bba0]" : "text-neutral-400"
            }`}
          >
            <ArrowUp size={11} strokeWidth={2.5} aria-hidden="true" />
            <span>{release.seeders ?? "-"}</span>
            {release.leechers != null && (
              <span className="font-normal text-neutral-400">
                /{release.leechers}
              </span>
            )}
          </dd>
          <dd className="truncate text-[11.5px] leading-snug text-neutral-400">
            {sharingSub || t("medias.interactive.card.unspecified")}
          </dd>
        </div>
      </dl>

      {/* Full raw release title — smaller, muted, never truncated */}
      <p className="mt-2.5 break-words font-mono text-[10.5px] leading-relaxed text-[#b0a695]">
        {release.info_url ? (
          <a
            href={release.info_url}
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-primary-400"
          >
            <BreakableTitle text={release.title} />
            <ArrowUpRight
              size={11}
              className="ml-1 inline-block align-[-1px] opacity-70"
              aria-hidden="true"
            />
          </a>
        ) : (
          <BreakableTitle text={release.title} />
        )}
      </p>

      {showRejected &&
        release.quality_rejection_reasons != null &&
        release.quality_rejection_reasons.length > 0 && (
          <div className="mt-2 rounded-lg bg-[#df9b91]/10 px-2.5 py-1.5 text-xs text-[#df9b91]">
            {release.quality_rejection_reasons.map((code) => (
              <p key={code}>
                {t(codeKey(REJECTION_CODE_KEYS, code), { profile })}
              </p>
            ))}
          </div>
        )}

      {showBreakdown && release.score_breakdown && canShowBreakdown && (
        <ScoreBreakdownPanel breakdown={release.score_breakdown} />
      )}

      {/* Footer actions */}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {(onBlock || canShowBreakdown) && (
            <Popover open={menuOpen} onOpenChange={setMenuOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("medias.interactive.moreActions")}
                  style={{ touchAction: "manipulation" }}
                  className="h-8 w-8 rounded-full border border-neutral-700/80 px-0 text-neutral-400 hover:bg-neutral-700/50 hover:text-neutral-50"
                >
                  <MoreHorizontal size={15} />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-52 p-1">
                {canShowBreakdown && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowBreakdown((v) => !v);
                      setMenuOpen(false);
                    }}
                    className="focus-ring flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm text-neutral-100 hover:bg-neutral-700"
                  >
                    <Gauge size={13} aria-hidden="true" />
                    {t("customFormats.scoreBreakdown")}
                  </button>
                )}
                {onBlock && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onBlock();
                    }}
                    disabled={isBlocking || blocked}
                    title={t("medias.interactive.blockTitle")}
                    className="focus-ring flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm text-neutral-100 hover:bg-neutral-700 disabled:opacity-50"
                  >
                    <Ban size={13} aria-hidden="true" />
                    {blocked
                      ? t("medias.interactive.blocked")
                      : t("medias.interactive.block")}
                  </button>
                )}
              </PopoverContent>
            </Popover>
          )}
          {release.quality_score != null && (
            <button
              type="button"
              disabled={!canShowBreakdown}
              onClick={() => setShowBreakdown((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium tabular-nums text-neutral-300 transition-colors hover:bg-neutral-700/50 hover:text-neutral-50 disabled:pointer-events-none"
            >
              {t("medias.interactive.card.scorePts", {
                score: release.quality_score,
              })}
              {canShowBreakdown && (
                <ChevronDown
                  size={12}
                  className={`transition-transform ${showBreakdown ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
              )}
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {replaceUnavailable && (
            <p className="hidden text-xs text-neutral-400 sm:block">
              {t("medias.interactive.replaceUnavailable")}
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant={isBest ? "default" : "secondary"}
            onClick={() => {
              if (replaceRunning && !confirmingReplace) {
                setConfirmingReplace(true);
                return;
              }
              setConfirmingReplace(false);
              onDownload();
            }}
            onBlur={() => setConfirmingReplace(false)}
            disabled={grabDisabled}
            title={
              replaceUnavailable
                ? t("medias.interactive.replaceUnavailable")
                : undefined
            }
            style={{ touchAction: "manipulation" }}
            className={`shrink-0 gap-1.5 whitespace-nowrap rounded-full px-3.5 ${
              isBest
                ? ""
                : "border border-neutral-600/80 bg-[#171714] text-neutral-50 hover:bg-neutral-700"
            }`}
          >
            <Download size={12} strokeWidth={2.25} />
            {isDownloading
              ? t("medias.interactive.downloading")
              : replaceRunning
                ? t(
                    confirmingReplace
                      ? "medias.interactive.replaceConfirm"
                      : "medias.interactive.replace",
                  )
                : alreadyGrabbed
                  ? t("medias.interactive.redownload")
                  : t("medias.interactive.download")}
          </Button>
        </div>
      </div>

      {replaceUnavailable && (
        <p className="mt-1.5 text-right text-xs text-neutral-400 sm:hidden">
          {t("medias.interactive.replaceUnavailable")}
        </p>
      )}
    </div>
  );
}

function reasonText(reason: BestMatchReason, t: Translate): string {
  switch (reason.key) {
    case "quality":
      return t("medias.interactive.bestMatch.reasonQuality", {
        quality: reason.quality,
      });
    case "language":
      return reason.languages
        ? t("medias.interactive.bestMatch.reasonLanguage", {
            languages: reason.languages,
          })
        : t("medias.interactive.bestMatch.reasonLanguageAny");
    case "tracker":
      return t("medias.interactive.bestMatch.reasonTracker", {
        indexer: reason.indexer,
      });
    case "seeders":
      return t("medias.interactive.bestMatch.reasonSeeders", {
        count: reason.count,
      });
    case "size":
      return t("medias.interactive.bestMatch.reasonSize", {
        size: formatBytes(reason.size),
      });
  }
}

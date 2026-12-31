import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles, AlertTriangle, RefreshCcw, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";

interface AiPickBannerProps {
  isLoading: boolean;
  isError: boolean;
  release: InteractiveReleaseItem | null;
  reasoning: string | null;
  grabBusy: boolean;
  onGrab: (release: InteractiveReleaseItem) => void;
  onRetry: () => void;
  onDismiss: () => void;
}

export function AiPickBanner({
  isLoading,
  isError,
  release,
  reasoning,
  grabBusy,
  onGrab,
  onRetry,
  onDismiss,
}: AiPickBannerProps) {
  const { t } = useTranslation("common");
  const [grabbed, setGrabbed] = useState(false);

  if (!isLoading && !isError && !release) return null;

  const handleGrab = (r: InteractiveReleaseItem) => {
    onGrab(r);
    setGrabbed(true);
    setTimeout(() => onDismiss(), 1800);
  };

  return (
    <div
      className={cn(
        "mb-3 rounded-xl border px-4 py-3 text-sm",
        isError
          ? "border-red-800/40 bg-red-950/20"
          : "border-primary-500/30 bg-primary-500/[0.06]",
      )}
    >
      {isLoading && (
        <div className="flex items-center gap-2 text-primary-300">
          <Sparkles className="h-3.5 w-3.5 shrink-0 animate-pulse" />
          <span className="text-xs animate-pulse text-neutral-400">
            AI is picking the best release…
          </span>
        </div>
      )}

      {isError && (
        <div className="flex items-center justify-between gap-2 text-red-400">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="text-xs">Could not get a response from AI</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={onRetry}
          >
            <RefreshCcw className="h-3 w-3" />
            Retry
          </Button>
        </div>
      )}

      {!isLoading && !isError && release && (
        <>
          {grabbed ? (
            <div className="flex items-center gap-2 text-green-400">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-medium">Grabbed!</span>
            </div>
          ) : (
            <div className="flex min-w-0 items-start gap-2">
              <Sparkles className="mt-px h-3.5 w-3.5 shrink-0 text-primary-400" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-semibold text-primary-300">
                  AI Pick
                </p>
                <p className="break-words text-xs leading-snug text-neutral-300">
                  {release.title}
                </p>
                {reasoning && (
                  <p className="text-xs italic leading-snug text-neutral-400">
                    {reasoning}
                  </p>
                )}
                <div className="flex items-center justify-end gap-1.5 pt-1">
                  <Button
                    size="sm"
                    className="h-7 gap-1 bg-primary-500 text-xs text-neutral-950 hover:bg-primary-400"
                    disabled={grabBusy}
                    onClick={() => handleGrab(release)}
                  >
                    <Sparkles className="h-3 w-3" />
                    Grab
                  </Button>
                  <button
                    type="button"
                    onClick={onDismiss}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-200"
                    aria-label={t("a11y.dismiss")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

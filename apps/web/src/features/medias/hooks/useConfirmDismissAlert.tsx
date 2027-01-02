import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { LibraryAttentionKind } from "@rawkoon/shared/types";
import { useConfirm } from "@/components/confirm/ConfirmContext";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  useDismissLibraryAttentionAlert,
  type DismissRemoval,
} from "./useDismissLibraryAttentionAlert";

type DismissableAlert = {
  id: number;
  kind: LibraryAttentionKind;
  downloadHistoryId: number | null;
  /** Movie or show, with its season or episode. */
  label: string;
};

/** Kinds with a download to remove, and whether removal starts ticked. */
const REMOVE_BY_DEFAULT: Partial<Record<LibraryAttentionKind, boolean>> = {
  download_failed: true,
  download_stuck: true,
  // The download finished, so its files may be fine and only need another import.
  post_process_error: false,
};

function DismissOptions({
  label,
  initiallyRemove,
  onChange,
}: {
  label: string;
  initiallyRemove: boolean;
  onChange: (removal: DismissRemoval | undefined) => void;
}) {
  const { t } = useTranslation("common");
  const [remove, setRemove] = useState(initiallyRemove);
  const [deleteFiles, setDeleteFiles] = useState(initiallyRemove);

  const update = (nextRemove: boolean, nextDeleteFiles: boolean) => {
    setRemove(nextRemove);
    setDeleteFiles(nextDeleteFiles);
    onChange(nextRemove ? { deleteFiles: nextDeleteFiles } : undefined);
  };

  return (
    <div className="space-y-3">
      <p className="break-words font-medium text-neutral-100">{label}</p>
      <label className="flex items-center gap-2 text-sm text-neutral-300">
        <Checkbox
          className="shrink-0"
          checked={remove}
          onChange={(e) => update(e.target.checked, deleteFiles)}
        />
        {t("dashboard.libraryAttention.removeFailedDownload")}
      </label>
      <label
        className={cn(
          "flex items-center gap-2 text-sm text-neutral-300",
          !remove && "opacity-50",
        )}
      >
        <Checkbox
          className="shrink-0"
          disabled={!remove}
          checked={remove && deleteFiles}
          onChange={(e) => update(remove, e.target.checked)}
        />
        {t("library.management.removeDownloadFiles")}
      </label>
      {!remove && <p>{t("dashboard.libraryAttention.dismissReturns")}</p>}
    </div>
  );
}

/** Dismisses an alert, asking first what to do with the download behind it, if it has one. */
export function useConfirmDismissAlert() {
  const { t } = useTranslation("common");
  const { confirm } = useConfirm();
  const dismiss = useDismissLibraryAttentionAlert();
  const removalRef = useRef<DismissRemoval | undefined>(undefined);

  const run = async (alertId: number, removal?: DismissRemoval) => {
    try {
      await dismiss.mutateAsync({ alertId, removal });
      toast.success(t("dashboard.libraryAttention.toastDismissOk"));
    } catch (error) {
      toast.error(
        t(
          removal
            ? "dashboard.libraryAttention.toastRemoveFail"
            : "dashboard.libraryAttention.toastDismissFail",
        ),
      );
      throw error;
    }
  };

  const dismissAlert = (alert: DismissableAlert) => {
    const initiallyRemove = REMOVE_BY_DEFAULT[alert.kind];
    if (initiallyRemove === undefined || alert.downloadHistoryId == null) {
      void run(alert.id).catch(() => {});
      return;
    }
    removalRef.current = initiallyRemove ? { deleteFiles: true } : undefined;
    confirm({
      title: t("dashboard.libraryAttention.dismissTitle"),
      description: (
        <DismissOptions
          label={alert.label}
          initiallyRemove={initiallyRemove}
          onChange={(removal) => {
            removalRef.current = removal;
          }}
        />
      ),
      confirmLabel: t("dashboard.libraryAttention.dismiss"),
      onConfirm: () => run(alert.id, removalRef.current),
    });
  };

  return {
    dismissAlert,
    dismissingId: dismiss.isPending ? dismiss.variables.alertId : null,
  };
}

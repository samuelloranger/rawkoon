import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  DatabaseBackup as DatabaseBackupIcon,
  Download,
  Loader2,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import type { DatabaseBackup } from "@rawkoon/shared/types";
import { formatDateTime, formatFileSize } from "@rawkoon/shared/utils";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/LoadingState";
import { useConfirm } from "@/components/confirm/ConfirmContext";
import { useCurrentUser } from "@/lib/auth/useAuth";
import { ADMIN_ENDPOINTS } from "@/lib/endpoints";
import { apiErrorMessage } from "@/lib/api/httpClient";
import {
  useCancelDatabaseRestore,
  useCreateDatabaseBackup,
  useDatabaseBackups,
  useScheduleDatabaseRestore,
} from "@/pages/settings/useDatabaseBackups";

async function downloadBackupFile(name: string): Promise<void> {
  const res = await fetch(ADMIN_ENDPOINTS.DOWNLOAD_DATABASE_BACKUP(name), {
    credentials: "include",
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string" ? body.error : `HTTP ${res.status}`,
    );
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function DatabaseBackupsTab() {
  const { t, i18n } = useTranslation("common");
  const { confirm } = useConfirm();
  const { data: currentUser } = useCurrentUser();
  const { data, isLoading, error } = useDatabaseBackups();
  const createBackup = useCreateDatabaseBackup();
  const scheduleRestore = useScheduleDatabaseRestore();
  const cancelRestore = useCancelDatabaseRestore();
  const [downloading, setDownloading] = useState<string | null>(null);

  if (!currentUser?.is_admin) return null;

  const backups = data?.backups ?? [];
  const pendingRestore = data?.pending_restore ?? null;

  const handleCreate = async () => {
    try {
      await createBackup.mutateAsync();
      toast.success(t("settings.backups.createSuccess"));
    } catch (err) {
      toast.error(apiErrorMessage(err, t("settings.backups.createError")));
    }
  };

  const handleDownload = async (name: string) => {
    setDownloading(name);
    try {
      await downloadBackupFile(name);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t("settings.backups.downloadError"),
      );
    } finally {
      setDownloading(null);
    }
  };

  const handleRestore = (backup: DatabaseBackup) => {
    confirm({
      variant: "destructive",
      title: t("settings.backups.restoreTitle", { name: backup.name }),
      description: t("settings.backups.restoreConfirm", { name: backup.name }),
      confirmLabel: t("settings.backups.restore"),
      onConfirm: async () => {
        try {
          await scheduleRestore.mutateAsync(backup.name);
          toast.success(t("settings.backups.restoreScheduled"));
        } catch (err) {
          toast.error(apiErrorMessage(err, t("settings.backups.restoreError")));
        }
      },
    });
  };

  const handleCancelRestore = async () => {
    try {
      await cancelRestore.mutateAsync();
      toast.success(t("settings.backups.cancelRestoreSuccess"));
    } catch (err) {
      toast.error(
        apiErrorMessage(err, t("settings.backups.cancelRestoreError")),
      );
    }
  };

  return (
    <div
      className="animate-in fade-in slide-in-from-right-4 duration-300 space-y-6"
      key="backups-tab"
    >
      {pendingRestore && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="font-medium">{t("settings.backups.pendingTitle")}</p>
            <p className="mt-1 break-all text-amber-200/80">
              {t("settings.backups.pendingDescription", {
                name: pendingRestore,
              })}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 gap-1.5"
            onClick={handleCancelRestore}
            disabled={cancelRestore.isPending}
          >
            {cancelRestore.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <X className="h-4 w-4" />
            )}
            {t("settings.backups.cancelRestore")}
          </Button>
        </div>
      )}

      <section className="rounded-xl border border-neutral-700 bg-neutral-800 p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-neutral-100">
              {t("settings.backups.createTitle")}
            </h3>
            <p className="mt-1 text-sm text-neutral-400">
              {t("settings.backups.createDescription")}
            </p>
          </div>
          <Button
            onClick={handleCreate}
            disabled={createBackup.isPending}
            className="shrink-0 gap-1.5"
          >
            {createBackup.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            {createBackup.isPending
              ? t("settings.backups.creating")
              : t("settings.backups.create")}
          </Button>
        </div>
      </section>

      <section className="rounded-xl border border-neutral-700 bg-neutral-800 p-6">
        <h3 className="mb-4 text-sm font-semibold text-neutral-100">
          {t("settings.backups.listTitle")}
        </h3>
        {isLoading ? (
          <LoadingState />
        ) : error ? (
          <p className="text-sm text-red-400">
            {t("settings.backups.loadError")}
          </p>
        ) : backups.length === 0 ? (
          <p className="py-6 text-center text-sm text-neutral-400">
            {t("settings.backups.empty")}
          </p>
        ) : (
          <ul className="divide-y divide-neutral-700">
            {backups.map((backup) => (
              <li
                key={backup.name}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <DatabaseBackupIcon
                      className="h-4 w-4 shrink-0 text-neutral-400"
                      aria-hidden
                    />
                    <span className="break-all font-mono text-xs text-neutral-100 sm:text-sm">
                      {backup.name}
                    </span>
                    <span
                      className={
                        backup.kind === "manual"
                          ? "rounded-full bg-sky-900/30 px-2 py-0.5 text-xs font-medium text-sky-300"
                          : "rounded-full bg-neutral-700/50 px-2 py-0.5 text-xs font-medium text-neutral-300"
                      }
                    >
                      {backup.kind === "manual"
                        ? t("settings.backups.kindManual")
                        : t("settings.backups.kindPreMigrate")}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-neutral-400">
                    {formatDateTime(backup.created_at, i18n.language)} ·{" "}
                    {formatFileSize(backup.size_bytes, i18n.language)} ·{" "}
                    {backup.version}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => handleDownload(backup.name)}
                    disabled={downloading === backup.name}
                    aria-label={t("settings.backups.downloadNamed", {
                      name: backup.name,
                    })}
                  >
                    {downloading === backup.name ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    {t("settings.backups.download")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => handleRestore(backup)}
                    disabled={scheduleRestore.isPending}
                    aria-label={t("settings.backups.restoreNamed", {
                      name: backup.name,
                    })}
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("settings.backups.restore")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type {
  SeerrImportPreview,
  SeerrImportResult,
} from "@rawkoon/shared/types";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/confirm/ConfirmContext";
import { apiErrorMessage } from "@/lib/api/httpClient";
import {
  useApplySeerrImport,
  useSeerrPreview,
} from "@/pages/settings/useSeerrImport";

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-neutral-700 bg-neutral-800/60 p-4">
      <h4 className="text-sm font-semibold text-neutral-100">{title}</h4>
      <div className="mt-2 space-y-2 text-xs text-neutral-300">{children}</div>
    </div>
  );
}

function PreviewBody({ preview }: { preview: SeerrImportPreview }) {
  const { t } = useTranslation("common");
  const users = preview.users;
  const requests = preview.requests;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <SectionCard title={t("settings.seerrImport.sections.users")}>
          <p>
            {t("settings.seerrImport.users.summary", {
              total: users.total,
              create: users.create,
              link: users.link,
              linked: users.linked,
              conflict: users.conflict,
              admins: users.admins,
            })}
          </p>
          {users.permission_differences > 0 && (
            <p className="text-amber-400">
              {t("settings.seerrImport.users.differences", {
                count: users.permission_differences,
              })}
            </p>
          )}
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {users.items.map((user) => (
              <li
                key={user.seerr_user_id}
                className="rounded border border-neutral-700/60 bg-neutral-900/40 px-2 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-neutral-200">
                    {user.display_name}{" "}
                    <span className="text-neutral-500">{user.email}</span>
                  </span>
                  <span className="shrink-0 text-neutral-400">
                    {t(`settings.seerrImport.users.action.${user.action}`)}
                  </span>
                </div>
                {user.mapped_is_admin && (
                  <p className="text-neutral-500">
                    {t("settings.seerrImport.users.admin")}
                  </p>
                )}
                {user.permission_differences.length === 0 ? (
                  <p className="text-neutral-500">
                    {t("settings.seerrImport.users.noDifferences")}
                  </p>
                ) : (
                  <ul className="mt-1 list-disc pl-4 text-amber-400">
                    {user.permission_differences.map((difference) => (
                      <li key={difference}>{difference}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </SectionCard>

        <SectionCard title={t("settings.seerrImport.sections.requests")}>
          <p>
            {t("settings.seerrImport.requests.summary", {
              total: requests.total,
              pending: requests.pending,
              approved: requests.approved,
              available: requests.available,
            })}
          </p>
          <p>
            {t("settings.seerrImport.requests.library", {
              matched: requests.matched_in_library,
              unmatched: requests.unmatched,
              declined: requests.skipped_declined,
              fourk: requests.skipped_4k,
              blocklisted: requests.skipped_blocklisted,
              duplicates: requests.merged_duplicates,
            })}
          </p>
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {requests.items.slice(0, 100).map((request) => (
              <li
                key={`${request.type}:${request.tmdb_id}`}
                className="rounded border border-neutral-700/60 bg-neutral-900/40 px-2 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-neutral-200">
                    {request.title}
                    {request.year ? ` (${request.year})` : ""}
                  </span>
                  <span className="shrink-0 text-neutral-400">
                    {t(
                      `settings.seerrImport.requests.status.${request.status}`,
                    )}{" "}
                    ·{" "}
                    {t(
                      `settings.seerrImport.requests.action.${request.action}`,
                    )}
                  </span>
                </div>
                <p className="text-neutral-500">
                  {t("settings.seerrImport.requests.requester", {
                    name: request.requester.display_name,
                  })}
                  {request.in_library
                    ? ` · ${t("settings.seerrImport.requests.inLibrary")}`
                    : ""}
                  {request.seasons.length > 0
                    ? ` · ${t("settings.seerrImport.requests.seasons", {
                        count: request.seasons.length,
                      })}`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
          {requests.unmatched_titles.length > 0 && (
            <div>
              <p className="font-medium text-neutral-400">
                {t("settings.seerrImport.requests.unmatchedTitle")}
              </p>
              <ul className="list-disc pl-4 text-neutral-400">
                {requests.unmatched_titles.slice(0, 50).map((title) => (
                  <li key={`${title.type}:${title.tmdb_id}`}>{title.title}</li>
                ))}
              </ul>
            </div>
          )}
          {requests.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-amber-400">
              {requests.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <SectionCard title={t("settings.seerrImport.sections.watchlists")}>
        {preview.watchlists.supported ? (
          <>
            <p>
              {t("settings.seerrImport.watchlists.summary", {
                total: preview.watchlists.total,
                users: preview.watchlists.by_user.length,
              })}
            </p>
            <ul className="flex flex-wrap gap-2">
              {preview.watchlists.by_user.map((user) => (
                <li
                  key={user.seerr_user_id}
                  className="rounded bg-neutral-900/60 px-2 py-1"
                >
                  {t("settings.seerrImport.watchlists.byUser", {
                    name: user.display_name,
                    count: user.count,
                  })}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-neutral-400">
            {t("settings.seerrImport.watchlists.unsupported")}
          </p>
        )}
        {preview.watchlists.warnings.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-amber-400">
            {preview.watchlists.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

function ResultBody({ result }: { result: SeerrImportResult }) {
  const { t } = useTranslation("common");
  const warnings = [...result.requests.warnings, ...result.watchlists.warnings];
  const errors = [
    ...result.users.errors,
    ...result.requests.errors,
    ...result.watchlists.errors,
  ];
  return (
    <div className="space-y-2 rounded-xl border border-emerald-800/50 bg-emerald-900/10 p-4 text-xs text-neutral-300">
      <p className="font-semibold text-emerald-400">
        {t("settings.seerrImport.applySuccess")}
      </p>
      <p>
        {t("settings.seerrImport.result.users", {
          created: result.users.created,
          linked: result.users.linked,
          skipped: result.users.skipped,
        })}
      </p>
      <p>
        {t("settings.seerrImport.result.requests", {
          created: result.requests.created,
          updated: result.requests.updated,
          monitored: result.requests.monitored_added,
          skipped: result.requests.skipped,
          fourk: result.requests.skipped_4k,
          blocklisted: result.requests.skipped_blocklisted,
        })}
      </p>
      <p>
        {t("settings.seerrImport.result.watchlists", {
          imported: result.watchlists.imported,
          updated: result.watchlists.updated,
          skipped: result.watchlists.skipped,
        })}
      </p>
      {warnings.length > 0 && (
        <div>
          <p className="font-medium text-amber-400">
            {t("settings.seerrImport.result.warnings", {
              count: warnings.length,
            })}
          </p>
          <ul className="mt-1 list-disc pl-4 text-amber-300">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {errors.length > 0 && (
        <div>
          <p className="font-medium text-red-400">
            {t("settings.seerrImport.result.errors", { count: errors.length })}
          </p>
          <ul className="mt-1 list-disc pl-4 text-red-300">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function SeerrImportPanel() {
  const { t } = useTranslation("common");
  const { confirm } = useConfirm();
  const previewMutation = useSeerrPreview();
  const applyMutation = useApplySeerrImport();
  const preview = previewMutation.data?.preview ?? null;

  const runPreview = async () => {
    applyMutation.reset();
    try {
      await previewMutation.mutateAsync();
    } catch (error) {
      toast.error(
        apiErrorMessage(error, t("settings.seerrImport.previewFailed")),
      );
    }
  };

  const runImport = () => {
    confirm({
      title: t("settings.seerrImport.confirmTitle"),
      description: t("settings.seerrImport.confirmDescription"),
      confirmLabel: t("settings.seerrImport.apply"),
      onConfirm: async () => {
        try {
          await applyMutation.mutateAsync();
          toast.success(t("settings.seerrImport.applySuccess"));
        } catch (error) {
          toast.error(
            apiErrorMessage(error, t("settings.seerrImport.applyFailed")),
          );
          throw error;
        }
      },
    });
  };

  return (
    <section className="rounded-xl border border-neutral-700 bg-neutral-800 overflow-hidden">
      <div className="border-b border-neutral-700 px-5 py-3.5">
        <h3 className="text-sm font-semibold text-white">
          {t("settings.seerrImport.title")}
        </h3>
        <p className="mt-0.5 text-xs text-neutral-400">
          {t("settings.seerrImport.description")}
        </p>
      </div>
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void runPreview()}
            disabled={previewMutation.isPending || applyMutation.isPending}
          >
            {previewMutation.isPending
              ? t("settings.seerrImport.previewing")
              : t("settings.seerrImport.preview")}
          </Button>
          {preview && (
            <Button
              type="button"
              onClick={runImport}
              disabled={applyMutation.isPending || previewMutation.isPending}
            >
              {applyMutation.isPending
                ? t("settings.seerrImport.applying")
                : t("settings.seerrImport.apply")}
            </Button>
          )}
        </div>

        {preview && (
          <p className="text-xs text-neutral-400">
            {preview.version
              ? t("settings.seerrImport.version", { version: preview.version })
              : ""}
          </p>
        )}

        {applyMutation.isPending && !preview && (
          <p className="text-xs text-neutral-400">
            {t("settings.seerrImport.applying")}
          </p>
        )}

        {applyMutation.data && (
          <ResultBody result={applyMutation.data.result} />
        )}
        {preview && !applyMutation.data && <PreviewBody preview={preview} />}
      </div>
    </section>
  );
}

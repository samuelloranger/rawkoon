import { useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { ArrLibraryImportPanel } from "@/pages/settings/_component/ArrLibraryImportPanel";
import { SeerrImportPanel } from "@/pages/settings/_component/SeerrImportPanel";
import { SeerrIntegrationSection } from "@/pages/settings/_component/integrations/SeerrIntegrationSection";
import { SettingsPageShell } from "@/pages/settings/_component/SettingsPageShell";

export type ImportsView = "arr" | "seerr";

/** One-time migrations into Rawkoon: a Radarr/Sonarr library, or Seerr users, requests and watchlists. */
export function ImportsSettingsPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const { view = "arr" } = useSearch({ from: "/settings/imports/" });

  return (
    <SettingsPageShell id="imports">
      <SegmentedTabs
        items={[
          { id: "arr" as const, label: t("importsPage.tabs.arr") },
          { id: "seerr" as const, label: t("importsPage.tabs.seerr") },
        ]}
        value={view}
        onChange={(next) =>
          navigate({
            to: "/settings/imports",
            search: { view: next === "arr" ? undefined : next },
            replace: true,
          })
        }
        ariaLabel={t("settings.pages.imports.title")}
      />
      <div>
        {view === "arr" && <ArrLibraryImportPanel />}
        {view === "seerr" && (
          <div className="space-y-4">
            <SeerrIntegrationSection />
            <SeerrImportPanel />
          </div>
        )}
      </div>
    </SettingsPageShell>
  );
}

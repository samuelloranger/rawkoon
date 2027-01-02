import { SettingsPageShell } from "@/pages/settings/_component/SettingsPageShell";
import { SeerrImportPanel } from "@/pages/settings/_component/SeerrImportPanel";
import { SeerrIntegrationSection } from "@/pages/settings/_component/integrations/SeerrIntegrationSection";

/** Connect a Seerr instance, preview what it holds, then import users, requests and watchlists. */
export function SeerrSettingsPage() {
  return (
    <SettingsPageShell id="seerr">
      <div className="space-y-4">
        <SeerrIntegrationSection />
        <SeerrImportPanel />
      </div>
    </SettingsPageShell>
  );
}

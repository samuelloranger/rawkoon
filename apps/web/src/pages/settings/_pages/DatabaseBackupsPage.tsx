import { DatabaseBackupsTab } from "@/pages/settings/_component/DatabaseBackupsTab";
import { SettingsPageShell } from "@/pages/settings/_component/SettingsPageShell";

export function DatabaseBackupsPage() {
  return (
    <SettingsPageShell id="backups">
      <DatabaseBackupsTab />
    </SettingsPageShell>
  );
}

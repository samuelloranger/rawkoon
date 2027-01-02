import { createFileRoute } from "@tanstack/react-router";
import { settingsGuard } from "@/pages/settings/_lib/settingsGuard";
import { DatabaseBackupsPage } from "@/pages/settings/_pages/DatabaseBackupsPage";

export const Route = createFileRoute("/settings/backups/")({
  beforeLoad: settingsGuard({ adminOnly: true }),
  component: DatabaseBackupsPage,
});

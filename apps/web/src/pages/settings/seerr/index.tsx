import { createFileRoute } from "@tanstack/react-router";
import { settingsGuard } from "@/pages/settings/_lib/settingsGuard";
import { SeerrSettingsPage } from "@/pages/settings/_pages/SeerrSettingsPage";

export const Route = createFileRoute("/settings/seerr/")({
  beforeLoad: settingsGuard({ adminOnly: true }),
  component: SeerrSettingsPage,
});

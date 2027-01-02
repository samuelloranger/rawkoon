import { createFileRoute } from "@tanstack/react-router";
import { settingsGuard } from "@/pages/settings/_lib/settingsGuard";
import {
  ImportsSettingsPage,
  type ImportsView,
} from "@/pages/settings/_pages/ImportsSettingsPage";

const VIEWS: ImportsView[] = ["arr", "seerr"];

export const Route = createFileRoute("/settings/imports/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { view?: ImportsView } => ({
    view: VIEWS.includes(search.view as ImportsView)
      ? (search.view as ImportsView)
      : undefined,
  }),
  beforeLoad: settingsGuard({ adminOnly: true }),
  component: ImportsSettingsPage,
});

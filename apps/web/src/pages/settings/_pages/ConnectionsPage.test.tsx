import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { toast } from "sonner";
import { renderWithProviders } from "@/test-utils/render";
import { INTEGRATION_ENDPOINTS } from "@/lib/endpoints";
import { ConnectionsPage } from "./ConnectionsPage";

const block = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useBlocker: block,
}));
vi.mock("@/pages/settings/_component/integrations/IndexersCard", () => ({
  IndexersCard: () => null,
}));

async function connectionData(url: string) {
  if (url === INTEGRATION_ENDPOINTS.DOWNLOAD_CLIENT_HOOK) {
    return { autoConfigure: true, activeHookedSecs: 120 };
  }
  return {
    integration: {
      type: url,
      client_type: "qbittorrent",
      enabled: true,
      api_key: "",
    },
  };
}

const guard = () => block.mock.lastCall?.[0];
const leave = () =>
  guard().shouldBlockFn({
    current: { pathname: "/settings/connections" },
    next: { pathname: "/settings/library" },
  });

it("warns once for multiple unsaved switches and stops after reverting both", async () => {
  renderWithProviders(<ConnectionsPage />, { fetcher: connectionData });
  const tmdb = await screen.findByRole("switch", {
    name: /name:TMDB/,
    checked: true,
  });
  const client = await screen.findByRole("switch", {
    name: /downloadClient.title/,
    checked: true,
  });
  expect(guard()?.disabled).toBe(true);
  fireEvent.click(tmdb);
  fireEvent.click(client);
  expect(guard().disabled).toBe(false);
  expect(guard().enableBeforeUnload).toBe(true);
  let result!: Promise<boolean>;
  act(() => {
    result = leave();
  });
  // A second navigation must not hang while the dialog is open.
  expect(leave()).toBe(true);
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByText("common.cancel"),
  );
  expect(await result).toBe(true);
  fireEvent.click(tmdb);
  expect(guard().disabled).toBe(false);
  act(() => {
    result = leave();
  });
  fireEvent.click(
    await screen.findByText("settings.integrations.discardChanges"),
  );
  expect(await result).toBe(false);
  fireEvent.click(client);
  expect(guard().disabled).toBe(true);
});

function expandCard(name: RegExp) {
  const expand = screen.getByRole("button", { name });
  fireEvent.click(expand);
  const panel = document.getElementById(
    expand.getAttribute("aria-controls") ?? "",
  );
  if (!panel) throw new Error(`Missing panel for ${name}`);
  return within(panel);
}

it("stops warning after the API strips a trailing slash on save", async () => {
  let savedUrl = "";
  const fetcher = async (url: string, options?: { method?: string }) => {
    if (url !== INTEGRATION_ENDPOINTS.DOWNLOAD_CLIENT)
      return connectionData(url);
    if (options?.method === "PUT") savedUrl = "http://host/qbit";
    return {
      integration: {
        type: "download-client",
        client_type: "qbittorrent",
        enabled: true,
        website_url: savedUrl,
      },
    };
  };
  renderWithProviders(<ConnectionsPage />, { fetcher });
  await screen.findByRole("switch", {
    name: /downloadClient.title/,
    checked: true,
  });
  const panel = expandCard(/expand name:.*downloadClient.title/);
  const input = panel.getByLabelText(
    "settings.integrations.downloadClient.websiteUrl",
  );
  fireEvent.change(input, { target: { value: "http://host/qbit/" } });
  expect(guard().disabled).toBe(false);
  fireEvent.click(panel.getByText("settings.integrations.save"));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  await waitFor(() => expect(guard().disabled).toBe(true));
  fireEvent.change(input, { target: { value: "http://host/other/" } });
  expect(guard().disabled).toBe(false);
});

it.each([true, false])(
  "clears a redacted TMDB key only on successful save (success: %s)",
  async (success) => {
    const fetcher = vi.fn(
      async (url: string, options?: { method?: string }) => {
        if (options?.method === "PUT" && !success)
          throw new Error("Save failed");
        return connectionData(url);
      },
    );
    renderWithProviders(<ConnectionsPage />, { fetcher });
    await screen.findByRole("switch", { name: /name:TMDB/, checked: true });
    const panel = expandCard(/expand name:TMDB/);
    const input = panel.getByLabelText("settings.integrations.tmdb.apiKey");
    fireEvent.change(input, { target: { value: "new-key" } });
    expect(guard().disabled).toBe(false);
    fireEvent.click(panel.getByText("settings.integrations.save"));
    await waitFor(() =>
      expect(success ? toast.success : toast.error).toHaveBeenCalled(),
    );
    await waitFor(() => expect(guard().disabled).toBe(success));
    expect(input).toHaveValue(success ? "" : "new-key");
  },
);

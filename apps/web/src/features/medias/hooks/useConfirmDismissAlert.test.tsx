import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryAttentionItem } from "@rawkoon/shared/types";
import {
  fireEvent,
  renderWithProviders,
  screen,
  waitFor,
} from "@/test-utils/render";

let items: LibraryAttentionItem[] = [];
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/features/medias/hooks/useLibraryAttention", () => ({
  useLibraryAttention: () => ({ data: { items }, isLoading: false }),
}));
vi.mock("@/features/medias/hooks/useActiveDownloads", () => ({
  useActiveDownloads: () => ({
    data: { enabled: true, connected: true, items: [] },
  }),
}));
vi.mock("@/pages/_component/usePendingReleases", () => ({
  usePendingReleases: () => ({ data: { items: [] } }),
  useGrabPendingNow: () => ({ isPending: false }),
}));
vi.mock("@/pages/_component/useDownloadsSpeed", () => ({
  useDownloadsSpeed: () => ({ data: undefined }),
}));

import { LibraryAttentionPanel } from "@/pages/_component/LibraryAttentionPanel";
import { QueuePage } from "@/pages/activity/queue/QueuePage";

const TEXT = "dashboard.libraryAttention";
const REMOVE = `${TEXT}.removeFailedDownload`;
const DELETE_FILES = "library.management.removeDownloadFiles";
const RETURNS = `${TEXT}.dismissReturns`;

const fetcher = vi.fn();

function open(
  Page: () => ReactNode,
  kind: LibraryAttentionItem["kind"],
  over: Partial<LibraryAttentionItem> = {},
) {
  items = [
    {
      id: 50,
      kind,
      scope_type: "season_pack",
      media_id: 30,
      media_title: "Black Doves",
      media_type: "show",
      episode_id: null,
      season: 1,
      episode_number: null,
      detail: null,
      search_attempts: null,
      library_status: null,
      download_history_id: 12,
      grabbed_at: null,
      updated_at: "2026-01-01T00:00:00Z",
      ...over,
    },
  ];
  const view = renderWithProviders(<Page />, { fetcher });
  const invalidate = vi.spyOn(view.queryClient, "invalidateQueries");
  fireEvent.click(screen.getByRole("button", { name: `${TEXT}.dismiss` }));
  return invalidate;
}

const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name });
const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: `${TEXT}.dismiss` }));
const sentBody = () => {
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe("/api/library/attention/50/dismiss");
  return options.body && JSON.parse(options.body);
};

beforeEach(() => {
  vi.clearAllMocks();
  fetcher.mockResolvedValue({ success: true });
});

describe.each([
  ["Health", LibraryAttentionPanel],
  ["Queue", QueuePage],
])("dismissing a download warning on %s", (_, Page) => {
  it.each([
    ["download_failed", true],
    ["download_stuck", true],
    ["post_process_error", false],
  ] as const)("opens the dialog for %s with removal %s", (kind, ticked) => {
    open(Page, kind);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(`${TEXT}.dismissTitle`);
    expect(dialog).toHaveTextContent("Black Doves S01");
    expect(box(REMOVE).checked).toBe(ticked);
    expect(box(DELETE_FILES).checked).toBe(ticked);
    expect(box(DELETE_FILES).disabled).toBe(!ticked);
    expect(screen.queryByText(RETURNS) === null).toBe(ticked);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends the removal and refreshes the library", async () => {
    const invalidate = open(Page, "download_failed");
    submit();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(sentBody()).toEqual({ remove_download: true, delete_files: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["library"] });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});

describe("the dismiss dialog", () => {
  it("keeps the files when only the download is ticked", async () => {
    open(QueuePage, "download_failed");
    fireEvent.click(box(DELETE_FILES));
    submit();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(sentBody()).toEqual({ remove_download: true, delete_files: false });
  });

  it("sends nothing about removal once it is unticked", async () => {
    const invalidate = open(QueuePage, "download_failed");
    fireEvent.click(box(REMOVE));
    expect(box(DELETE_FILES).checked).toBe(false);
    expect(box(DELETE_FILES)).toBeDisabled();
    expect(screen.getByText(RETURNS)).toBeInTheDocument();
    submit();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(sentBody()).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["library", "attention"],
    });
  });

  it("removes the download of an import error when ticked", async () => {
    open(LibraryAttentionPanel, "post_process_error");
    fireEvent.click(box(REMOVE));
    submit();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(sentBody()).toEqual({ remove_download: true, delete_files: false });
  });

  it("does nothing on Cancel", () => {
    open(QueuePage, "download_failed");
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stays open with an error when the removal fails", async () => {
    fetcher.mockRejectedValue(new Error("500"));
    open(QueuePage, "download_failed");
    submit();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`${TEXT}.toastRemoveFail`),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it.each([
    ["grab_skipped", null],
    ["auto_grab_stalled", null],
    ["audio_language_mismatch", 12],
    ["audio_language_warn", 12],
    ["download_failed", null],
  ] as const)(
    "dismisses %s (download %s) in one click",
    async (kind, download_history_id) => {
      open(LibraryAttentionPanel, kind, { download_history_id });
      expect(screen.queryByRole("alertdialog")).toBeNull();
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(sentBody()).toBeUndefined();
    },
  );
});

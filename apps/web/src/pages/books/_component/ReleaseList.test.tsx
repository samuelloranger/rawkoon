import { describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, fireEvent } from "@/test-utils/render";

const refetch = vi.hoisted(() => vi.fn());
vi.mock("../_hooks/useBooks", () => ({
  useReleaseSearch: (_book: number, _kind: string, enabled: boolean) => ({
    data: undefined,
    isFetching: false,
    error: enabled ? new Error("down") : null,
    refetch,
  }),
  useGrabRelease: () => ({ mutate: vi.fn(), reset: vi.fn() }),
  useClearReleaseSearch: () => vi.fn(),
}));

import { ReleaseList } from "./ReleaseList";

describe("ReleaseList", () => {
  it("searches again when pressed after a failed search", () => {
    renderWithProviders(<ReleaseList bookId={1} kind="ebook" isPrimary />);
    const search = screen.getByRole("button", {
      name: "books.releases.searchIndexers",
    });

    fireEvent.click(search);
    expect(refetch).not.toHaveBeenCalled();
    fireEvent.click(search);
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

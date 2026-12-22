import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import type { CustomFormat } from "@rawkoon/shared/types";

// Same latent copy of #518: the custom format row had the identical
// untruncated name <p> as QualityProfilesTab (its ConditionSummary already
// truncated, the name did not).
const longName = `QA Long Custom Format ${"Z".repeat(160)}`;

const format: CustomFormat = {
  id: 1,
  name: longName,
  conditions: [],
  created_at: "2026-12-17T00:00:00Z",
  updated_at: "2026-12-17T00:00:00Z",
};

vi.mock("@/pages/settings/useCustomFormats", () => ({
  useCustomFormatsList: () => ({
    data: { custom_formats: [format] },
    isLoading: false,
    error: null,
  }),
  useDeleteCustomFormat: () => ({ mutateAsync: vi.fn() }),
}));

import { CustomFormatsTab } from "./CustomFormatsTab";

describe("CustomFormatsTab long format names", () => {
  it("truncates the name inside its row and keeps the full name as tooltip", () => {
    renderWithProviders(<CustomFormatsTab />);

    const name = screen.getByText(longName);
    expect(name.className).toContain("min-w-0");
    expect(name.className).toContain("truncate");
    // flex-1 has a zero basis: the badges would keep the line and squeeze the name away.
    expect(name.className).not.toContain("flex-1");
    expect(name).toHaveAttribute("title", longName);
  });
});

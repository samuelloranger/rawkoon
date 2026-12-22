import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import type { QualityProfile } from "@rawkoon/shared/types";

// Regression guard for #518: a 176-character quality profile name overflowed
// its row past the edit/delete buttons. The name must truncate inside the
// row (full name on the tooltip), and the badges must not shrink.
const longName = `QA Long Profile ${"Z".repeat(160)}`;

const profile: QualityProfile = {
  id: 1,
  name: longName,
  min_resolution: 720,
  preferred_sources: [],
  preferred_codecs: [],
  preferred_languages: [],
  preferred_search_language: null,
  prioritized_trackers: [],
  prefer_tracker_over_quality: false,
  max_size_gb: null,
  require_hdr: true,
  prefer_hdr: false,
  cutoff_resolution: 1080,
  min_seeders: 0,
  grab_delay_minutes: 0,
  bypass_delay_if_cutoff_met: false,
  custom_formats: [],
  created_at: "2026-12-17T00:00:00Z",
  updated_at: "2026-12-17T00:00:00Z",
};

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));

vi.mock("@/pages/settings/useQualityProfiles", () => ({
  useQualityProfilesList: () => ({
    data: { profiles: [profile] },
    isLoading: false,
    error: null,
  }),
  useDeleteQualityProfile: () => ({ mutateAsync: vi.fn() }),
}));

import { QualityProfilesTab } from "./QualityProfilesTab";

describe("QualityProfilesTab long profile names", () => {
  it("truncates the name inside its row and keeps the full name as tooltip", () => {
    renderWithProviders(<QualityProfilesTab />);

    const name = screen.getByText(longName);
    expect(name.className).toContain("min-w-0");
    expect(name.className).toContain("truncate");
    // flex-1 has a zero basis: the badges would keep the line and squeeze the name away.
    expect(name.className).not.toContain("flex-1");
    expect(name).toHaveAttribute("title", longName);

    const resolutionBadge = screen.getByText("720p→1080p");
    expect(resolutionBadge.className).toContain("shrink-0");
  });
});

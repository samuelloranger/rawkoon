import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const mutateAsync = vi.fn(async () => ({}));
vi.mock("@/lib/auth/useAuth", () => ({
  useSignUp: () => ({ mutateAsync, isPending: false, error: null }),
}));

import { SetupForm } from "./SetupForm";

function fillAndSubmit(name: string) {
  renderWithProviders(<SetupForm />);
  fireEvent.change(screen.getByLabelText("setup.name"), {
    target: { value: name },
  });
  fireEvent.change(screen.getByLabelText("login.emailAddress"), {
    target: { value: "admin@example.test" },
  });
  fireEvent.change(screen.getByLabelText("login.password"), {
    target: { value: "Test123!abc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "setup.createButton" }));
}

describe("SetupForm name validation", () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    navigate.mockClear();
  });

  it("rejects a whitespace-only name inline without calling sign-up", async () => {
    fillAndSubmit("   ");
    expect(await screen.findByText("setup.nameRequired")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("rejects a tab/newline-only name inline without calling sign-up", async () => {
    fillAndSubmit("\t\n");
    expect(await screen.findByText("setup.nameRequired")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("rejects an empty name inline without calling sign-up", async () => {
    fillAndSubmit("");
    expect(await screen.findByText("setup.nameRequired")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("submits the trimmed name", async () => {
    fillAndSubmit("  Ada  ");
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync).toHaveBeenCalledWith({
      name: "Ada",
      email: "admin@example.test",
      password: "Test123!abc",
    });
  });
});

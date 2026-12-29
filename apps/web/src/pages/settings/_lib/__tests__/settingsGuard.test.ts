import { describe, expect, it, vi } from "vitest";

const getCurrentUser = vi.fn();
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => getCurrentUser() }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  redirect: (opts: unknown) => ({ redirectTo: opts }),
}));

import { settingsGuard } from "../settingsGuard";

const at = { location: { href: "/settings/app" } };

describe("settingsGuard", () => {
  it("sends anonymous visitors to login", async () => {
    getCurrentUser.mockResolvedValue(null);
    await expect(settingsGuard({ adminOnly: false })(at)).rejects.toEqual({
      redirectTo: {
        to: "/login",
        search: { redirect: "/settings/app" },
      },
    });
  });

  it("sends a non-admin from an admin page to Profile", async () => {
    getCurrentUser.mockResolvedValue({ is_admin: false });
    await expect(settingsGuard({ adminOnly: true })(at)).rejects.toEqual({
      redirectTo: { to: "/settings/profile", replace: true },
    });
  });

  it("lets a non-admin onto a You page and an admin anywhere", async () => {
    getCurrentUser.mockResolvedValue({ is_admin: false });
    await expect(settingsGuard({ adminOnly: false })(at)).resolves.toEqual({
      user: { is_admin: false },
    });
    getCurrentUser.mockResolvedValue({ is_admin: true });
    await expect(settingsGuard({ adminOnly: true })(at)).resolves.toEqual({
      user: { is_admin: true },
    });
  });
});

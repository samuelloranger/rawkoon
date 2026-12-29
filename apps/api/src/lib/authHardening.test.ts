import { describe, expect, it, mock } from "bun:test";

const { auth } = await import("./auth");

describe("auth hardening", () => {
  it("never accepts isAdmin from client input", () => {
    const fields = auth.options.user?.additionalFields as Record<
      string,
      { input?: boolean }
    >;
    expect(fields.isAdmin?.input).toBe(false);
  });

  it("does not expose the generic profile and API-key HTTP endpoints", async () => {
    for (const path of ["/update-user", "/api-key/create"]) {
      const res = await auth.handler(
        new Request(`http://localhost/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isAdmin: true }),
        }),
      );
      expect(res.status).toBe(404);
    }
  });

  it("counts users on the sign-up's own connection", async () => {
    const before = auth.options.databaseHooks!.user!.create!.before!;
    const countTotalUsers = mock(async () => 1);
    const context = { context: { internalAdapter: { countTotalUsers } } };
    const user = { name: "Second", email: "second@example.test" };
    await expect(
      Promise.resolve(before(user as never, context as never)),
    ).rejects.toThrow("Public sign-up is disabled");
    expect(countTotalUsers).toHaveBeenCalledTimes(1);
  });
});

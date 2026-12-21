import { describe, expect, it } from "bun:test";
import { resolveFirstSignup } from "../src/lib/firstSignup";

describe("resolveFirstSignup", () => {
  const user = { email: "first@example.com", name: "First" };

  it("promotes the first account (zero existing users) to admin", () => {
    const result = resolveFirstSignup(user, 0);
    expect(result).toEqual({
      data: {
        email: "first@example.com",
        name: "First",
        isAdmin: true,
        emailVerified: true,
        firstName: "First",
        lastName: null,
      },
    });
  });

  it("splits the entered setup name into first/last, like invitation-accept", () => {
    const result = resolveFirstSignup(
      { email: "qa-admin@example.test", name: "QA Admin" },
      0,
    );
    expect(result.data.firstName).toBe("QA");
    expect(result.data.lastName).toBe("Admin");
    expect(result.data.name).toBe("QA Admin");
  });

  it("normalizes whitespace in the entered setup name", () => {
    const result = resolveFirstSignup(
      { email: "a@b.co", name: "  QA   Admin Joy " },
      0,
    );
    expect(result.data.name).toBe("QA Admin Joy");
    expect(result.data.firstName).toBe("QA");
    expect(result.data.lastName).toBe("Admin Joy");
  });

  it("rejects a whitespace-only setup name server-side", () => {
    expect(() =>
      resolveFirstSignup({ email: "a@b.co", name: "   " }, 0),
    ).toThrow("Name is required");
    expect(() => resolveFirstSignup({ email: "a@b.co", name: "" }, 0)).toThrow(
      "Name is required",
    );
    expect(() =>
      resolveFirstSignup({ email: "a@b.co", name: "\t\n" }, 0),
    ).toThrow("Name is required");
  });

  it("rejects a sign-up with no name at all", () => {
    // Only the public sign-up endpoint reaches this hook: Jellyfin sign-in
    // and admin-created accounts write directly to the database, so an
    // absent name here can only come from the public sign-up payload.
    expect(() => resolveFirstSignup({ email: "a@b.co" }, 0)).toThrow(
      "Name is required",
    );
  });

  it("rejects a sign-up with a non-string name", () => {
    expect(() => resolveFirstSignup({ email: "a@b.co", name: 42 }, 0)).toThrow(
      "Name is required",
    );
    expect(() =>
      resolveFirstSignup({ email: "a@b.co", name: null }, 0),
    ).toThrow("Name is required");
  });

  it("keeps explicit first/last names when already present", () => {
    const result = resolveFirstSignup(
      { email: "a@b.co", name: "QA Admin", firstName: "Q", lastName: "A" },
      0,
    );
    expect(result.data.firstName).toBe("Q");
    expect(result.data.lastName).toBe("A");
  });

  it("preserves the incoming user fields on the first account", () => {
    const result = resolveFirstSignup(
      { email: "a@b.co", name: "First", locale: "fr" },
      0,
    );
    expect(result.data.email).toBe("a@b.co");
    expect(result.data.locale).toBe("fr");
    expect(result.data.isAdmin).toBe(true);
  });

  it("marks the first account verified so OIDC account linking is allowed", () => {
    // Rawkoon has no email verification transport, so a false emailVerified
    // would permanently block linking an OIDC provider to this account.
    expect(resolveFirstSignup(user, 0).data.emailVerified).toBe(true);
  });

  it("rejects sign-up once any user already exists", () => {
    expect(() => resolveFirstSignup(user, 1)).toThrow();
  });

  it("rejects sign-up regardless of how many users exist", () => {
    expect(() => resolveFirstSignup(user, 42)).toThrow();
  });
});

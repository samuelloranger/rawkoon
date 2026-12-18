import { describe, it, expect } from "bun:test";
import { mapUser } from "@rawkoon/api/utils/mappers";

const baseUser = {
  id: "u1",
  email: "a@b.com",
  firstName: "A",
  lastName: "B",
  isAdmin: false,
  locale: null,
  lastLogin: null,
  createdAt: new Date("2024-01-01"),
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};

describe("mapUser", () => {
  it("returns nav_position as null when not set", () => {
    const result = mapUser(baseUser);
    expect(result.nav_position).toBe(null);
  });

  it("returns nav_position value when set", () => {
    const result = mapUser({ ...baseUser, navPosition: "bottom" });
    expect(result.nav_position).toBe("bottom");
  });

  it("derives first/last from `name` when both are null (first-run setup accounts)", () => {
    const result = mapUser({
      ...baseUser,
      firstName: null,
      lastName: null,
      name: "QA Admin",
    });
    expect(result.first_name).toBe("QA");
    expect(result.last_name).toBe("Admin");
  });

  it("keeps stored first/last names over `name`", () => {
    const result = mapUser({ ...baseUser, name: "Someone Else" });
    expect(result.first_name).toBe("A");
    expect(result.last_name).toBe("B");
  });

  it("does not derive a first name from an email stored as `name`", () => {
    const result = mapUser({
      ...baseUser,
      firstName: null,
      lastName: null,
      name: "a@b.com",
    });
    expect(result.first_name).toBe(null);
    expect(result.last_name).toBe(null);
  });
});

import { describe, expect, it } from "bun:test";
import {
  resolveUserFullName,
  resolveUserNameParts,
  splitFullName,
} from "../userName";

describe("splitFullName", () => {
  it("splits at the first space, keeping the rest as the last name", () => {
    expect(splitFullName("QA Admin")).toEqual({
      firstName: "QA",
      lastName: "Admin",
    });
    expect(splitFullName("Mary Jane Watson")).toEqual({
      firstName: "Mary",
      lastName: "Jane Watson",
    });
  });

  it("leaves a single-word name as the first name only", () => {
    expect(splitFullName("Ada")).toEqual({ firstName: "Ada", lastName: null });
  });

  it("trims and collapses whitespace", () => {
    expect(splitFullName("  QA   Admin  ")).toEqual({
      firstName: "QA",
      lastName: "Admin",
    });
  });

  it("returns nulls for blank or missing names", () => {
    expect(splitFullName("   ")).toEqual({ firstName: null, lastName: null });
    expect(splitFullName(null)).toEqual({ firstName: null, lastName: null });
    expect(splitFullName(undefined)).toEqual({
      firstName: null,
      lastName: null,
    });
  });
});

describe("resolveUserNameParts", () => {
  it("keeps stored first/last names over the full name", () => {
    expect(
      resolveUserNameParts({
        firstName: "Ada",
        lastName: "Lovelace",
        name: "Ada L.",
        email: "ada@example.com",
      }),
    ).toEqual({ firstName: "Ada", lastName: "Lovelace" });
  });

  it("keeps a stored first name alone without deriving the last from `name`", () => {
    expect(
      resolveUserNameParts({
        firstName: "Mary Jane",
        lastName: null,
        name: "Mary Jane Watson",
        email: "mj@example.com",
      }),
    ).toEqual({ firstName: "Mary Jane", lastName: null });
  });

  it("derives both parts from `name` when first/last are missing", () => {
    expect(
      resolveUserNameParts({
        firstName: null,
        lastName: null,
        name: "QA Admin",
        email: "qa-admin@example.test",
      }),
    ).toEqual({ firstName: "QA", lastName: "Admin" });
  });

  it("treats whitespace-only stored parts as missing", () => {
    expect(
      resolveUserNameParts({
        firstName: " ",
        lastName: "",
        name: "QA Admin",
        email: "qa-admin@example.test",
      }),
    ).toEqual({ firstName: "QA", lastName: "Admin" });
  });

  it("does not treat an email stored as `name` as a name", () => {
    expect(
      resolveUserNameParts({
        firstName: null,
        lastName: null,
        name: "user@example.com",
        email: "user@example.com",
      }),
    ).toEqual({ firstName: null, lastName: null });
    expect(
      resolveUserNameParts({
        firstName: null,
        lastName: null,
        name: "User@Example.com",
        email: "user@example.com",
      }),
    ).toEqual({ firstName: null, lastName: null });
  });

  it("returns nulls when there is no usable name at all", () => {
    expect(resolveUserNameParts({})).toEqual({
      firstName: null,
      lastName: null,
    });
    expect(
      resolveUserNameParts({ firstName: null, lastName: null, name: "  " }),
    ).toEqual({ firstName: null, lastName: null });
  });
});

describe("resolveUserFullName", () => {
  it("joins stored parts, falls back to `name`, and never returns the email", () => {
    expect(
      resolveUserFullName({ firstName: "Ada", lastName: "Lovelace" }),
    ).toBe("Ada Lovelace");
    expect(resolveUserFullName({ name: "Ada Lovelace" })).toBe("Ada Lovelace");
    expect(
      resolveUserFullName({
        name: "ada@example.com",
        email: "ada@example.com",
      }),
    ).toBeNull();
  });
});

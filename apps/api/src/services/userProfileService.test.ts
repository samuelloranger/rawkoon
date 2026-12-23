import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { mapUser } from "@rawkoon/api/utils/mappers";
import type { Models, Scalars } from "@rawkoon/api/db/types";
import { fakeDb, type FakeQuery } from "../../test/mocks/prisma8";

const realDb = { ...(await import("@rawkoon/api/db/client")) };
const realImage = { ...(await import("@rawkoon/api/services/imageService")) };

const deleted: string[] = [];
const updates: unknown[] = [];
const events: string[] = [];
let deleteFails = false;
let saveFails = false;

// A first-run setup account as stored before first/last were populated:
// only `name` carries the entered name.
const baseProfileUser = {
  id: "u1",
  email: "qa-admin@example.test",
  name: "QA Admin",
  firstName: null,
  lastName: null,
  isAdmin: true,
  locale: null,
  lastLogin: null,
  createdAt: new Date("2026-12-18"),
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};
let profileUser: Record<string, unknown> = { ...baseProfileUser };
const asUser = (u: Record<string, unknown>) =>
  u as unknown as Scalars<Models.public_User>;

const { db } = fakeDb({
  User: {
    // The avatar lookup selects only avatarUrl; the profile lookup reads the whole row.
    first: (q: FakeQuery) =>
      q.select ? { avatarUrl: "/api/avatars/old.webp" } : profileUser,
    updateFirst: async (data: Record<string, unknown>) => {
      events.push("db");
      updates.push({ data });
      return { ...profileUser, ...data };
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/services/imageService", () => ({
  ...realImage,
  saveImageAndCreateThumbnail: async () => {
    if (saveFails) throw new Error("sharp failed");
    events.push("save");
    return "new.webp";
  },
  getAvatarUrl: (f: string) => `/api/avatars/${f}`,
  deleteImageFiles: async (f: string) => {
    events.push("delete");
    if (deleteFails) throw new Error("EBUSY");
    deleted.push(f);
  },
}));

const { updateUserAvatarFromUpload, updateUserProfileFields } = await import(
  "@rawkoon/api/services/userProfileService"
);

afterAll(() => {
  mock.module("@rawkoon/api/db/client", () => realDb);
  mock.module("@rawkoon/api/services/imageService", () => realImage);
});

beforeEach(() => {
  deleted.length = 0;
  updates.length = 0;
  events.length = 0;
  saveFails = false;
  deleteFails = false;
  profileUser = { ...baseProfileUser };
});

const updateData = () => (updates[0] as { data: Record<string, unknown> }).data;

const file = { type: "image/png", size: 10 };

describe("updateUserAvatarFromUpload", () => {
  it("keeps the old avatar when saving the new image fails", async () => {
    saveFails = true;
    await expect(updateUserAvatarFromUpload("u1", file)).rejects.toThrow();
    expect(deleted).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("deletes the old avatar only after the new one is saved", async () => {
    const r = await updateUserAvatarFromUpload("u1", file);
    expect(r).toEqual({ ok: true, avatarUrl: "/api/avatars/new.webp" });
    expect(updates).toHaveLength(1);
    expect(deleted).toEqual(["old.webp"]);
    expect(events).toEqual(["save", "db", "delete"]);
  });

  it("still succeeds when deleting the old avatar throws", async () => {
    deleteFails = true;
    const r = await updateUserAvatarFromUpload("u1", file);
    expect(r).toEqual({ ok: true, avatarUrl: "/api/avatars/new.webp" });
  });
});

describe("updateUserProfileFields name sync", () => {
  it("clearing both name fields sticks instead of resurrecting the setup name", async () => {
    const user = await updateUserProfileFields(
      "u1",
      { first_name: "", last_name: "" },
      asUser(profileUser),
    );
    expect(updateData().name).toBe("qa-admin@example.test");
    const mapped = mapUser(user);
    expect(mapped.first_name).toBeNull();
    expect(mapped.last_name).toBeNull();
  });

  it("treats whitespace-only name fields as cleared", async () => {
    profileUser = {
      ...baseProfileUser,
      firstName: "Ada",
      lastName: "Lovelace",
      name: "Ada Lovelace",
    };
    const user = await updateUserProfileFields(
      "u1",
      { first_name: "  ", last_name: " " },
      asUser(profileUser),
    );
    expect(updateData().name).toBe("qa-admin@example.test");
    const mapped = mapUser(user);
    expect(mapped.first_name).toBeNull();
    expect(mapped.last_name).toBeNull();
  });

  it("syncs `name` from the saved first/last parts", async () => {
    profileUser = { ...baseProfileUser, name: "qa-admin@example.test" };
    const user = await updateUserProfileFields(
      "u1",
      { first_name: "Ada", last_name: "Lovelace" },
      asUser(profileUser),
    );
    expect(updateData().name).toBe("Ada Lovelace");
    const mapped = mapUser(user);
    expect(mapped.first_name).toBe("Ada");
    expect(mapped.last_name).toBe("Lovelace");
  });

  it("composes `name` with the stored part on a one-sided update", async () => {
    profileUser = {
      ...baseProfileUser,
      firstName: "Ada",
      lastName: "Lovelace",
      name: "Ada Lovelace",
    };
    await updateUserProfileFields(
      "u1",
      { first_name: "Augusta" },
      asUser(profileUser),
    );
    expect(updateData().name).toBe("Augusta Lovelace");
    // The untouched side is persisted too so the columns stay consistent with `name`.
    expect(updateData().lastName).toBe("Lovelace");
  });

  it("keeps the derived last name when a legacy account saves only first_name", async () => {
    // baseProfileUser is the legacy both-null shape: name="QA Admin", first/last null.
    const user = await updateUserProfileFields(
      "u1",
      { first_name: "Ada" },
      asUser(profileUser),
    );
    expect(updateData().firstName).toBe("Ada");
    expect(updateData().lastName).toBe("Admin");
    expect(updateData().name).toBe("Ada Admin");
    const mapped = mapUser(user);
    expect(mapped.first_name).toBe("Ada");
    expect(mapped.last_name).toBe("Admin");
  });

  it("keeps the derived first name when a legacy account saves only last_name", async () => {
    const user = await updateUserProfileFields(
      "u1",
      { last_name: "Boss" },
      asUser(profileUser),
    );
    expect(updateData().firstName).toBe("QA");
    expect(updateData().lastName).toBe("Boss");
    expect(updateData().name).toBe("QA Boss");
    const mapped = mapUser(user);
    expect(mapped.first_name).toBe("QA");
    expect(mapped.last_name).toBe("Boss");
  });

  it("leaves `name` untouched when no name field is saved", async () => {
    await updateUserProfileFields("u1", { locale: "fr" }, asUser(profileUser));
    expect(updateData()).toEqual({ locale: "fr" });
  });
});

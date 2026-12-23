/**
 * Route tests for /api/quality-profiles.
 *
 * Uses an in-memory stub prisma (not a real PrismaClient) so the suite is
 * fully isolated and never needs DATABASE_URL. Mirrors the downloadsScanner
 * pattern: top-level mock.module() + describe.serial().
 *
 * Auth is controlled by mocking @rawkoon/api/lib/auth (BetterAuth) and
 * prisma.user.findUnique — so the REAL requireUser middleware runs but
 * resolves to our injected fake user. This survives test/index.test.ts
 * pre-loading the entire app because mock.module updates live ESM bindings.
 */
import { describe, it, expect, beforeEach, mock } from "bun:test";
import { Hono } from "hono";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

// ── In-memory stub state ──────────────────────────────────────────────────────

const EPOCH = new Date(0);

let nextProfileId = 1;
let nextFormatId = 100;

type CfRow = {
  id: number;
  name: string;
  conditions: unknown[];
  createdAt: Date;
  updatedAt: Date;
};

type AssignmentRow = {
  qualityProfileId: number;
  customFormatId: number;
  score: number;
  required: boolean;
  forbidden: boolean;
};

type ProfileRow = {
  id: number;
  name: string;
  minResolution: number;
  preferredSources: string[];
  preferredCodecs: string[];
  preferredLanguages: string[];
  preferredSearchLanguage: string | null;
  prioritizedTrackers: string[];
  preferTrackerOverQuality: boolean;
  maxSizeGb: number | null;
  requireHdr: boolean;
  preferHdr: boolean;
  cutoffResolution: number | null;
  minSeeders: number;
  createdAt: Date;
  updatedAt: Date;
};

let profileRows: Map<number, ProfileRow> = new Map();
let assignmentRows: AssignmentRow[] = [];
let formatRows: Map<number, CfRow> = new Map();

let simulateProfileDuplicate = false;
let simulateFkError = false;
let libraryItemsUsingProfile = 0;

// ── Auth state ────────────────────────────────────────────────────────────────

type FakeDbUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isAdmin: boolean | null;
  locale: string | null;
  lastLogin: Date | null;
  createdAt: Date | null;
  lastActivity: Date | null;
  avatarUrl: string | null;
  navPosition: string | null;
} | null;

let injectedDbUser: FakeDbUser = null;

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildProfileWithFormats(profile: ProfileRow) {
  const assignments = assignmentRows.filter(
    (a) => a.qualityProfileId === profile.id,
  );
  return {
    ...profile,
    customFormats: assignments.map((a) => ({
      qualityProfileId: a.qualityProfileId,
      customFormatId: a.customFormatId,
      score: a.score,
      required: a.required,
      forbidden: a.forbidden,
      customFormat: formatRows.get(a.customFormatId) ?? {
        id: a.customFormatId,
        name: "Unknown",
        conditions: [],
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    })),
  };
}

const sqlError = (sqlState: string) =>
  Object.assign(new Error("constraint violated"), { sqlState });

const { db } = fakeDb({
  QualityProfile: {
    all: (q: FakeQuery) => {
      expect(q.orderBy).toEqual([{ field: "name", dir: "asc" }]);
      expect(q.include).toEqual(["customFormats"]);
      return [...profileRows.values()]
        .sort((x, y) => x.name.localeCompare(y.name))
        .map(buildProfileWithFormats);
    },
    first: (q: FakeQuery) => {
      const row = profileRows.get(q.eq.id as number);
      if (!row) return null;
      return q.include.includes("customFormats")
        ? buildProfileWithFormats(row)
        : row;
    },
    create: (data: Omit<ProfileRow, "id" | "createdAt" | "updatedAt">) => {
      if (simulateProfileDuplicate) {
        simulateProfileDuplicate = false;
        throw sqlError("23505");
      }
      const row = {
        id: nextProfileId++,
        ...data,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      };
      profileRows.set(row.id, row);
      return row;
    },
    updateFirst: (data: Partial<ProfileRow>, q: FakeQuery) => {
      const row = profileRows.get(q.eq.id as number);
      if (!row) return null;
      const updated = { ...row, ...data, updatedAt: new Date() };
      profileRows.set(row.id, updated);
      return updated;
    },
    deleteFirst: (q: FakeQuery) => {
      const row = profileRows.get(q.eq.id as number) ?? null;
      if (row) profileRows.delete(row.id);
      return row;
    },
  },
  QualityProfileCustomFormat: {
    createAll: (rows: AssignmentRow[]) => {
      if (simulateFkError) {
        simulateFkError = false;
        throw sqlError("23503");
      }
      assignmentRows.push(...rows);
      return rows;
    },
    deleteAll: (q: FakeQuery) => {
      const before = assignmentRows.length;
      assignmentRows = assignmentRows.filter((a) => !q.matches(a));
      return before - assignmentRows.length;
    },
  },
  LibraryMedia: { count: () => libraryItemsUsingProfile },
});

// The auth middleware still reads the user through Prisma 7.
const prisma = { user: { findUnique: mock(async () => injectedDbUser) } };

// ── Top-level mocks ───────────────────────────────────────────────────────────

mock.module("@rawkoon/api/db", () => ({ prisma }));
mock.module("@rawkoon/api/db/client", () => ({ db }));

mock.module("@rawkoon/api/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        injectedDbUser ? { user: { id: injectedDbUser.id } } : null,
    },
    handler: async () => new Response("", { status: 404 }),
  },
}));

// ── Lazy-import the route ─────────────────────────────────────────────────────

const { qualityProfilesRoutes } = await import("./index");

// Mount at /api/quality-profiles to drive it through the full paths.
const app = new Hono().route("/api/quality-profiles", qualityProfilesRoutes);

// ── Helpers ───────────────────────────────────────────────────────────────────

const ADMIN_DB_USER: FakeDbUser = {
  id: "admin-id",
  email: "admin@test.local",
  firstName: "Admin",
  lastName: null,
  isAdmin: true,
  locale: null,
  lastLogin: null,
  createdAt: EPOCH,
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};

const REGULAR_DB_USER: FakeDbUser = {
  id: "user-id",
  email: "user@test.local",
  firstName: "User",
  lastName: null,
  isAdmin: false,
  locale: null,
  lastLogin: null,
  createdAt: EPOCH,
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};

const BASE_PROFILE = {
  name: "Test Profile",
  min_resolution: 1080,
  preferred_sources: ["WEB-DL"],
  preferred_codecs: ["H.264"],
  require_hdr: false,
  prefer_hdr: false,
};

function req(path: string, init?: RequestInit) {
  return new Request(`http://localhost${path}`, init);
}

function jsonReq(path: string, method: string, body: unknown) {
  return req(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function seedCustomFormat(name: string): CfRow {
  const id = nextFormatId++;
  const row: CfRow = {
    id,
    name,
    conditions: [{ type: "source", operator: "equals", value: "WEB-DL" }],
    createdAt: EPOCH,
    updatedAt: EPOCH,
  };
  formatRows.set(id, row);
  return row;
}

async function createProfile(overrides: Record<string, unknown> = {}) {
  const res = await app.request(
    jsonReq("/api/quality-profiles", "POST", {
      ...BASE_PROFILE,
      ...overrides,
    }),
  );
  return ((await res.json()) as any).profile as { id: number; name: string };
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe.serial("Quality Profiles API", () => {
  beforeEach(() => {
    injectedDbUser = ADMIN_DB_USER;
    nextProfileId = 1;
    nextFormatId = 100;
    profileRows = new Map();
    assignmentRows = [];
    formatRows = new Map();
    simulateProfileDuplicate = false;
    simulateFkError = false;
    libraryItemsUsingProfile = 0;
  });

  it("POST basic profile → 201 with min_seeders default 0 and empty custom_formats", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", BASE_PROFILE),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    const p = body.profile;
    expect(typeof p.id).toBe("number");
    expect(p.name).toBe("Test Profile");
    expect(p.min_seeders).toBe(0);
    expect(Array.isArray(p.custom_formats)).toBe(true);
    expect(p.custom_formats.length).toBe(0);
    expect(p.preferred_search_language).toBeNull();
  });

  it("POST with preferred_search_language → stored and returned", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "FR Search",
        preferred_search_language: "fr",
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.profile.preferred_search_language).toBe("fr");
  });

  it("POST with invalid preferred_search_language → 400", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        preferred_search_language: "VFQ",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("POST with min_seeders + custom_format assignment → 201, correct values in GET", async () => {
    const fmt = seedCustomFormat("WEB-DL Format");
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Seeded Profile",
        min_seeders: 3,
        custom_formats: [
          {
            custom_format_id: fmt.id,
            score: 200,
            required: false,
            forbidden: true,
          },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    const p = body.profile;
    expect(p.min_seeders).toBe(3);
    expect(p.custom_formats.length).toBe(1);
    expect(p.custom_formats[0].custom_format_id).toBe(fmt.id);
    expect(p.custom_formats[0].name).toBe("WEB-DL Format");
    expect(p.custom_formats[0].score).toBe(200);
    expect(p.custom_formats[0].required).toBe(false);
    expect(p.custom_formats[0].forbidden).toBe(true);

    // Verify GET list also reflects the data
    const listRes = await app.request(req("/api/quality-profiles"));
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as any;
    const found = listBody.profiles.find((x: any) => x.id === p.id);
    expect(found).toBeDefined();
    expect(found.min_seeders).toBe(3);
    expect(found.custom_formats[0].score).toBe(200);
    expect(found.custom_formats[0].forbidden).toBe(true);
  });

  it("POST with unknown custom_format_id → 400 unknown custom_format_id", async () => {
    simulateFkError = true;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Bad Format Profile",
        custom_formats: [{ custom_format_id: 999999, score: 1 }],
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error).toContain("unknown custom_format_id");
  });

  it("PUT with custom_formats: [] → clears assignments, min_seeders change persists", async () => {
    const fmt = seedCustomFormat("ClearMe");
    const profile = await createProfile({
      name: "Update Profile",
      min_seeders: 5,
      custom_formats: [{ custom_format_id: fmt.id, score: 100 }],
    });

    const putRes = await app.request(
      jsonReq(`/api/quality-profiles/${profile.id}`, "PUT", {
        ...BASE_PROFILE,
        name: "Update Profile",
        min_seeders: 10,
        custom_formats: [],
      }),
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as any;
    expect(putBody.profile.min_seeders).toBe(10);
    expect(putBody.profile.custom_formats.length).toBe(0);

    // Confirm via GET list
    const listRes = await app.request(req("/api/quality-profiles"));
    const listBody = (await listRes.json()) as any;
    const found = listBody.profiles.find((x: any) => x.id === profile.id);
    expect(found.min_seeders).toBe(10);
    expect(found.custom_formats.length).toBe(0);
  });

  it("PUT omitting custom_formats leaves assignments untouched", async () => {
    const fmt = seedCustomFormat("Sticky");
    const profile = await createProfile({
      name: "Sticky Profile",
      custom_formats: [{ custom_format_id: fmt.id, score: 50 }],
    });

    // PUT without custom_formats field
    const putRes = await app.request(
      jsonReq(`/api/quality-profiles/${profile.id}`, "PUT", {
        ...BASE_PROFILE,
        name: "Sticky Profile",
      }),
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as any;
    // Assignments should be preserved (route only touches when custom_formats is provided)
    expect(putBody.profile.custom_formats.length).toBe(1);
    expect(putBody.profile.custom_formats[0].score).toBe(50);
  });

  it("POST duplicate name → 409", async () => {
    await createProfile({ name: "Dup" });
    simulateProfileDuplicate = true;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Dup",
      }),
    );
    expect(res.status).toBe(409);
  });

  it("returns 401 when unauthenticated", async () => {
    injectedDbUser = null;
    const res = await app.request(req("/api/quality-profiles"));
    expect(res.status).toBe(401);
  });

  it("POST returns 403 when non-admin", async () => {
    injectedDbUser = REGULAR_DB_USER;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", BASE_PROFILE),
    );
    expect(res.status).toBe(403);
  });
});

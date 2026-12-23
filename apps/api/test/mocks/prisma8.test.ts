import { describe, expect, test } from "bun:test";
import { and, not, or } from "@prisma/orm-postgres/orm-client";
import { fakeDb } from "./prisma8";

const rows = [
  { id: 1, title: "Alpha 100%", year: 1999, status: "wanted" },
  { id: 2, title: "Beta", year: 2005, status: "downloaded" },
  { id: 3, title: "Gamma", year: null, status: "wanted" },
];

const { db } = fakeDb({
  LibraryMedia: {
    all: (q: { matches: (r: object) => boolean }) => rows.filter(q.matches),
    first: (q: { matches: (r: object) => boolean }) =>
      rows.find(q.matches) ?? null,
    count: (q: { matches: (r: object) => boolean }) =>
      rows.filter(q.matches).length,
    updateFirst: (data: object, q: { eq: object }) => ({ ...q.eq, ...data }),
  },
});
const Media = db.orm.public.LibraryMedia;
const ids = async (q: { all: () => Promise<{ id: number }[]> }) =>
  (await q.all()).map((r) => r.id);

describe("fakeDb", () => {
  test("evaluates filters on rows", async () => {
    expect(await ids(Media.where({ status: "wanted" }))).toEqual([1, 3]);
    expect(await ids(Media.where((m: any) => m.title.ilike("%A")))).toEqual([
      2, 3,
    ]);
    expect(await ids(Media.where((m: any) => m.title.like("%0\\%")))).toEqual([
      1,
    ]);
    expect(await ids(Media.where((m: any) => m.year.isNull()))).toEqual([3]);
    expect(
      await ids(
        Media.where((m: any) =>
          or(and(m.year.gte(2000), m.id.in([2, 3])), not(m.year.gt(1))),
        ),
      ),
    ).toEqual([2]);
  });

  test("describes the query it received", async () => {
    let seen: any;
    const { db: spy } = fakeDb({
      LibraryMedia: {
        all: (q: unknown) => {
          seen = q;
          return [];
        },
      },
    });
    await spy.orm.public.LibraryMedia.where({ qualityProfileId: 4 })
      .include("qualityProfile")
      .select("id", "listTitle")
      .orderBy((m: any) => m.addedAt.desc())
      .limit(3)
      .all();
    expect(seen).toMatchObject({
      eq: { qualityProfileId: 4 },
      include: ["qualityProfile"],
      select: ["id", "listTitle"],
      orderBy: [{ field: "addedAt", dir: "desc" }],
      limit: 3,
    });
  });

  test("aggregates, writes and arithmetic", async () => {
    expect(
      await Media.where({ status: "wanted" }).aggregate((a: any) => ({
        n: a.count(),
      })),
    ).toEqual({ n: 2 });
    expect(
      await Media.where({ id: 2 }).updateFirst((m: any, { fns }: any) => ({
        year: fns.add(m.year, 1),
      })),
    ).toEqual({ id: 2, year: { add: ["year", 1] } });
  });

  test("rejects what the real client rejects", () => {
    expect(() => Media.where({ nope: 1 })).toThrow();
    expect(() => Media.where({ id: undefined })).toThrow();
    expect(Media.updateFirst({ year: 1 })).rejects.toThrow("needs a where()");
    expect(() => fakeDb({ libraryMedia: {} })).toThrow("unknown model");
  });
});

import type { Kysely } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { DB } from "@rawkoon/api/db/types";

/** Quality profiles with their assigned custom formats, sorted by name. */
export async function profilesWithFormats(
  options: { id?: number | number[]; client?: Kysely<DB> } = {},
) {
  const { client = db, id } = options;
  const profiles = await client
    .selectFrom("qualityProfiles")
    .selectAll()
    .$if(id !== undefined, (q) => q.where("id", "in", [id!].flat()))
    .orderBy("name")
    .execute();
  const links = await client
    .selectFrom("qualityProfileCustomFormats")
    .selectAll()
    .where(
      "qualityProfileId",
      "in",
      profiles.map((p) => p.id),
    )
    .orderBy("id")
    .execute();
  const formats = await client
    .selectFrom("customFormats")
    .selectAll()
    .where(
      "id",
      "in",
      links.map((l) => l.customFormatId),
    )
    .execute();
  const formatById = new Map(formats.map((f) => [f.id, f]));

  return profiles.map((profile) => ({
    ...profile,
    customFormats: links
      .filter((link) => link.qualityProfileId === profile.id)
      .flatMap((link) => {
        const customFormat = formatById.get(link.customFormatId);
        return customFormat ? [{ ...link, customFormat }] : [];
      }),
  }));
}

export type ProfileWithFormats = Awaited<
  ReturnType<typeof profilesWithFormats>
>[number];

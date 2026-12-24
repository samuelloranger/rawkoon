import type { Kysely } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import type { DB } from "@rawkoon/api/db/types";

/** Quality profiles with their assigned custom formats, sorted by name. */
export async function profilesWithFormats(
  options: { id?: number | number[]; client?: Kysely<DB> } = {},
) {
  const { client = db, id } = options;
  const profiles = await client
    .selectFrom("quality_profiles")
    .selectAll()
    .$if(id !== undefined, (q) => q.where("id", "in", [id!].flat()))
    .orderBy("name")
    .execute();
  const links = await client
    .selectFrom("quality_profile_custom_formats")
    .selectAll()
    .where(
      "quality_profile_id",
      "in",
      profiles.map((p) => p.id),
    )
    .orderBy("id")
    .execute();
  const formats = await client
    .selectFrom("custom_formats")
    .selectAll()
    .where(
      "id",
      "in",
      links.map((l) => l.custom_format_id),
    )
    .execute();
  const formatById = new Map(formats.map((f) => [f.id, camelRow(f)]));

  return profiles.map((profile) => ({
    ...camelRow(profile),
    customFormats: links
      .filter((link) => link.quality_profile_id === profile.id)
      .flatMap((link) => {
        const customFormat = formatById.get(link.custom_format_id);
        return customFormat ? [{ ...camelRow(link), customFormat }] : [];
      }),
  }));
}

export type ProfileWithFormats = Awaited<
  ReturnType<typeof profilesWithFormats>
>[number];

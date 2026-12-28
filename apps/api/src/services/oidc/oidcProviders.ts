import { db } from "@rawkoon/api/db/kysely";
import { nowUtc } from "@rawkoon/api/utils";

const columns = [
  "id",
  "slug",
  "name",
  "discoveryUrl",
  "clientId",
  "clientSecret",
  "enabled",
  "iconUrl",
] as const;

const selectProviders = () => db.selectFrom("oidcProviders").select(columns);

export const listOidcProviders = () =>
  selectProviders().orderBy("createdAt").execute();

export const listEnabledOidcProviders = () =>
  selectProviders().where("enabled", "=", true).orderBy("createdAt").execute();

export const findOidcProviderBySlug = (slug: string) =>
  selectProviders().where("slug", "=", slug).executeTakeFirst();

export const findOidcProviderById = (id: string) =>
  selectProviders().where("id", "=", id).executeTakeFirst();

export function createOidcProvider(data: {
  slug: string;
  name: string;
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  enabled: boolean;
  iconUrl: string | null;
}) {
  const now = nowUtc();
  return db
    .insertInto("oidcProviders")
    .values({
      id: crypto.randomUUID(),
      slug: data.slug,
      name: data.name,
      discoveryUrl: data.discoveryUrl,
      clientId: data.clientId,
      clientSecret: data.clientSecret,
      enabled: data.enabled,
      iconUrl: data.iconUrl,
      createdAt: now,
      updatedAt: now,
    })
    .returning(columns)
    .executeTakeFirstOrThrow();
}

export function updateOidcProvider(
  id: string,
  data: {
    name: string;
    discoveryUrl: string;
    clientId: string;
    clientSecret: string;
    enabled: boolean;
    iconUrl?: string | null;
  },
) {
  return db
    .updateTable("oidcProviders")
    .set({
      name: data.name,
      discoveryUrl: data.discoveryUrl,
      clientId: data.clientId,
      clientSecret: data.clientSecret,
      enabled: data.enabled,
      iconUrl: data.iconUrl,
      updatedAt: nowUtc(),
    })
    .where("id", "=", id)
    .returning(columns)
    .executeTakeFirstOrThrow();
}

export const deleteOidcProvider = (id: string) =>
  db
    .deleteFrom("oidcProviders")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();

import { db } from "@rawkoon/api/db/kysely";
import { nowUtc } from "@rawkoon/api/utils";

const columns = [
  "id",
  "slug",
  "name",
  "discovery_url as discoveryUrl",
  "client_id as clientId",
  "client_secret as clientSecret",
  "enabled",
  "icon_url as iconUrl",
] as const;

const selectProviders = () => db.selectFrom("oidc_providers").select(columns);

export const listOidcProviders = () =>
  selectProviders().orderBy("created_at").execute();

export const listEnabledOidcProviders = () =>
  selectProviders().where("enabled", "=", true).orderBy("created_at").execute();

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
    .insertInto("oidc_providers")
    .values({
      id: crypto.randomUUID(),
      slug: data.slug,
      name: data.name,
      discovery_url: data.discoveryUrl,
      client_id: data.clientId,
      client_secret: data.clientSecret,
      enabled: data.enabled,
      icon_url: data.iconUrl,
      created_at: now,
      updated_at: now,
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
    .updateTable("oidc_providers")
    .set({
      name: data.name,
      discovery_url: data.discoveryUrl,
      client_id: data.clientId,
      client_secret: data.clientSecret,
      enabled: data.enabled,
      icon_url: data.iconUrl,
      updated_at: nowUtc(),
    })
    .where("id", "=", id)
    .returning(columns)
    .executeTakeFirstOrThrow();
}

export const deleteOidcProvider = (id: string) =>
  db
    .deleteFrom("oidc_providers")
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();

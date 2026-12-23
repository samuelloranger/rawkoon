import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { nowUtc } from "@rawkoon/api/utils";

export const listOidcProviders = () =>
  db.orm.public.OidcProvider.orderBy((r) => r.createdAt.asc()).all();

export const findOidcProviderBySlug = (slug: string) =>
  db.orm.public.OidcProvider.where({ slug }).first();

export const findOidcProviderById = (id: string) =>
  db.orm.public.OidcProvider.whereUnique({ id }).first();

export function createOidcProvider(data: {
  slug: string;
  name: string;
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  enabled: boolean;
  iconUrl: string | null;
}) {
  const now = new Date(nowUtc());
  return db.orm.public.OidcProvider.create({
    ...data,
    createdAt: now,
    updatedAt: now,
  });
}

export async function updateOidcProvider(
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
  return requireRow(
    await db.orm.public.OidcProvider.whereUnique({ id }).updateFirst({
      ...data,
      updatedAt: new Date(nowUtc()),
    }),
  );
}

export async function deleteOidcProvider(id: string) {
  return requireRow(
    await db.orm.public.OidcProvider.whereUnique({ id }).deleteFirst(),
  );
}

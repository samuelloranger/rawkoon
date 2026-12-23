import { db } from "@rawkoon/api/db/client";

export const findTvUser = (id: string) =>
  db.orm.public.User.whereUnique({ id }).first();

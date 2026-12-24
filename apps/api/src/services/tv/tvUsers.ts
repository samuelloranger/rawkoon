import { findUserById } from "@rawkoon/api/services/account/users";

export const findTvUser = async (id: string) =>
  (await findUserById(id)) ?? null;

import { findUserById } from "@rawkoon/api/services/account/users";

export const findTvUser = (id: string) => findUserById(id);

import type { CodecTypes } from "./contract/contract.d.ts";

/** `Scalars<Models.public_User>` replaces `User`; `Shape<…>` replaces `Prisma.UserGetPayload<…>`. */
export type { Scalars, Shape } from "@prisma/orm-postgres/components/runtime";
export type { Models } from "./contract/contract.d.ts";

/** A JSON column's value, read or written. Accepts Prisma 7 `JsonValue` too. */
export type Json = CodecTypes["pg/jsonb@1"]["output"];

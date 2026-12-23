import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import { loadConfig } from "@rawkoon/api/config";
import type { Contract } from "./contract/contract.d.ts";
import contractJson from "./contract/contract.json" with { type: "json" };

// Optional only under NODE_ENV=test, where an unmocked query then rejects.
const { DATABASE_URL } = loadConfig();

/** Prisma 8 client; converted queries use this one, the rest still use `prisma` from "./index". */
export const db = postgres({
  contract: contractFromJson<Contract>(contractJson),
  ...(DATABASE_URL ? { url: DATABASE_URL } : {}),
});

import { defineConfig as definePostgresConfig } from "@prisma/orm-postgres/config";
import { definePrismaConfig } from "prisma/config";

// Prisma 8 only queries for now; prisma7.config.ts still owns migrations.
const connection = process.env.DATABASE_URL;

export default definePrismaConfig({
  orm: definePostgresConfig({
    contract: "prisma/contract.prisma",
    output: "src/db/contract",
    ...(connection ? { db: { connection } } : {}),
  }),
});

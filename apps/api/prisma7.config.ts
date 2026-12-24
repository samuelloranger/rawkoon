import { defineConfig } from "@prisma/prisma7/config";

// Only the commands that connect need the URL, so an unset one must not fail here.
const url = process.env.DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  ...(url ? { datasource: { url } } : {}),
});

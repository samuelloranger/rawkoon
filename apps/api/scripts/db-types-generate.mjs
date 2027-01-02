#!/usr/bin/env node
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const kyselyCodegen = path.resolve(
  __dirname,
  "..",
  "node_modules",
  ".bin",
  "kysely-codegen",
);
const actualOutPath = path.resolve(__dirname, "..", "src", "db", "types.ts");
const verify = process.argv.includes("--verify");
const outPath = verify
  ? path.resolve(__dirname, "..", "src", "db", "types.ts.tmp")
  : actualOutPath;

const args = [
  "--dialect",
  "postgres",
  "--camel-case",
  "--out-file",
  path.relative(process.cwd(), outPath),
  "--exclude-pattern",
  "_prisma_migrations",
  "--type-mapping",
  JSON.stringify({ int8: "bigint" }),
  "--custom-imports",
  JSON.stringify({
    LibraryMediaStatus: "@rawkoon/shared/types",
    BookEditionStatus: "@rawkoon/shared/types",
  }),
  "--overrides",
  JSON.stringify({
    columns: {
      "library_media.status":
        "ColumnType<LibraryMediaStatus, LibraryMediaStatus | undefined, LibraryMediaStatus>",
      "library_episodes.status":
        "ColumnType<LibraryMediaStatus, LibraryMediaStatus | undefined, LibraryMediaStatus>",
      "book_editions.status":
        "ColumnType<BookEditionStatus, BookEditionStatus | undefined, BookEditionStatus>",
    },
  }),
];

execFileSync(kyselyCodegen, args, { stdio: "inherit" });

let content = fs.readFileSync(outPath, "utf8");
const importHeader = `import type { BookEditionStatus, LibraryMediaStatus } from "@rawkoon/shared/types";\n`;

if (!content.includes(importHeader)) {
  const anchor = 'import type { ColumnType } from "kysely";\n';
  content = content.includes(anchor)
    ? content.replace(anchor, `${anchor}${importHeader}`)
    : `${importHeader}${content}`;
  fs.writeFileSync(outPath, content, "utf8");
  console.log("Injected shared-types import header");
} else {
  console.log("Import header already present");
}

if (verify) {
  const actual = fs.readFileSync(actualOutPath, "utf8");
  if (content !== actual) {
    console.error(
      "Generated types are not up-to-date! Run 'bun run db:types:generate' to update them.",
    );
    fs.unlinkSync(outPath);
    process.exit(1);
  }
  console.log("Generated types are up-to-date!");
  fs.unlinkSync(outPath);
}

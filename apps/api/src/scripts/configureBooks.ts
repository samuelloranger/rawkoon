/**
 * Configure the books feature on an existing install.
 *
 * Sets the library paths, enables the feature flag, and stores the Google
 * Books API key as an ENCRYPTED integration row — the key cannot be written
 * with raw SQL, because normalizeGoogleBooksConfig decrypts whatever it finds
 * and treats a plaintext value as unconfigured.
 *
 * Usage (from the monorepo root):
 *   cd apps/api && bun --env-file=../../.env src/scripts/configureBooks.ts \
 *     --books-path /data/Books \
 *     --audiobooks-path /data/Audiobooks \
 *     --google-key AIza... \
 *     --enable
 *
 * Inside the production container:
 *   docker compose exec rawkoon bun apps/api/src/scripts/configureBooks.ts --status
 *
 * --fix-languages re-derives every stored book's language from its ISBN and
 * corrects rows where the provider's value disagrees. Needed because rows added
 * before the reconciliation existed kept whatever the provider said.
 *
 * Flags are all optional; --status prints the current state and changes nothing.
 */

import { jsonb } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import { db } from "@rawkoon/api/db/kysely";
import { reconcileBookLanguage } from "@rawkoon/shared/utils";
import { encrypt } from "@rawkoon/api/services/crypto";
import { invalidateIntegrationConfigCache } from "@rawkoon/api/services/integrationConfigCache";

const argValue = (name: string): string | null => {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return null;
  const value = process.argv[idx + 1];
  if (!value || value.startsWith("--")) return null;
  return value;
};

const hasFlag = (name: string): boolean => process.argv.includes(`--${name}`);

async function printStatus(): Promise<void> {
  const [app, media, integration, profiles, bookCount] = await Promise.all([
    db
      .selectFrom("app_settings")
      .select("books_enabled")
      .where("id", "=", 1)
      .executeTakeFirst(),
    db
      .selectFrom("media_settings")
      .select([
        "books_library_path",
        "audiobooks_library_path",
        "book_template",
        "audiobook_template",
        "post_processing_enabled",
        "file_operation",
      ])
      .where("id", "=", 1)
      .executeTakeFirst(),
    db
      .selectFrom("integrations")
      .select(["enabled", "config"])
      .where("type", "=", "googlebooks")
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom("book_quality_profiles")
      .select(["id", "name", "kind", "allowed_formats"])
      .orderBy("name", "asc")
      .execute(),
    db
      .selectFrom("library_books")
      .select((eb) => eb.fn.countAll().as("count"))
      .executeTakeFirstOrThrow()
      .then((row) => Number(row.count)),
  ]);

  const cfg = integration?.config as { api_key?: string } | null;

  console.log("Books configuration");
  console.log(`  books_enabled        : ${app?.books_enabled ?? false}`);
  console.log(
    `  books path           : ${media?.books_library_path ?? "(unset)"}`,
  );
  console.log(
    `  audiobooks path      : ${media?.audiobooks_library_path ?? "(unset)"}`,
  );
  console.log(`  book template        : ${media?.book_template ?? "(unset)"}`);
  console.log(
    `  audiobook template   : ${media?.audiobook_template ?? "(unset)"}`,
  );
  console.log(
    `  post-processing      : ${media?.post_processing_enabled ? "on" : "OFF (imports will not run)"}`,
  );
  console.log(`  file operation       : ${media?.file_operation ?? "(unset)"}`);
  console.log(
    `  googlebooks          : ${
      integration
        ? `${integration.enabled ? "enabled" : "disabled"}, key ${cfg?.api_key ? "set" : "MISSING"}`
        : "(no integration row)"
    }`,
  );
  console.log(`  books in library     : ${bookCount}`);
  console.log(`  quality profiles     : ${profiles.length}`);
  for (const p of profiles) {
    console.log(
      `    - ${p.name} [${p.kind}] ${p.allowed_formats.join(" > ") || "(no formats)"}`,
    );
  }
}

/**
 * Correct stored languages against their ISBN registration group.
 *
 * Google Books reports a wrong language often enough to matter, and rows added
 * before ingest-time reconciliation kept the bad value.
 */
async function fixLanguages(apply: boolean): Promise<void> {
  const books = await db
    .selectFrom("library_books")
    .select(["id", "title", "language", "isbn13"])
    .orderBy("id", "asc")
    .execute();

  let changed = 0;
  for (const b of books) {
    const { language, correctedFrom } = reconcileBookLanguage(
      b.language,
      b.isbn13,
    );
    if (!correctedFrom) continue;
    changed++;
    console.log(
      `${apply ? "fixed" : "would fix"}  #${b.id} ${b.title}: ${correctedFrom} -> ${language}`,
    );
    if (apply) {
      await touch(db, "library_books")
        .set({ language })
        .where("id", "=", b.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    }
  }

  console.log(
    changed === 0
      ? `Checked ${books.length} book(s); every language agrees with its ISBN.`
      : `${apply ? "Corrected" : "Would correct"} ${changed} of ${books.length} book(s).`,
  );
}

async function main() {
  if (hasFlag("status")) {
    await printStatus();
    return;
  }

  if (hasFlag("fix-languages")) {
    // --dry-run reports without writing.
    await fixLanguages(!hasFlag("dry-run"));
    return;
  }

  const booksPath = argValue("books-path");
  const audiobooksPath = argValue("audiobooks-path");
  const googleKey = argValue("google-key");
  const enable = hasFlag("enable");
  const disable = hasFlag("disable");

  if (enable && disable) {
    console.error("--enable and --disable are mutually exclusive");
    process.exit(1);
  }

  if (booksPath || audiobooksPath) {
    const paths = {
      ...(booksPath ? { books_library_path: booksPath } : {}),
      ...(audiobooksPath ? { audiobooks_library_path: audiobooksPath } : {}),
    };
    await db
      .insertInto("media_settings")
      .values({ id: 1, ...paths, updated_at: new Date() })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({ ...paths, updated_at: new Date() }),
      )
      .execute();
    if (booksPath) console.log(`Set books library path      → ${booksPath}`);
    if (audiobooksPath)
      console.log(`Set audiobooks library path → ${audiobooksPath}`);
  }

  if (googleKey) {
    // Encrypted with the app's own SECRET_KEY. Rotating SECRET_KEY invalidates
    // this row, and normalizeSecret then treats the integration as unconfigured
    // rather than sending ciphertext as an API key.
    const config = { api_key: encrypt(googleKey) };
    const existing = await db
      .selectFrom("integrations")
      .select("id")
      .where("type", "=", "googlebooks")
      .limit(1)
      .executeTakeFirst();
    if (existing) {
      await db
        .updateTable("integrations")
        .set({ enabled: true, config: jsonb(config), updated_at: new Date() })
        .where("id", "=", existing.id)
        .returning("id")
        .executeTakeFirstOrThrow();
    } else {
      await db
        .insertInto("integrations")
        .values({
          type: "googlebooks",
          enabled: true,
          config: jsonb(config),
          created_at: new Date(),
          updated_at: new Date(),
        })
        .execute();
    }
    invalidateIntegrationConfigCache("googlebooks");
    console.log("Stored Google Books API key (encrypted) and enabled it");
  }

  if (enable || disable) {
    await db
      .insertInto("app_settings")
      .values({ id: 1, books_enabled: enable, updated_at: new Date() })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          books_enabled: enable,
          updated_at: new Date(),
        }),
      )
      .execute();
    console.log(`Set books_enabled → ${enable}`);
  }

  console.log("");
  await printStatus();
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => db.destroy());

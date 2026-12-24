import { db } from "@rawkoon/api/db/kysely";
import { camelRow, toColumns } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import {
  type AppUser,
  findUserById,
} from "@rawkoon/api/services/account/users";
import {
  deleteImageFiles,
  getAvatarUrl,
  saveImageAndCreateThumbnail,
} from "@rawkoon/api/services/imageService";
import {
  resolveUserNameParts,
  validateImageMimeAndSize,
} from "@rawkoon/shared/utils";

export type UserProfileUpdateInput = {
  first_name?: string | null;
  last_name?: string | null;
  locale?: string | null;
  nav_position?: string | null;
};

export type UserProfileUpdateResult =
  { ok: true; user: AppUser } | { ok: false; status: 400 | 401; error: string };

export async function updateUserProfile(
  userId: string,
  input: UserProfileUpdateInput,
): Promise<UserProfileUpdateResult> {
  const { first_name, last_name, locale, nav_position } = input;

  if (
    first_name === undefined &&
    last_name === undefined &&
    locale === undefined &&
    nav_position === undefined
  ) {
    return {
      ok: false,
      status: 400,
      error: "At least one field must be provided",
    };
  }

  if (locale && locale.length > 10) {
    return {
      ok: false,
      status: 400,
      error: "Locale must be 10 characters or less",
    };
  }

  const existing = await findUserById(userId);
  if (!existing) {
    return { ok: false, status: 401, error: "User not found" };
  }

  const user = await updateUserProfileFields(
    userId,
    {
      first_name,
      last_name,
      locale,
      nav_position,
    },
    existing,
  );

  return { ok: true, user };
}

export async function updateUserProfileFields(
  userId: string,
  input: UserProfileUpdateInput,
  existingUser?: AppUser,
): Promise<AppUser> {
  const existing = existingUser ?? (await findUserById(userId));
  if (!existing) {
    throw new Error("User not found");
  }

  const updateData: Partial<{
    firstName: string | null;
    lastName: string | null;
    name: string;
    locale: string | null;
    navPosition: string | null;
  }> = {};

  if (input.first_name !== undefined) {
    updateData.firstName = input.first_name;
  }
  if (input.last_name !== undefined) {
    updateData.lastName = input.last_name;
  }
  // Sync `name` with the saved parts so the mapUser fallback cannot resurrect cleared names.
  if (input.first_name !== undefined || input.last_name !== undefined) {
    // Untouched side falls back to the existing resolved parts (incl. the legacy `name` derivation) and is persisted, so a one-field save cannot lose the derived other part.
    const existingParts = resolveUserNameParts({
      firstName: existing.firstName,
      lastName: existing.lastName,
      name: existing.name,
      email: existing.email,
    });
    if (input.first_name === undefined) {
      updateData.firstName = existingParts.firstName;
    }
    if (input.last_name === undefined) {
      updateData.lastName = existingParts.lastName;
    }
    const parts = resolveUserNameParts({
      firstName:
        input.first_name !== undefined
          ? input.first_name
          : existingParts.firstName,
      lastName:
        input.last_name !== undefined
          ? input.last_name
          : existingParts.lastName,
      name: null,
      email: existing.email,
    });
    updateData.name =
      [parts.firstName, parts.lastName].filter(Boolean).join(" ") ||
      existing.email;
  }
  if (input.locale !== undefined) {
    updateData.locale = input.locale;
  }
  if (input.nav_position !== undefined) {
    updateData.navPosition = input.nav_position;
  }

  if (Object.keys(updateData).length === 0) {
    const row = await db
      .selectFrom("users")
      .selectAll()
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    return camelRow(row);
  }

  return camelRow(
    await touch(db, "users")
      .set(toColumns(updateData))
      .where("id", "=", userId)
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

export async function updateUserAvatarFromUpload(
  userId: string,
  avatar: unknown,
): Promise<{ ok: true; avatarUrl: string } | { ok: false; message: string }> {
  const validationError = validateImageMimeAndSize(
    avatar as { type: string; size?: number },
    { maxSizeBytes: 5 * 1024 * 1024 },
  );
  if (validationError) {
    return { ok: false, message: validationError.error };
  }

  const filename = await saveImageAndCreateThumbnail(avatar as File);
  const avatarUrl = getAvatarUrl(filename);
  const dbUser = await findUserById(userId);
  await touch(db, "users")
    .set({ avatar_url: avatarUrl })
    .where("id", "=", userId)
    .returning("id")
    .executeTakeFirstOrThrow();
  // Only after the new image is saved and referenced, so a failed save never orphans avatarUrl.
  const oldFilename = dbUser?.avatarUrl?.split("/").pop();
  if (oldFilename && oldFilename !== filename) {
    await deleteImageFiles(oldFilename).catch((e) =>
      console.warn("[avatar] could not delete the old avatar:", e),
    );
  }
  return { ok: true, avatarUrl };
}

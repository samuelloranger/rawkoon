import type { User } from "@prisma/client";
import { prisma } from "@rawkoon/api/db";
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
  { ok: true; user: User } | { ok: false; status: 400 | 401; error: string };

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

  const existing = await prisma.user.findUnique({ where: { id: userId } });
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
  existingUser?: User,
): Promise<User> {
  const existing =
    existingUser ?? (await prisma.user.findUnique({ where: { id: userId } }));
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

  return prisma.user.update({
    where: { id: userId },
    data: updateData,
  });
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
  const dbUser = await prisma.user.findFirst({
    where: { id: userId },
  });
  await prisma.user.update({
    where: { id: userId },
    data: { avatarUrl },
  });
  // Only after the new image is saved and referenced, so a failed save never orphans avatarUrl.
  const oldFilename = dbUser?.avatarUrl?.split("/").pop();
  if (oldFilename && oldFilename !== filename) {
    await deleteImageFiles(oldFilename).catch((e) =>
      console.warn("[avatar] could not delete the old avatar:", e),
    );
  }
  return { ok: true, avatarUrl };
}

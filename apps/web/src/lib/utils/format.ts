import i18n from "i18next";
import type { User } from "@rawkoon/shared/types";
import {
  type ByteCount,
  formatFileSize,
  parseByteCount,
} from "@rawkoon/shared/utils";
import { isJellyfinPlaceholderEmail } from "@/lib/jellyfinEmail";

/** A Jellyfin placeholder address is not a name, so it falls through to the caller fallback. */
function nameFromEmail(email: string, fallback: string): string {
  return email && !isJellyfinPlaceholderEmail(email) ? email : fallback;
}

export function formatDisplayName(
  user: User | null | undefined,
  fallback: string = "",
): string {
  if (!user) return fallback;
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
  if (fullName && fullName.trim()) {
    return fullName
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" ");
  }
  return nameFromEmail(user.email, fallback);
}

export function getUserFirstName(
  user: User | null | undefined,
  fallback: string = "",
): string {
  if (!user) return fallback;
  if (user.first_name && user.first_name.trim()) {
    return (
      user.first_name.charAt(0).toUpperCase() +
      user.first_name.slice(1).toLowerCase()
    );
  }
  return nameFromEmail(user.email, fallback);
}

function defaultLanguage(): string {
  return i18n.resolvedLanguage ?? i18n.language ?? "en";
}

/** Decimal file size in the UI language, matching the iOS app. */
export function formatBytes(
  bytes: ByteCount,
  language: string = defaultLanguage(),
): string {
  return formatFileSize(bytes, language);
}

/** Formatted byte size, or `fallback` when the value is blank, zero or invalid. */
export function formatBytesOr(
  value: ByteCount,
  fallback: string,
  language: string = defaultLanguage(),
): string {
  const n = parseByteCount(value);
  return n === null ? fallback : formatFileSize(n, language);
}

export function formatSpeed(bytesPerSecond: number | null | undefined): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

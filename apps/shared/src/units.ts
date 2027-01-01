/**
 * Named units for durations and sizes, so call sites read as policy
 * (`30 * DAY_MS`) instead of arithmetic (`30 * 24 * 60 * 60 * 1000`)
 * and the same constant is not redeclared per file.
 */

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;

export const KIB = 1024;
export const MIB = 1024 * KIB;
export const GIB = 1024 * MIB;

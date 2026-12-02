import type { TFunction } from "i18next";

/**
 * What `useTranslation("common")` returns. libs and components that only call `t`
 * take this instead of a hand-written `(key, opts) => string`, which i18next 27's
 * stricter option typing no longer accepts.
 */
export type Translate = TFunction<"common">;

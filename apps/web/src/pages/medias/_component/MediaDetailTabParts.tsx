import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  TmdbCreditsResponse,
  TmdbWatchProvidersResponse,
} from "@rawkoon/shared/types";
import { UserCircle } from "lucide-react";
import { Eyebrow } from "./LibrarySharedUI";

type InfoTabVariant = "explore" | "library";

function SectionHeading({
  variant,
  children,
}: {
  variant: InfoTabVariant;
  children: ReactNode;
}) {
  if (variant === "library") {
    return <Eyebrow className="mb-2.5">{children}</Eyebrow>;
  }
  return (
    <p className="mb-2.5 text-[10px] font-semibold uppercase tracking-widest text-neutral-500">
      {children}
    </p>
  );
}

export function MediaCastSection({
  cast,
  variant = "library",
}: {
  cast: TmdbCreditsResponse["cast"] | null | undefined;
  variant?: InfoTabVariant;
}) {
  const { t } = useTranslation("common");
  if (!cast || cast.length === 0) return null;
  const ringClass =
    variant === "library"
      ? "ring-1 ring-border-strong transition hover:ring-primary-500/40"
      : "ring-1 ring-neutral-700";
  return (
    <div>
      <SectionHeading variant={variant}>
        {t("medias.detail.cast", "Cast")}
      </SectionHeading>
      <div
        className="flex gap-3 overflow-x-auto pb-1"
        style={{ scrollbarWidth: "none" }}
      >
        {cast.map((member) => (
          <div
            key={member.id}
            className="flex w-[54px] shrink-0 flex-col items-center gap-1"
          >
            {member.profile_url ? (
              <img
                loading="lazy"
                decoding="async"
                src={member.profile_url}
                alt={member.name}
                className={`h-[54px] w-[54px] rounded-full object-cover ${ringClass}`}
              />
            ) : (
              <div
                className={`flex h-[54px] w-[54px] items-center justify-center rounded-full bg-neutral-700 ${variant === "library" ? ringClass : ""}`}
              >
                <UserCircle className="w-7 h-7 text-neutral-500" />
              </div>
            )}
            <p className="line-clamp-2 text-center text-[10px] font-medium leading-tight text-neutral-300">
              {member.name}
            </p>
            {member.character && (
              <p className="line-clamp-1 text-center text-[9px] leading-tight text-neutral-500">
                {member.character}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function MediaWhereToWatchSection({
  providers,
  variant = "library",
}: {
  providers: TmdbWatchProvidersResponse | null | undefined;
  variant?: InfoTabVariant;
}) {
  const { t } = useTranslation("common");
  if (
    !providers ||
    (providers.streaming.length === 0 &&
      providers.free.length === 0 &&
      providers.rent.length === 0 &&
      providers.buy.length === 0)
  ) {
    return null;
  }
  return (
    <div>
      <SectionHeading variant={variant}>
        {t("medias.detail.whereToWatch")}
      </SectionHeading>
      <div className="flex flex-col gap-2">
        {[
          { list: providers.streaming, label: t("medias.detail.stream") },
          { list: providers.free, label: t("medias.detail.free") },
          { list: providers.rent, label: t("medias.detail.rent") },
          { list: providers.buy, label: t("medias.detail.buy") },
        ]
          .filter(({ list }) => list.length > 0)
          .map(({ list, label }) => (
            <div key={label} className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-[11px] text-neutral-500">
                {label}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {list.map((p) => (
                  <img
                    loading="lazy"
                    decoding="async"
                    key={p.id}
                    src={p.logo_url}
                    alt={p.name}
                    title={p.name}
                    className="h-7 w-7 rounded-md object-cover"
                  />
                ))}
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

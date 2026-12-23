import type {
  Condition,
  ModelAccessor,
  ModelCallbackTools,
} from "@prisma/orm-postgres/orm-client";
import { all, and, not, or } from "@prisma/orm-postgres/orm-client";
import { param } from "@prisma/orm-postgres/runtime";
import type { ShelfRules } from "@rawkoon/shared/types";
import { db } from "@rawkoon/api/db/client";
import type { Contract } from "../../db/contract/contract.d.ts";

/** Rules with nothing to select on match nothing, so a blank shelf never swallows the library. */
export function hasRules(rules: ShelfRules | null | undefined): boolean {
  if (!rules) return false;
  return Object.values(rules).some((value) =>
    Array.isArray(value) ? value.length > 0 : value != null,
  );
}

type LibraryMediaFields = ModelAccessor<Contract, "LibraryMedia", "public">;
type LibraryMediaTools = ModelCallbackTools<Contract, "LibraryMedia", "public">;
type RuleCondition = Condition<Contract>;

/** A `where()` callback for library titles, built from one rule set. */
export type RuleFilter = (
  m: LibraryMediaFields,
  tools: LibraryMediaTools,
) => RuleCondition;

/**
 * The title's id list shares an id with the rule's. The ids travel as one text
 * parameter that SQL splits back into an int array, so nothing is spliced into the SQL.
 */
const overlaps = (
  column: LibraryMediaFields["genreIds"],
  ids: number[],
  fns: LibraryMediaTools["fns"],
): RuleCondition =>
  fns.raw`${column} && string_to_array(${ids.join(",")}, ',')::int[]`.returns(
    "pg/bool@1",
  );

/** The "must match" conditions: everything but the `*_none` exclusions. */
function includeConditions(
  rules: ShelfRules,
  m: LibraryMediaFields,
  { fns }: LibraryMediaTools,
): RuleCondition[] {
  const c: RuleCondition[] = [];
  const any = (column: LibraryMediaFields["genreIds"], ids?: number[]) => {
    if (ids?.length) c.push(overlaps(column, ids, fns));
  };
  if (rules.types?.length) c.push(m.type.in(rules.types));
  any(m.genreIds, rules.genres_any);
  any(m.keywordIds, rules.keywords_any);
  any(m.companyIds, rules.companies_any);
  any(m.networkIds, rules.networks_any);
  if (rules.tmdb_collection != null) {
    c.push(m.tmdbCollectionId.eq(rules.tmdb_collection));
  }
  if (rules.year_min != null) c.push(m.year.gte(rules.year_min));
  if (rules.year_max != null) c.push(m.year.lte(rules.year_max));
  if (rules.votes_min != null) c.push(m.voteCount.gte(rules.votes_min));
  if (rules.rating_min != null) c.push(m.voteAverage.gte(rules.rating_min));
  if (rules.certifications?.length) {
    c.push(
      fns.raw`upper(${m.certification}) = ANY(${param(
        rules.certifications.map((r) => r.toUpperCase()),
        { codecId: "pg/text-array@1" },
      )})`.returns("pg/bool@1"),
    );
  }
  return c;
}

/** The exclusion tests, any one of which removes a title. */
function excludeConditions(
  rules: ShelfRules,
  m: LibraryMediaFields,
  { fns }: LibraryMediaTools,
): RuleCondition[] {
  const c: RuleCondition[] = [];
  if (rules.genres_none?.length) {
    c.push(overlaps(m.genreIds, rules.genres_none, fns));
  }
  if (rules.keywords_none?.length) {
    c.push(overlaps(m.keywordIds, rules.keywords_none, fns));
  }
  return c;
}

/**
 * WHERE for the titles the rules select. Titles whose facts haven't been fetched
 * never match: their empty arrays would otherwise pass every `*_none` rule.
 */
export function rulesWhere(
  rules: ShelfRules,
  mode: "matches" | "excluded" = "matches",
): RuleFilter {
  return (m, tools) => {
    const parts: RuleCondition[] = [
      m.factsFetchedAt.isNotNull(),
      ...includeConditions(rules, m, tools),
    ];
    const none = excludeConditions(rules, m, tools);
    if (mode === "matches") {
      parts.push(...none.map((cond) => not(cond)));
    } else {
      // An excluded title passes every include rule but trips an exclusion
      parts.push(none.length ? or(...none) : not(all()));
    }
    return and(...parts);
  };
}

export interface RuleMatchRow {
  id: number;
  tmdb_id: number;
  type: string;
  title: string;
  year: number | null;
  poster_url: string | null;
  overrides: unknown;
  genre_ids: number[];
  keyword_ids: number[];
  company_ids: number[];
  network_ids: number[];
  tmdb_collection_id: number | null;
  certification: string | null;
  vote_count: number | null;
  vote_average: number | null;
}

/** Library titles the rules select (or, for `excluded`, that a `*_none` rule removed), best-known first. */
export async function findRuleTitles(
  rules: ShelfRules,
  mode: "matches" | "excluded",
  limit?: number,
): Promise<RuleMatchRow[]> {
  if (!hasRules(rules)) return [];
  const query = db.orm.public.LibraryMedia.where(rulesWhere(rules, mode))
    .orderBy([(r) => r.voteCount.desc({ nulls: "last" }), (r) => r.id.asc()])
    .select(
      "id",
      "tmdbId",
      "type",
      "title",
      "year",
      "posterUrl",
      "overrides",
      "genreIds",
      "keywordIds",
      "companyIds",
      "networkIds",
      "tmdbCollectionId",
      "certification",
      "voteCount",
      "voteAverage",
    );
  const rows = await (limit != null ? query.limit(limit) : query).all();
  return rows.map((r) => ({
    id: r.id,
    tmdb_id: r.tmdbId,
    type: r.type,
    title: r.title,
    year: r.year,
    poster_url: r.posterUrl,
    overrides: r.overrides,
    genre_ids: [...r.genreIds],
    keyword_ids: [...r.keywordIds],
    company_ids: [...r.companyIds],
    network_ids: [...r.networkIds],
    tmdb_collection_id: r.tmdbCollectionId,
    certification: r.certification,
    vote_count: r.voteCount,
    vote_average: r.voteAverage,
  }));
}

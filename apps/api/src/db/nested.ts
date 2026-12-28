import {
  AliasNode,
  ColumnNode,
  type Expression,
  IdentifierNode,
  type RawBuilder,
  ReferenceNode,
  SelectQueryNode,
  type ShallowDehydrateObject,
  type Simplify,
  sql,
} from "kysely";

/**
 * Kysely's own versions name the JSON keys after the snake_case columns, which
 * CamelCasePlugin leaves alone inside JSON. These write the keys as selected.
 * Build the subquery from `eb`: one built from `db` has already lost those names.
 * Dates and bigints come back as JSON values: text and numbers.
 */
export const jsonArrayFrom = <O>(query: Expression<O>) =>
  sql<
    Simplify<ShallowDehydrateObject<O>>[]
  >`(select coalesce(json_agg(${jsonRow(query)}), '[]') from ${query} as agg)`;

/** The subquery must return at most one row. */
export const jsonObjectFrom = <O>(
  query: Expression<O>,
): RawBuilder<Simplify<ShallowDehydrateObject<O>> | null> =>
  sql`(select ${jsonRow(query)} from ${query} as agg)`;

function jsonRow(query: Expression<unknown>) {
  const node = query.toOperationNode();
  const selections = (SelectQueryNode.is(node) && node.selections) || [];
  if (selections.length === 0) throw new Error("Nested query selects nothing");
  const fields = selections.flatMap(({ selection }) => {
    const name = selectedName(selection);
    return [sql.lit(name), sql.ref(`agg.${name}`)];
  });
  return sql`json_build_object(${sql.join(fields)})`;
}

function selectedName(node: { kind: string }): string {
  if (ReferenceNode.is(node as ReferenceNode))
    return selectedName((node as ReferenceNode).column);
  if (ColumnNode.is(node as ColumnNode))
    return (node as ColumnNode).column.name;
  if (AliasNode.is(node as AliasNode)) {
    const { alias } = node as AliasNode;
    if (IdentifierNode.is(alias)) return alias.name;
  }
  throw new Error("A nested query needs named columns, not selectAll()");
}

import { ColRef } from "./column.ts";

export type SqlValue = string | number | bigint | boolean | Date | null | readonly unknown[] | Record<string, unknown> | ColRef<any, any, any, any> | SqlQuery<any>;

/** Raw typed SQL: the Row type is what the caller asserts the statement returns. */
export class SqlQuery<Row = unknown> {
  declare readonly $row: Row;
  constructor(readonly text: string, readonly params: readonly unknown[]) {}
}

export function sql<Row = unknown>(strings: TemplateStringsArray, ...values: SqlValue[]): SqlQuery<Row> {
  let text = strings[0] ?? "";
  const params: unknown[] = [];
  values.forEach((v, i) => {
    if (v instanceof ColRef) text += v.sql;
    else if (v instanceof SqlQuery) {
      const off = params.length;
      text += v.text.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + off}`);
      params.push(...v.params);
    } else { params.push(v); text += `$${params.length}`; }
    text += strings[i + 1] ?? "";
  });
  return new SqlQuery<Row>(text, params);
}

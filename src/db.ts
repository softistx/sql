import type { AnyTable } from "./column.ts";
import { FindQuery, type CheckWith, type FindRow, type Relations, type WithArg } from "./relations.ts";
import { InsertQuery, SelectStart, UpdateQuery } from "./query.ts";
import type { SqlQuery } from "./sql.ts";
import type { ColRef } from "./column.ts";

export function createDb<R extends Relations>(relations: R) {
  return {
    select<F extends Record<string, ColRef<any, any, any, any>> | undefined = undefined>(fields?: F) { return new SelectStart(fields as F); },
    insert<T extends AnyTable>(t: T) { return new InsertQuery(t); },
    update<T extends AnyTable>(t: T) { return new UpdateQuery(t); },
    find<T extends AnyTable, W extends WithArg<R, T> = {}>(t: T, opts?: { with?: W & CheckWith<R, T, W> }): FindQuery<FindRow<R, T, W>> {
      const names = Object.keys(opts?.with ?? {});
      return new FindQuery(`select "${t.$name}".* from "${t.$name}"${names.length ? ` /* with ${names.join(", ")} (json_agg lateral joins, not emitted in spike) */` : ""}`);
    },
    async execute<Row>(_q: SqlQuery<Row>): Promise<Row[]> { return []; },
    relations,
  };
}
export type Db<R extends Relations> = ReturnType<typeof createDb<R>>;

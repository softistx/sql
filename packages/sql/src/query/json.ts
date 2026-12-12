import { z } from 'zod';
import { UsageError } from '../errors';
import type { ColRef } from '../schema';
import { type ParamCtx, qualified } from './context';
import { Computed } from './expr';
import { stringifyJson } from './json-text';

type JsonCol<T> = ColRef<unknown, string, T, boolean>;
type Obj<T> = NonNullable<T>;
type Key<T> = keyof Obj<T> & (string | number);
type DeepPartial<T> = T extends readonly (infer U)[]
	? readonly DeepPartial<U>[]
	: T extends object
		? { [K in keyof T]?: DeepPartial<T[K]> }
		: T;

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

function keyLiteral(key: string | number): string {
	if (typeof key === 'number') {
		if (!Number.isInteger(key))
			throw new UsageError(`Invalid array index ${key}`);
		return String(key);
	}
	return literal(key);
}

/** A PostgreSQL text array literal: `'{"a","b"}'`. */
function pathLiteral(path: readonly (string | number)[]): string {
	const items = path.map(
		(k) => `"${String(k).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`,
	);
	return literal(`{${items.join(',')}}`);
}

function subSchema(schema: z.ZodType, key: string | number): z.ZodType {
	if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
		return subSchema(schema.unwrap() as z.ZodType, key);
	if (schema instanceof z.ZodObject) {
		const shape = schema.shape as Record<string, z.ZodType>;
		return shape[String(key)] ?? z.unknown();
	}
	if (schema instanceof z.ZodArray) return schema.element as z.ZodType;
	return z.unknown();
}

function pathSchema(
	schema: z.ZodType,
	path: readonly (string | number)[],
): z.ZodType {
	return path.reduce<z.ZodType>((s, k) => subSchema(s, k), schema);
}

const asJson = (value: unknown, ctx: ParamCtx): string =>
	`${ctx.push(stringifyJson(value))}::text::jsonb`;

/** `column -> 'key'`: the JSON value at a key (or array index), `null` when absent. */
export function jsonGet<T, K extends Key<T>>(
	column: JsonCol<T>,
	key: K,
): Computed<Obj<T>[K] | null> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} -> ${keyLiteral(key)}`,
		(columnSchema) => pathSchema(columnSchema(column), [key]).nullable(),
	);
}

/** `column ->> 'key'`: the value at a key as text, `null` when absent. */
export function jsonText<T>(
	column: JsonCol<T>,
	key: Key<T>,
): Computed<string | null> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} ->> ${keyLiteral(key)}`,
		() => z.string().nullable(),
	);
}

/** `column #> '{a,b}'`: the JSON value at a path of two or three keys. */
export function jsonPath<T, K1 extends Key<T>, K2 extends Key<Obj<T>[K1]>>(
	column: JsonCol<T>,
	path: readonly [K1, K2],
): Computed<Obj<Obj<T>[K1]>[K2] | null>;
export function jsonPath<
	T,
	K1 extends Key<T>,
	K2 extends Key<Obj<T>[K1]>,
	K3 extends Key<Obj<Obj<T>[K1]>[K2]>,
>(
	column: JsonCol<T>,
	path: readonly [K1, K2, K3],
): Computed<Obj<Obj<Obj<T>[K1]>[K2]>[K3] | null>;
export function jsonPath(
	column: JsonCol<unknown>,
	path: readonly (string | number)[],
): Computed<unknown> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} #> ${pathLiteral(path)}`,
		(columnSchema) => pathSchema(columnSchema(column), path).nullable(),
	);
}

/** `column #>> '{a,b}'`: the value at a path as text, `null` when absent. */
export function jsonPathText<T>(
	column: JsonCol<T>,
	path: readonly [Key<T>, ...(string | number)[]],
): Computed<string | null> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} #>> ${pathLiteral(path)}`,
		() => z.string().nullable(),
	);
}

/** `column @> value`: the column contains the (partial) value. */
export function jsonContains<T>(
	column: JsonCol<T>,
	value: DeepPartial<Obj<T>>,
): Computed<boolean> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} @> ${asJson(value, ctx)}`,
		() => z.boolean(),
	);
}

/** `column <@ value`: the column is contained in the value. */
export function jsonContainedBy<T>(
	column: JsonCol<T>,
	value: Obj<T>,
): Computed<boolean> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} <@ ${asJson(value, ctx)}`,
		() => z.boolean(),
	);
}

/** `column ? 'key'`: the key exists at the top level. */
export function jsonHasKey<T>(
	column: JsonCol<T>,
	key: keyof Obj<T> & string,
): Computed<boolean> {
	return new Computed(
		(ctx) => `jsonb_exists(${qualified(column, ctx)}, ${literal(key)})`,
		() => z.boolean(),
	);
}

const keyArray = (keys: readonly string[]): string =>
	`array[${keys.map(literal).join(', ')}]::text[]`;

/** `column ?| keys`: at least one of the keys exists. */
export function jsonHasAnyKey<T>(
	column: JsonCol<T>,
	keys: readonly (keyof Obj<T> & string)[],
): Computed<boolean> {
	return new Computed(
		(ctx) => `jsonb_exists_any(${qualified(column, ctx)}, ${keyArray(keys)})`,
		() => z.boolean(),
	);
}

/** `column ?& keys`: every key exists. */
export function jsonHasAllKeys<T>(
	column: JsonCol<T>,
	keys: readonly (keyof Obj<T> & string)[],
): Computed<boolean> {
	return new Computed(
		(ctx) => `jsonb_exists_all(${qualified(column, ctx)}, ${keyArray(keys)})`,
		() => z.boolean(),
	);
}

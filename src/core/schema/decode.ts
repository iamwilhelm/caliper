// NOTE KTD2 — one decode helper for every boundary shape. Effect Schema does the
// structural work; this wrapper (1) rejects excess properties, which is how "a
// binding carries no predicate/callback" and "a profile has no observed
// provenance" become mechanical facts rather than prose (R8/AC4/AC6), and
// (2) turns the ParseError into the core's Result with the FIRST issue path so
// a blocking diagnostic stays readable (KTD2 pitfall: TreeFormatter output is
// long; the path is what a reader acts on).
import * as ParseResult from "effect/ParseResult";
import * as Schema from "effect/Schema";
import { err, ok, type Result } from "../result";

export type SchemaError = { readonly kind: "schema"; readonly path: string; readonly message: string };

export function decodeWith<A, I>(schema: Schema.Schema<A, I>): (input: unknown) => Result<A, SchemaError> {
  const decode = Schema.decodeUnknownEither(schema, { onExcessProperty: "error", errors: "first" });
  return (input) => {
    const res = decode(input);
    if (res._tag === "Right") return ok(res.right);
    const issues = ParseResult.ArrayFormatter.formatErrorSync(res.left);
    const first = issues[0];
    return err({
      kind: "schema",
      path: first ? first.path.map(String).join(".") : "",
      message: first ? first.message : ParseResult.TreeFormatter.formatErrorSync(res.left),
    });
  };
}

/** Non-empty trimmed string — the boundary's default for identifiers and meanings. */
export const NonEmptyString = Schema.String.pipe(Schema.filter((s) => s.trim().length > 0, { message: () => "must be non-empty" }));

export const Sha256Hex = Schema.String.pipe(Schema.pattern(/^[0-9a-f]{64}$/, { message: () => "must be a sha256 hex string" }));

/** Finite number: NaN/±Infinity never enter the core as values (IT2). */
export const FiniteNumber = Schema.Number.pipe(Schema.filter((n) => Number.isFinite(n), { message: () => "must be finite" }));

export const NonNegativeInteger = Schema.Number.pipe(
  Schema.filter((n) => Number.isInteger(n) && n >= 0, { message: () => "must be a non-negative integer" }),
);

export const PositiveInteger = Schema.Number.pipe(
  Schema.filter((n) => Number.isInteger(n) && n > 0, { message: () => "must be a positive integer" }),
);

export const SCHEMA_VERSION = "1";
export const SchemaVersion = Schema.Literal(SCHEMA_VERSION);

/**
 * Mutable array schema. Effect emits `readonly T[]` for `Schema.Array`; the package's
 * public types use plain `T[]` so callers (and the tests) can hand values to ordinary
 * mutable-typed parameters without casting. Decoded values are still never mutated by
 * the core.
 */
export const Arr = <S extends Schema.Schema.Any>(item: S) => Schema.mutable(Schema.Array(item));

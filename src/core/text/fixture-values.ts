// NOTE SIS-1819 U7 / KTD9 / ADR-0094:D93 (PA-27) — a `{ fixture }` value reads a field of the ONE row of a table of the
// fixture the capture's state uses, received as ADR-0094:D81's records are (ADR-0092:D4). One row needs no lookup, so a
// path never becomes a query. Resolved once per capture: under `for_each` every scope element sees the same row, never
// its own record re-read. No tables, no such table, no row and an unresolved path are `subject-missing`; several rows
// `subject-ambiguous` (never the first row's value). Each failure names the table and the path.
import { UnverifiedReason } from "../enums";
import { readPath, type FixtureTables } from "../each/keys";
import { unavailable, type OperatorOutcome } from "../operators/outcome";
import type { FixtureValues } from "../operators/registry";
import { err, ok, type Result } from "../result";
import { fixtureReadKey, type FixtureRead } from "./text-shape";

export function resolveFixtureValues(reads: readonly FixtureRead[], tables: FixtureTables | undefined, fixture_id: string): Result<FixtureValues, OperatorOutcome> {
  const values: Record<string, unknown> = {};
  for (const read of reads) {
    const name = `${read.table}.${read.field.join(".")}`;
    const missing = (detail: string) => err(unavailable(UnverifiedReason.SubjectMissing, `fixture field ${name}: ${detail} (ADR-0094:D93)`));
    const table = tables?.[fixture_id]?.[read.table];
    if (tables === undefined) return missing("the run received no fixture tables");
    if (table === undefined) return missing(`fixture "${fixture_id}" holds no table "${read.table}"`);
    const [row, ...more] = table;
    if (row === undefined) return missing(`table "${read.table}" holds no row`);
    if (more.length > 0) return err(unavailable(UnverifiedReason.SubjectAmbiguous, `fixture field ${name}: table "${read.table}" holds ${table.length} rows; a fixture value reads a table of one row (ADR-0094:D93)`));
    const v = readPath(row, read.field);
    if (!v.ok) return missing(`the path ${read.field.join(".")} does not resolve: ${v.error.detail}`);
    values[fixtureReadKey(read)] = v.value;
  }
  return ok(values);
}

// NOTE SIS-1817 KTD9 / ADR-0094:D81 — a scope element's key is the value of its `data-design-key` attribute, and
// that name is fixed: the engine reads no product schema to learn it. The DVL compiler includes this attribute
// for each keyed subject even when the rest of the capture is projected.
import { err, ok, type Result } from "../result";
import type { SubjectKey } from "../schema/binding-schema";
import type { ObservedElement } from "../schema/snapshot-schema";

/** The one attribute a scope element's key is read from (ADR-0094:D81). */
export const KEY_ATTRIBUTE = "data-design-key";

/** The element's key, or undefined when it carries no `data-design-key` attribute. Compared by exact string equality. */
export function elementKeyOf(el: ObservedElement): string | undefined {
  return el.attributes?.[KEY_ATTRIBUTE];
}

// ------------------------------------------------------------------ record paths (ADR-0094:D81, ADR-0094:D-legacy-1)

/** The fixture records a run receives: per fixture id, per table, its rows (plan-0650 KTD8). */
export type FixtureTables = Readonly<Record<string, Readonly<Record<string, readonly unknown[]>>>>;

/** Why a path did not reach a value. Each is unresolved: a read through it is `subject-missing` (ADR-0094:D82). */
export enum PathProblem {
  NoSuchKey = "no-such-key",
  NotAnObject = "not-an-object",
  NotJson = "not-json",
  ArrayMidPath = "array-mid-path",
}

export type PathFailure = { readonly problem: PathProblem; readonly detail: string };

/**
 * NOTE ADR-0094:D81 / ADR-0094:D-legacy-1 — a path is a column, then object keys. When the value reached is a string
 * and steps remain, it is parsed as JSON text and descended into (a body, then a call's `arguments` inside it). An
 * array met mid-path is unresolved: no step is an index, a wildcard or a filter, so the path never grows into a query.
 */
export function readPath(record: unknown, field: readonly string[]): Result<unknown, PathFailure> {
  let current: unknown = record;
  for (const [i, step] of field.entries()) {
    const at = field.slice(0, i).join(" → ") || "the record";
    if (typeof current === "string") {
      try {
        current = JSON.parse(current) as unknown;
      } catch {
        return err({ problem: PathProblem.NotJson, detail: `${at} is a string that is not JSON text, so "${step}" cannot be read from it` });
      }
    }
    if (Array.isArray(current)) return err({ problem: PathProblem.ArrayMidPath, detail: `${at} is an array; a path takes no index (ADR-0094:D81)` });
    if (typeof current !== "object" || current === null) return err({ problem: PathProblem.NotAnObject, detail: `${at} is not an object, so "${step}" cannot be read from it` });
    if (!Object.prototype.hasOwnProperty.call(current, step)) return err({ problem: PathProblem.NoSuchKey, detail: `${at} has no key "${step}"` });
    current = (current as Readonly<Record<string, unknown>>)[step];
  }
  return ok(current);
}

// ------------------------------------------------------------------ matching (ADR-0094:D81)

/** ADR-0094:D81's four reported problems, and the records-unavailable case (plan-0650 KTD8). Each is a run diagnostic code. */
export enum KeyProblem {
  MissingAttribute = "key:missing-attribute",
  NoRecord = "key:no-record",
  SharedByElements = "key:shared-by-elements",
  SharedByRecords = "key:shared-by-records",
  RecordsUnavailable = "key:records-unavailable",
}

/** One scope element's record, or why it has none. */
export enum MatchKind {
  Matched = "matched",
  /** The element carries no key, or its key matches no record, or the run has no records: `subject-missing`. */
  Missing = "missing",
  /** The key is shared by two elements or two records: `subject-ambiguous`. */
  Ambiguous = "ambiguous",
}

export type KeyMatch =
  | { readonly kind: MatchKind.Matched; readonly key: string; readonly record: unknown }
  | { readonly kind: MatchKind.Missing | MatchKind.Ambiguous; readonly detail: string };

/** A reported problem: the subject, the element (1-based position in document order) and the key, when it has one. */
export type KeyReport = { readonly problem: KeyProblem; readonly subject: string; readonly position: number; readonly key?: string; readonly message: string };

export type KeyMatching = { readonly matches: readonly KeyMatch[]; readonly reports: readonly KeyReport[] };

/** The record's key: the value at `field` when it is a string; any other value, or an unresolved path, is no key. */
function recordKeyOf(record: unknown, field: readonly string[]): string | undefined {
  const value = readPath(record, field);
  return value.ok && typeof value.value === "string" ? value.value : undefined;
}

/**
 * NOTE ADR-0094:D81 — each scope element is matched with the ONE record whose key equals its attribute, by exact string
 * equality (no trimming, no case folding). Every problem is reported, and none skips the element: only a rule that
 * reads the record is left unjudged there. A key two records share is ambiguous; taking the first would let the
 * wrong record decide. `records` undefined is "records unavailable", never an empty table (which would report every
 * key as matching no record).
 */
export function matchKeys(subject: string, elements: readonly ObservedElement[], records: readonly unknown[] | undefined, key: SubjectKey): KeyMatching {
  const elementKeys = elements.map(elementKeyOf);
  const holders = new Map<string, number[]>();
  elementKeys.forEach((k, i) => {
    if (k !== undefined) holders.set(k, [...(holders.get(k) ?? []), i + 1]);
  });
  const byKey = new Map<string, unknown[]>();
  for (const record of records ?? []) {
    const k = recordKeyOf(record, key.field);
    if (k !== undefined) byKey.set(k, [...(byKey.get(k) ?? []), record]);
  }
  const reports: KeyReport[] = [];
  const report = (problem: KeyProblem, position: number, k: string | undefined, message: string) => reports.push({ problem, subject, position, ...(k === undefined ? {} : { key: k }), message: `subject "${subject}": ${message}` });
  const matches = elementKeys.map((k, i): KeyMatch => {
    const position = i + 1;
    if (k === undefined) {
      report(KeyProblem.MissingAttribute, position, undefined, `element ${position} carries no ${KEY_ATTRIBUTE} attribute`);
      return { kind: MatchKind.Missing, detail: `element ${position} carries no ${KEY_ATTRIBUTE} attribute, so it has no record` };
    }
    const sharers = holders.get(k) ?? [];
    if (sharers.length > 1 && sharers[0] === position) report(KeyProblem.SharedByElements, position, k, `key "${k}" is carried by elements ${sharers.join(", ")}`);
    const found = records === undefined ? undefined : (byKey.get(k) ?? []);
    if (found !== undefined && found.length === 0) report(KeyProblem.NoRecord, position, k, `element ${position}'s key "${k}" matches no record of table "${key.table}"`);
    if (found !== undefined && found.length > 1 && sharers[0] === position) report(KeyProblem.SharedByRecords, position, k, `key "${k}" is held by ${found.length} records of table "${key.table}"`);
    if (sharers.length > 1) return { kind: MatchKind.Ambiguous, detail: `key "${k}" is shared by elements ${sharers.join(", ")}` };
    if (found === undefined) return { kind: MatchKind.Missing, detail: `no records of table "${key.table}" reached the run` };
    const [only, ...more] = found;
    if (only === undefined) return { kind: MatchKind.Missing, detail: `key "${k}" matches no record of table "${key.table}"` };
    if (more.length > 0) return { kind: MatchKind.Ambiguous, detail: `key "${k}" is held by ${found.length} records of table "${key.table}"` };
    return { kind: MatchKind.Matched, key: k, record: only };
  });
  return { matches, reports };
}

/** The records of a keyed subject's table for one fixture, or undefined when the run received none (KTD8). */
export function recordsFor(tables: FixtureTables | undefined, fixtureId: string, key: SubjectKey): readonly unknown[] | undefined {
  return tables?.[fixtureId]?.[key.table];
}

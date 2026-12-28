// NOTE SIS-1819 U5 / U7 / KTD9 — what the three text operators share at run time: the one element a subject resolves to
// in a capture, the text it shows (`rendered_text`, under the facts the rule's capability names, as named-region-text@1
// reads them; never `text_content`, which counts text the reader cannot see, ADR-0094:PA-24), and the runtime value of
// a match (a quote as written, a record or fixture field the evaluator resolved, then its one change). Every failure to
// read is an `unavailable` outcome with its typed reason, never a pass (ADR-0094:D5).
import { UnverifiedReason } from "../enums";
import { unavailable, type OperatorOutcome } from "../operators/outcome";
import type { OperatorObservation } from "../operators/registry";
import { err, ok, type Result } from "../result";
import type { ObservedElement, Snapshot } from "../schema/snapshot-schema";
import { applyChange, ChangeKind } from "./changes";
import { matches, MatchMode, type MatchResult } from "./match";
import { fixtureReadKey } from "./text-shape";
import { ValueSourceKind, type Match, type ValueSource } from "./value-source";

/** ADR-0094:PA-24 — a region text above this is refused rather than searched without bound (plan-0652 U5). */
export const MAX_REGION_TEXT = 100_000;

export const snapshotOf = (obs: OperatorObservation): Snapshot => (obs.kind === "transition" ? obs.after : obs.snapshot);

/** A subject's elements in this capture (scoped under for_each), or the reason they cannot be read. */
export function elementsOf(snapshot: Snapshot, id: string): Result<readonly ObservedElement[], OperatorOutcome> {
  const s = snapshot.subjects.find((x) => x.semantic_id === id);
  if (s === undefined) return err(unavailable(UnverifiedReason.SubjectMissing, `subject "${id}" is not in the snapshot`));
  if (s.elements.length !== s.resolved_count) return err(unavailable(UnverifiedReason.SubjectMissing, `"${id}" reports ${s.resolved_count} matches but carries ${s.elements.length} element payloads (incomplete observation)`));
  return ok(s.elements);
}

/** The one element a subject resolves to: zero is `subject-missing`, several `subject-ambiguous`. */
export function soleElement(snapshot: Snapshot, id: string): Result<ObservedElement, OperatorOutcome> {
  const els = elementsOf(snapshot, id);
  if (!els.ok) return els;
  const [el, ...rest] = els.value;
  if (el === undefined) return err(unavailable(UnverifiedReason.SubjectMissing, `"${id}" resolved 0 elements; expected one`));
  if (rest.length > 0) return err(unavailable(UnverifiedReason.SubjectAmbiguous, `"${id}" resolved ${els.value.length} elements; expected one`));
  return ok(el);
}

/** The element's rendered text, or `subject-missing` when the collector recorded none. */
export function renderedText(el: ObservedElement, id: string): Result<string, OperatorOutcome> {
  const t = el.text.rendered_text;
  if (t === undefined) return err(unavailable(UnverifiedReason.SubjectMissing, `"${id}" has no recorded rendered_text`));
  if (t.length > MAX_REGION_TEXT) return err(unavailable(UnverifiedReason.CapabilityUnsupported, `"${id}"'s text is ${t.length} characters, above the ${MAX_REGION_TEXT} the outline searches (plan-0652 U5)`));
  return ok(t);
}

/** The field a source reads, as a failure names it. */
const fieldName = (source: ValueSource): string => {
  switch (source.kind) {
    case ValueSourceKind.Record:
      return `record field ${source.path.join(".")}`;
    case ValueSourceKind.Fixture:
      return `fixture field ${source.table}.${source.field.join(".")}`;
    case ValueSourceKind.Quote:
    case ValueSourceKind.NoNumbers:
      return "value";
  }
};

/** The value the evaluator resolved for one record path or fixture field, or `subject-missing` when it did not. */
function resolved(source: ValueSource, path: readonly string[], obs: OperatorObservation): Result<unknown, OperatorOutcome> {
  if (source.kind === ValueSourceKind.Record) {
    const key = path.join(".");
    const values = obs.record_values;
    if (values === undefined || !(key in values)) return err(unavailable(UnverifiedReason.SubjectMissing, `record field ${key} was not resolved for this element (ADR-0094:D82)`));
    return ok(values[key]);
  }
  if (source.kind === ValueSourceKind.Fixture) {
    const key = fixtureReadKey({ table: source.table, field: path });
    const values = obs.fixture_values;
    if (values === undefined || !(key in values)) return err(unavailable(UnverifiedReason.SubjectMissing, `fixture field ${source.table}.${path.join(".")} was not resolved for this capture (ADR-0094:D93)`));
    return ok(values[key]);
  }
  return err(unavailable(UnverifiedReason.SubjectMissing, "a quote resolves no field"));
}

/** ADR-0094:D91–D94 — a match's runtime value: the quote, `[]`, or the resolved field with its one change applied. */
export function valueOf(source: ValueSource, obs: OperatorObservation): Result<unknown, OperatorOutcome> {
  switch (source.kind) {
    case ValueSourceKind.Quote:
      return ok(source.text);
    case ValueSourceKind.NoNumbers:
      return ok([]);
    case ValueSourceKind.Record:
    case ValueSourceKind.Fixture: {
      const field = source.kind === ValueSourceKind.Record ? source.path : source.field;
      const v = resolved(source, field, obs);
      if (!v.ok || source.change === null) return v;
      const change = source.change;
      let to: unknown;
      if (change.kind === ChangeKind.NumbersFromTo) {
        const t = resolved(source, change.to, obs);
        if (!t.ok) return t;
        to = t.value;
      }
      const changed = applyChange(v.value, change, to);
      if (!changed.ok) return err(unavailable(UnverifiedReason.SubjectMissing, `the ${fieldName(source)} cannot be changed by ${change.kind}: ${changed.error.detail} (ADR-0094:D94)`));
      return ok(changed.value);
    }
  }
}

/** One text judged by one match: the comparison, or the outcome that stops it (a field not read, a value of the wrong kind). */
export function judgeMatch(match: Match, text: string, obs: OperatorObservation): Result<MatchResult, OperatorOutcome> {
  if (match.mode === MatchMode.SomeText) return matches(match.mode, text, undefined) as Result<MatchResult, never>;
  const value = valueOf(match.value, obs);
  if (!value.ok) return value;
  const m = matches(match.mode, text, value.value);
  return m.ok ? m : err(unavailable(UnverifiedReason.CapabilityUnsupported, `${m.error.detail} (ADR-0094:D90)`));
}

// NOTE R20 / IT3 / KTD17 — cardinality resolution shared by every operator. Zero
// matches under One/AtLeastOne/Exactly is `subject-missing` (a vacuous pass has
// no path); more matches than a singular binding declares is `subject-ambiguous`
// (first-match is forbidden). `Absent` is the one cardinality under which zero
// matches is an OBSERVED fact the rule may evaluate.
import { CardinalityKind, UnverifiedReason, type CoordinateFrame } from "../enums";
import { err, ok, type Result } from "../result";
import type { Cardinality, Operands } from "../dvl/operands";
import type { ObservedElement, ObservedSubject, Snapshot } from "../schema/snapshot-schema";
import { invalid, unavailable, type OperatorOutcome } from "./outcome";

export type SubjectFailure = { readonly reason: UnverifiedReason; readonly detail: string };

function findSubject(snapshot: Snapshot, semanticId: string): Result<ObservedSubject, SubjectFailure> {
  const s = snapshot.subjects.find((x) => x.semantic_id === semanticId);
  if (s === undefined) return err({ reason: UnverifiedReason.SubjectMissing, detail: `subject "${semanticId}" is not in the snapshot` });
  return ok(s);
}

/** Resolve the elements a rule may evaluate for `semanticId` under the rule's declared cardinality. */
export function resolveElements(
  rule: Pick<Operands, "subjects">,
  snapshot: Snapshot,
  semanticId: string,
  countOnly = false,
): Result<{ readonly cardinality: Cardinality; readonly subject: ObservedSubject; readonly elements: readonly ObservedElement[] }, SubjectFailure> {
  const declared = rule.subjects.find((s) => s.semantic_id === semanticId);
  if (declared === undefined) return err({ reason: UnverifiedReason.ContractInvalid, detail: `rule does not declare subject "${semanticId}"` });
  const found = findSubject(snapshot, semanticId);
  if (!found.ok) return found;
  const subject = found.value;
  const n = subject.resolved_count;
  const card = declared.cardinality;
  switch (card.kind) {
    case CardinalityKind.One:
      if (n === 0) return err({ reason: UnverifiedReason.SubjectMissing, detail: `"${semanticId}" resolved 0 elements; expected exactly one` });
      if (n > 1) return err({ reason: UnverifiedReason.SubjectAmbiguous, detail: `"${semanticId}" resolved ${n} elements; expected exactly one` });
      break;
    case CardinalityKind.AtLeastOne:
      if (n === 0) return err({ reason: UnverifiedReason.SubjectMissing, detail: `"${semanticId}" resolved 0 elements; expected at least one` });
      break;
    case CardinalityKind.Exactly:
      if (n < card.n) return err({ reason: UnverifiedReason.SubjectMissing, detail: `"${semanticId}" resolved ${n} elements; expected exactly ${card.n}` });
      if (n > card.n) return err({ reason: UnverifiedReason.SubjectAmbiguous, detail: `"${semanticId}" resolved ${n} elements; expected exactly ${card.n}` });
      break;
    case CardinalityKind.Absent:
      break;
  }
  if (!countOnly && card.kind !== CardinalityKind.Absent && subject.elements.length !== n) {
    return err({ reason: UnverifiedReason.SubjectMissing, detail: `"${semanticId}" reports ${n} matches but carries ${subject.elements.length} element payloads (incomplete observation)` });
  }
  return ok({ cardinality: card, subject, elements: subject.elements });
}

type Resolved = { readonly cardinality: Cardinality; readonly subject: ObservedSubject; readonly elements: readonly ObservedElement[] };

/** The prologue of every single-subject operator: exactly one DECLARED subject (a contract shape error otherwise), resolved under its cardinality. */
export function resolveSoleSubject(rule: Pick<Operands, "subjects">, snapshot: Snapshot, operatorName: string, absent: "count-only" | "reject" | "allow" = "reject"): Result<Resolved, OperatorOutcome> {
  const first = rule.subjects[0];
  if (first === undefined || rule.subjects.length !== 1) return err(invalid(`${operatorName} binds exactly one subject`));
  // A declared absence is judged only by counting (numeric-range on resolved_count); any other
  // operator "evaluating" the elements of an absent subject would be judging what must not exist.
  if (absent === "reject" && first.cardinality.kind === CardinalityKind.Absent) return err(invalid(`${operatorName} cannot evaluate a subject declared Absent; assert absence with a resolved_count rule`));
  const resolved = resolveElements(rule, snapshot, first.semantic_id, absent === "count-only");
  if (!resolved.ok) return err(unavailable(resolved.error.reason, resolved.error.detail));
  return ok(resolved.value);
}

/** A geometry operand: one element, recorded in the rule's coordinate frame, with a finite rect. */
export function resolveGeometryElement(rule: Pick<Operands, "subjects">, snapshot: Snapshot, id: string, frame: CoordinateFrame): Result<ObservedElement, OperatorOutcome> {
  const res = resolveElements(rule, snapshot, id);
  if (!res.ok) return err(unavailable(res.error.reason, res.error.detail));
  if (res.value.cardinality.kind === CardinalityKind.Absent) return err(invalid(`"${id}" is declared Absent; a geometry rule cannot measure it`));
  const el = res.value.elements[0];
  if (el === undefined || res.value.elements.length !== 1) return err(unavailable(UnverifiedReason.SubjectAmbiguous, `"${id}" must resolve to exactly one element for a geometry rule`));
  // A node without a layout box (display:none, detached) reports a (0,0,0,0) rect; every relation
  // between two such rects is trivially "satisfied", which is a vacuous pass, not geometry.
  if (!el.facts.present || !el.facts.has_layout_box) return err(unavailable(UnverifiedReason.SubjectMissing, `"${id}" has no layout box (present=${el.facts.present}, has_layout_box=${el.facts.has_layout_box}); nothing is rendered to measure`));
  if (el.frame !== frame) return err(unavailable(UnverifiedReason.CapabilityUnsupported, `"${id}" was recorded in frame ${el.frame}, rule needs ${frame}`));
  if (![el.rect.x, el.rect.y, el.rect.width, el.rect.height].every((v) => Number.isFinite(v))) return err(unavailable(UnverifiedReason.CapabilityUnsupported, `"${id}" has a non-finite rect`));
  return ok(el);
}

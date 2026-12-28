// NOTE SIS-1818 KTD10–KTD12 / ADR-0094:D73, D74 — same-as@1: a region's boxes and text in the rule's capture are the
// same as in ANOTHER state's capture at the same width and text size, from the same run. It is two captures compared
// (ADR-0094:G4), not a quantifier and not a rule that depends on another rule's result, and its expected value is an
// observation rather than a value computed from fixture fields, so it stays inside ADR-0094:D-legacy-1.
//
// Elements are resolved by cardinality only (`resolveElements`), never through the geometry resolver: an element that
// does not show is compared like any other, so a part that disappears in one capture FAILS on its show facts and is
// never skipped as unavailable geometry (ADR-0094:D29's skipped condition). Elements pair in document order; unequal
// counts fail. Each pair compares the declared rect fields within tolerance, the D31 show facts, and the rendered texts
// collapsed as named-region-text collapses them, then exactly (no match mode). An element with no recorded rendered
// text is `capability-unsupported`: `text_content` is not rendered text, and there is no fallback.
import { CardinalityKind, CoordinateFrame, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import { ruleStatesOf } from "../scope/scope";
import type { Binding } from "../schema/binding-schema";
import type { Declaration, Source, Operands } from "../dvl/operands";
import type { Facts, ObservedElement, Snapshot } from "../schema/snapshot-schema";
import { RefusalScope, type LoadRefusal } from "../validate/refusal";
import type { RuleFormDefinition } from "./registry";
import { invalid, type OperatorOutcome, satisfied, unavailable, violated } from "./outcome";
import { RectField } from "./stable-geometry";
import { resolveElements } from "./subjects";

/** The operator id, as `OperatorId.SameAs` spells it; kept here so the load form needs no registry import. */
const SAME_AS_ID = "same-as";

/** The show facts a part must keep for it to be the same part (ADR-0094:D31's three). */
const SHOW_FACTS = ["has_layout_box", "css_visible", "clipped_by_ancestor"] as const satisfies readonly (keyof Facts)[];

/** One difference between the two captures: the subject, the element's index in document order, and what differs. */
export type SameAsDifference =
  | { readonly subject: string; readonly element: number; readonly field: "count"; readonly count: number; readonly other_count: number }
  | { readonly subject: string; readonly element: number; readonly field: RectField; readonly value: number; readonly other_value: number; readonly delta: number }
  | { readonly subject: string; readonly element: number; readonly field: (typeof SHOW_FACTS)[number]; readonly value: boolean; readonly other_value: boolean }
  | { readonly subject: string; readonly element: number; readonly field: "text"; readonly text: string; readonly other_text: string };

function isRectField(v: unknown): v is RectField {
  return typeof v === "string" && (Object.values(RectField) as string[]).includes(v);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** The other state a rule names, or undefined when its bag names none (a non-empty `same_as.state`). */
export function sameAsStateOf(rule: Pick<Operands, "expected">): string | undefined {
  const state = rule.expected.same_as?.state;
  return typeof state === "string" && state.trim().length > 0 ? state : undefined;
}

/** Whether a rule is written with the same-as operator. */
export function isSameAsRule(rule: Pick<Operands, "operator">): boolean {
  return rule.operator.id === SAME_AS_ID;
}

/** The differences between one pair of elements, in field order: rect fields, show facts, then text. */
function pairDifferences(subject: string, index: number, el: ObservedElement, other: ObservedElement, fields: readonly RectField[], tolerance: number): SameAsDifference[] {
  const out: SameAsDifference[] = [];
  for (const field of fields) {
    const delta = Math.abs(other.rect[field] - el.rect[field]);
    if (delta > tolerance) out.push({ subject, element: index, field, value: el.rect[field], other_value: other.rect[field], delta });
  }
  for (const fact of SHOW_FACTS) if (el.facts[fact] !== other.facts[fact]) out.push({ subject, element: index, field: fact, value: el.facts[fact]!, other_value: other.facts[fact]! });
  const text = collapse(el.text.rendered_text ?? "");
  const otherText = collapse(other.text.rendered_text ?? "");
  if (text !== otherText) out.push({ subject, element: index, field: "text", text, other_text: otherText });
  return out;
}

export function sameAsSubjectProblem(rule: Operands): string | undefined {
  if (!rule.subjects.length || rule.subjects.some(s => s.cardinality.kind === CardinalityKind.Absent)) {
    return "same-as requires at least one subject and cannot compare a subject declared absent";
  }
  return undefined;
}

export function evaluateSameAs(rule: ResolvedRule, snapshot: Snapshot, other: Snapshot): OperatorOutcome {
  const problem = sameAsSubjectProblem(rule);
  if (problem) return invalid(problem);
  const e = rule.expected;
  const otherState = sameAsStateOf(rule);
  if (otherState === undefined) return invalid("same-as needs `same_as.state`, the state whose capture this one is compared with");
  if (e.coordinate_frame !== CoordinateFrame.Viewport) return invalid("same-as compares boxes in the viewport frame; write coordinate_frame: viewport");
  if (typeof e.tolerance !== "number" || !(e.tolerance >= 0)) return invalid("tolerance must be a non-negative number (exact = 0)");
  const declared = e.stable_fields;
  if (declared !== undefined && (!Array.isArray(declared) || declared.length === 0 || !declared.every(isRectField))) return invalid("stable_fields, when written, is a non-empty list of rect fields (x, y, width, height)");
  const fields: readonly RectField[] = declared ?? Object.values(RectField);
  const tolerance = e.tolerance;
  const expected = { same_as: { state: otherState }, stable_fields: fields, tolerance, coordinate_frame: CoordinateFrame.Viewport };

  const differences: SameAsDifference[] = [];
  for (const s of rule.subjects) {
    const mine = resolveElements(rule, snapshot, s.semantic_id);
    if (!mine.ok) return unavailable(mine.error.reason, mine.error.detail);
    const theirs = resolveElements(rule, other, s.semantic_id);
    if (!theirs.ok) return unavailable(theirs.error.reason, `in "${otherState}": ${theirs.error.detail}`);
    if ([...mine.value.elements, ...theirs.value.elements].some(el => SHOW_FACTS.some(key => el.facts[key] === undefined))) return unavailable(UnverifiedReason.CapabilityUnsupported, "show facts were not recorded");
    const lacking = [...mine.value.elements, ...theirs.value.elements].some((el) => el.text.rendered_text === undefined);
    if (lacking) return unavailable(UnverifiedReason.CapabilityUnsupported, `"${s.semantic_id}" has an element with no recorded rendered text; same-as compares rendered text and never falls back to text_content`);
    const a = mine.value.elements;
    const b = theirs.value.elements;
    if (a.length !== b.length) {
      differences.push({ subject: s.semantic_id, element: Math.min(a.length, b.length), field: "count", count: a.length, other_count: b.length });
      continue;
    }
    a.forEach((el, i) => differences.push(...pairDifferences(s.semantic_id, i, el, b[i]!, fields, tolerance)));
  }
  return differences.length === 0
    ? satisfied(expected, [])
    : violated(expected, differences, `${differences.length} difference(s) from "${otherState}"`);
}

const refusal = (rule: Operands, code: string, detail: string): LoadRefusal => ({ scope: RefusalScope.Rule, rule_id: rule.rule_id, code, message: `rule ${rule.rule_id}: ${detail}` });

/**
 * NOTE SIS-1818 KTD12 / ADR-0094:D74 — same-as's load refusals, rule-scoped through the one hook (ADR-0094:D62), so a
 * bad rule's clauses read `unverified: contract-invalid` while its siblings are judged (ADR-0094:D60). A rule must not
 * compare a capture with its own state (its `state`, its `states` list, or `all`, which always holds a declared other
 * state), must name a state the binding declares, and is judged in a state, never on a transition.
 */
export const SAME_AS_FORM: RuleFormDefinition = {
  form_id: "same-as:load",
  refuse: (rule: Declaration, _contract: Source, binding: Binding): readonly LoadRefusal[] => {
    if (!isSameAsRule(rule)) return [];
    if (rule.applicability.transition !== undefined) return [refusal(rule, "same-as:transition", "same-as compares a state's capture with another state's; it is not written on a transition")];
    const problem = sameAsSubjectProblem(rule);
    if (problem) return [refusal(rule, "same-as:subjects", problem)];
    const otherState = sameAsStateOf(rule);
    if (otherState === undefined) return [];
    const out: LoadRefusal[] = [];
    if (!binding.states.some((s) => s.state_id === otherState)) out.push(refusal(rule, "same-as:undeclared", `same_as names state "${otherState}", which the binding does not declare`));
    if (ruleStatesOf(rule, binding).includes(otherState)) out.push(refusal(rule, "same-as:self", `same_as names "${otherState}", a state the rule is itself judged in; a capture is never compared with its own state`));
    return out;
  },
};

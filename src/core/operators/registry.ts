// NOTE ADR-0094 D3 / R11 / R12 — the CLOSED, versioned operator registry. Lookup is
// an exact (id, version) match: no prefix, no case folding, no "latest" fallback,
// so an unknown operator or version terminates its rule instance as
// `unverified: unknown-operator` instead of executing something else. Adding a
// family means adding it here AND in enums.ts AND shipping a faithful control and
// an intended-reason violating control (R12). There is no expression-language
// operator and never will be one behind this table.
import { dependencies } from "../dvl/measurements";
import type { Expected } from "../dvl/operands";
import { ObservationCapability, OperatorId, OperatorVersion, UnverifiedReason } from "../enums";
import type { ResolvedRule } from "../profile/profile-resolve";
import { err, ok, type Result } from "../result";
import type { Snapshot } from "../schema/snapshot-schema";
import { attributeProblem, evaluateAttributeTransition } from "./attribute-transition";
import { evaluateAccessibilityOutline } from "./accessibility-outline";
import { evaluateClosedOutline } from "./closed-outline";
import { evaluateComputedStyle, styleProblem } from "./computed-style";
import { elementStateKeys, elementStateProblem, elementStateRequirements, evaluateElementState } from "./element-state";
import { evaluateLine } from "./line";
import { lineRefusals, lineSubjectsOf } from "./line-shape";
import { evaluateNamedRegionText } from "./named-region-text";
import { evaluateNumericRange, isMeasurement, measurementCapability, rangeProblem } from "./numeric-range";
import { invalid, type OperatorOutcome } from "./outcome";
import { evaluatePresenceTransition, presenceProblem } from "./presence-transition";
import { evaluateRegionEquality } from "./region-equality";
import { evaluateSameAs } from "./same-as";
import { evaluateSpatialRelation, spatialProblem } from "./spatial-relation";
import { evaluateStableGeometry } from "./stable-geometry";
import type { Binding } from "../schema/binding-schema";
import type { Declaration, Source, Operands, RuleSubject } from "../dvl/operands";
import type { ObligationList } from "../schema/obligations-schema";
import { isTextFormRule, textFixtureReads, textFormRefusals, textRecordReads, textSubjectsOf, type FixtureRead } from "../text/text-shape";
import { ENGINE_FORMS } from "../validate/engine-forms";
import type { LoadRefusal } from "../validate/refusal";

/**
 * What an operator observes: one snapshot, or a completed before/after transition. SIS-1818 KTD10 adds `paired`: the
 * rule's own capture and the other state's capture at the same width and text size (same-as, ADR-0094:D73). It is
 * not a transition: nothing was driven between the two, and neither is "before" the other.
 */
// NOTE SIS-1817 KTD9 / ADR-0094:D82 — `record_values` carries the values the evaluator resolved from the scope
// element's own fixture record for a form that declares `record_reads`, keyed by the path joined with ".". It is
// absent for every other form, so no existing operator sees a change.
export type RecordValues = Readonly<Record<string, unknown>>;
// NOTE SIS-1817 U6 / ADR-0094:D76 — `scope_presence` counts, per rule subject, the scope elements of the WHOLE capture
// that hold at least one of its elements. A scoped observation sees one scope element, so a count over the capture
// (a line part marked "where it shows" names one) can only come from the projection. Absent outside a for_each rule.
export type ScopePresence = Readonly<Record<string, number>>;
// NOTE SIS-1819 KTD9 / ADR-0094:D93 — `fixture_values` carries the `{ fixture }` values the evaluator resolved once per
// capture from the one row of each table a form's `fixture_reads` names, keyed by `fixtureReadKey`. Absent for every
// form that declares none, so no existing operator sees a change; the same values reach every scope element.
export type FixtureValues = Readonly<Record<string, unknown>>;
export type OperatorObservation =
  | {
      readonly kind: "single";
      readonly snapshot: Snapshot;
      readonly record_values?: RecordValues;
      readonly scope_presence?: ScopePresence;
      readonly fixture_values?: FixtureValues;
    }
  | {
      readonly kind: "transition";
      readonly before: Snapshot;
      readonly after: Snapshot;
      readonly record_values?: RecordValues;
      readonly scope_presence?: ScopePresence;
      readonly fixture_values?: FixtureValues;
    }
  | {
      readonly kind: "paired";
      readonly snapshot: Snapshot;
      readonly other: Snapshot;
      readonly record_values?: RecordValues;
      readonly scope_presence?: ScopePresence;
      readonly fixture_values?: FixtureValues;
    };

/** The capture an observation is of: the one snapshot, a transition's after-state, or a pair's own capture. */
export function primarySnapshotOf(observation: OperatorObservation): Snapshot {
  switch (observation.kind) {
    case "single":
      return observation.snapshot;
    case "transition":
      return observation.after;
    case "paired":
      return observation.snapshot;
  }
}

export type OperatorEvaluator = (rule: ResolvedRule, observation: OperatorObservation) => OperatorOutcome;

export type UnknownOperator = {
  readonly kind: UnverifiedReason.UnknownOperator;
  readonly id: string;
  readonly version: string;
};

const single =
  (fn: (rule: ResolvedRule, snapshot: Snapshot) => OperatorOutcome): OperatorEvaluator =>
  (rule, obs) =>
    fn(rule, primarySnapshotOf(obs));

const transition: OperatorEvaluator = (rule, obs) =>
  obs.kind === "transition"
    ? evaluateStableGeometry(rule, obs.before, obs.after)
    : invalid("stable-geometry needs a before/after transition capture");

const attributeTransition: OperatorEvaluator = (rule, obs) =>
  obs.kind === "transition"
    ? evaluateAttributeTransition(rule, obs.before, obs.after)
    : invalid("attribute-transition needs a before/after transition capture");

const sameAs: OperatorEvaluator = (rule, obs) =>
  obs.kind === "paired"
    ? evaluateSameAs(rule, obs.snapshot, obs.other)
    : invalid("same-as needs its capture paired with the other state's capture at the same width and text size");

const presenceTransition: OperatorEvaluator = (rule, obs) =>
  obs.kind === "transition"
    ? evaluatePresenceTransition(rule, obs.before, obs.after)
    : invalid("presence-transition needs a before/after transition capture");

// NOTE SIS-1816 KTD7 / ADR-0094:D62 — a rule form enters the engine by ONE path: an operator id with a version
// and its evaluator (absent for a form that only adds load-time checks, such as citations or state lists), and an
// optional refusal check the one load hook runs (`loadRefusals`). `BUILTIN_FORMS` supplies the built-in operators at
// version 1 plus the engine's own forms; `lookupOperator`, `validateClaim`, `evaluate` and `loadRefusals` take
// an optional form set defaulting to it. The CLI passes none and no contract or binding field can add a form, so
// the vocabulary a contract sees stays closed (ADR-0094:D3): only code that composes a form set (a test with its
// toy) reaches anything else.
//
// NOTE SIS-1817 KTD3 / ADR-0094:D62 — three optional members, each additive:
// - `subjects_of(rule)`: the subjects the evaluator's generic checks (binding, counts, judged zero) read for a rule of
//   this form; absent means `rule.subjects`. The line form derives its subjects from its line.
// - `record_reads(rule)`: the record field paths a rule of this form reads from its scope element's own fixture record
//   (ADR-0094:D82); absent means none. The evaluator resolves them and hands the values to the operator.
// - `refuse(rule, contract, binding)`: the existing check, now also handed the binding; a two-parameter check stays
//   assignable.
//
// NOTE SIS-1819 KTD3 / KTD9 / ADR-0094:D62 — two more additive members:
// - `refuse` is also handed the obligation list, so a form can check a quoted value against its cited clauses' readings
//   (ADR-0094:D92); a two- or three-parameter check stays assignable.
// - `fixture_reads(rule)`: the `{ table, field }` reads a rule of this form takes from its fixture's one-row tables
//   (ADR-0094:D93); absent means none. The evaluator resolves them once per capture and hands them over as
//   `fixture_values`.
export type RuleFormDefinition = {
  readonly form_id: string;
  readonly operator?: { readonly id: string; readonly version: string; readonly evaluate: OperatorEvaluator };
  // SIS-1818 KTD12 — the binding lets a form check the states it names (same-as); others ignore it.
  readonly refuse?: (rule: Declaration, contract: Source, binding: Binding, obligations: ObligationList) => readonly LoadRefusal[];
  readonly subjects_of?: (rule: Operands) => readonly RuleSubject[];
  readonly record_reads?: (rule: Operands) => readonly (readonly string[])[];
  readonly fixture_reads?: (rule: Operands) => readonly FixtureRead[];
};

// Each entry closes over exactly its operand vocabulary, observation dependencies,
// capture sides and evaluator. Both compilation and execution use this table.
type Operation = {
  readonly keys: readonly (keyof Expected)[];
  readonly sides: "primary" | "transition" | "pair";
  readonly evaluate: OperatorEvaluator;
  readonly reads: (typeof dependencies)[OperatorId];
  readonly problem?: (rule: ResolvedRule) => string | undefined;
  readonly geometry?: boolean;
  readonly minimum: readonly ObservationCapability[] | ((rule: ResolvedRule) => readonly ObservationCapability[]);
};

function operation(
  id: OperatorId,
  keys: Operation["keys"],
  evaluate: OperatorEvaluator,
  minimum: Operation["minimum"],
  options: Partial<Pick<Operation, "problem" | "sides" | "geometry">> = {},
): Operation {
  return { keys, evaluate, minimum, reads: dependencies[id], sides: "primary", ...options };
}

const { Presence, LayoutBox, CssVisible, VisibleText, ClippingSimple } = ObservationCapability;
const show = [LayoutBox, CssVisible, ClippingSimple];

export const OPERATIONS: Readonly<Record<OperatorId, Operation>> = {
  [OperatorId.NumericRange]: operation(
    OperatorId.NumericRange,
    ["measurement", "unit", "tolerance", "min", "max", "min_exclusive", "max_exclusive"],
    single(evaluateNumericRange),
    (rule) => isMeasurement(rule.expected.measurement) ? [measurementCapability(rule.expected.measurement)] : [],
    { problem: rangeProblem },
  ),
  [OperatorId.ComputedStyle]: operation(OperatorId.ComputedStyle, ["value", "role_ref", "tolerance"], single(evaluateComputedStyle), [CssVisible], {
    problem: (rule) => (rule.subjects.length !== 1 ? "computed-style needs exactly one subject" : styleProblem(rule)),
  }),
  [OperatorId.SpatialRelation]: operation(
    OperatorId.SpatialRelation,
    ["relation", "coordinate_frame", "unit", "tolerance"],
    single(evaluateSpatialRelation),
    [LayoutBox],
    {
      geometry: true,
      problem: spatialProblem,
    },
  ),
  [OperatorId.ElementState]: operation(OperatorId.ElementState, elementStateKeys, single(evaluateElementState), elementStateRequirements, {
    problem: elementStateProblem,
  }),
  // Named text deliberately chooses which visibility facts to check from the authored capability.
  [OperatorId.NamedRegionText]: operation(OperatorId.NamedRegionText, ["text", "normalize_whitespace"], single(evaluateNamedRegionText), [], {
    problem: (rule) =>
      rule.subjects.length !== 1 || !rule.expected.text?.trim() ? "named-region-text needs one subject and non-empty expected text" : undefined,
  }),
  [OperatorId.StableGeometry]: operation(OperatorId.StableGeometry, ["stable_fields", "unit", "coordinate_frame", "tolerance"], transition, [LayoutBox], {
    geometry: true,
    sides: "transition",
    problem: (rule) =>
      !rule.applicability.transition || !rule.subjects.length || !rule.expected.stable_fields?.length || rule.expected.unit !== "css-px"
        ? "stable-geometry needs a transition, subjects, stable_fields and css-px"
        : undefined,
  }),
  [OperatorId.AttributeTransition]: operation(OperatorId.AttributeTransition, ["attribute_name", "attribute_change"], attributeTransition, [Presence], {
    sides: "transition",
    problem: attributeProblem,
  }),
  [OperatorId.PresenceTransition]: operation(OperatorId.PresenceTransition, ["before_count", "after_count"], presenceTransition, [Presence], {
    sides: "transition",
    problem: (rule) => (rule.applicability.transition ? presenceProblem(rule) : "presence-transition needs a transition"),
  }),
  [OperatorId.Line]: operation(OperatorId.Line, ["line", "tolerance"], evaluateLine, show),
  [OperatorId.ClosedOutline]: operation(OperatorId.ClosedOutline, ["outline"], evaluateClosedOutline, [...show, VisibleText]),
  [OperatorId.RegionEquality]: operation(OperatorId.RegionEquality, ["equality"], evaluateRegionEquality, [...show, VisibleText]),
  [OperatorId.AccessibilityOutline]: operation(OperatorId.AccessibilityOutline, ["aria_outline"], evaluateAccessibilityOutline, [VisibleText]),
  [OperatorId.SameAs]: operation(OperatorId.SameAs, ["same_as", "stable_fields", "coordinate_frame", "tolerance", "unit"], sameAs, [...show, VisibleText], { sides: "pair" }),
};

/** Explicit capability requirements supplement the facts the operation consumes. */
export function minimumCapabilities(rule: ResolvedRule): readonly ObservationCapability[] {
  const id = rule.operator.id as OperatorId;
  if (!Object.hasOwn(OPERATIONS, id)) return [];
  const { minimum } = OPERATIONS[id];
  return typeof minimum === "function" ? minimum(rule) : minimum;
}

export function operandProblem(rule: ResolvedRule): string | undefined {
  const id = rule.operator.id as OperatorId;
  if (!Object.hasOwn(OPERATIONS, id)) return;
  const definition = OPERATIONS[id];
  const extra = Object.keys(rule.expected).filter((key) => !definition.keys.some((name) => name === key));
  if (extra.length) return id + " has no operand " + extra.join(", ");
  if (rule.capability_required === Presence && minimumCapabilities(rule).some(cap => cap !== Presence))
    return "presence cannot establish " + (rule.expected.measurement ?? id);
  return definition.problem?.(rule);
}

// NOTE SIS-1817 U5 / KTD3 / KTD10 — the line form is an operator form with two of the protocol's optional members: its
// subjects come from its line (`subjects_of`), and its shape is refused through the one load hook (`refuse`). The mark
// check reads the other rules' subjects through `ruleSubjectsOf`, the same reader the generic path uses.
const LINE_FORM_MEMBERS: Pick<RuleFormDefinition, "subjects_of" | "refuse"> = {
  subjects_of: lineSubjectsOf,
  refuse: (rule, contract) => lineRefusals(rule, contract, (other) => ruleSubjectsOf(other)),
};

// NOTE SIS-1819 KTD2 / KTD3 / KTD9 — each text form takes its subjects from its body, refuses its own shape and values
// through the one hook (the quote check reads the obligation list), and declares the record and fixture fields it reads.
const textFormMembers = (id: OperatorId): Pick<RuleFormDefinition, "subjects_of" | "refuse" | "record_reads" | "fixture_reads"> => ({
  subjects_of: textSubjectsOf,
  refuse: (rule, contract, _binding, obligations) =>
    isTextFormRule(rule, id) ? textFormRefusals(rule, contract, obligations, (other) => ruleSubjectsOf(other)) : [],
  record_reads: textRecordReads,
  fixture_reads: textFixtureReads,
});

/** The protocol members an operator form carries beyond its evaluator (none for most). */
function membersOf(id: OperatorId): Partial<RuleFormDefinition> {
  switch (id) {
    case OperatorId.Line:
      return LINE_FORM_MEMBERS;
    case OperatorId.ClosedOutline:
    case OperatorId.RegionEquality:
    case OperatorId.AccessibilityOutline:
      return textFormMembers(id);
    case OperatorId.NumericRange:
    case OperatorId.ComputedStyle:
    case OperatorId.SpatialRelation:
    case OperatorId.ElementState:
    case OperatorId.NamedRegionText:
    case OperatorId.StableGeometry:
    case OperatorId.AttributeTransition:
    case OperatorId.PresenceTransition:
    case OperatorId.SameAs:
      return {};
  }
}

const OPERATOR_FORMS: readonly RuleFormDefinition[] = Object.values(OperatorId).map((id) => ({
  form_id: id,
  operator: { id, version: OperatorVersion.V1, evaluate: OPERATIONS[id].evaluate },
  ...membersOf(id),
}));

export const BUILTIN_FORMS: readonly RuleFormDefinition[] = [...OPERATOR_FORMS, ...ENGINE_FORMS];

/**
 * NOTE SIS-1817 KTD3 — the ONE reader of a rule's subjects in the evaluator's generic path (binding check, counts,
 * judged zero): its form's `subjects_of` when the form declares one, else `rule.subjects`. A generic check that read
 * `rule.subjects` directly would let a line rule (which writes `subjects: []`) pass with no part bound.
 */
export function ruleSubjectsOf(rule: Operands, forms: readonly RuleFormDefinition[] = BUILTIN_FORMS): readonly RuleSubject[] {
  const form = forms.find(
    (f) =>
      f.subjects_of !== undefined && f.operator !== undefined && f.operator.id === rule.operator.id && f.operator.version === rule.operator.version,
  );
  return form?.subjects_of?.(rule) ?? rule.subjects;
}

/** SIS-1817 KTD9 — the record paths a rule's form reads from its scope element's own record (none when it declares none). */
export function ruleRecordReads(rule: Operands, forms: readonly RuleFormDefinition[] = BUILTIN_FORMS): readonly (readonly string[])[] {
  const form = forms.find(
    (f) =>
      f.record_reads !== undefined && f.operator !== undefined && f.operator.id === rule.operator.id && f.operator.version === rule.operator.version,
  );
  return form?.record_reads?.(rule) ?? [];
}

/** SIS-1819 KTD9 — the fixture fields a rule's form reads from its fixture's one-row tables (none when it declares none). */
export function ruleFixtureReads(rule: Operands, forms: readonly RuleFormDefinition[] = BUILTIN_FORMS): readonly FixtureRead[] {
  const form = forms.find(
    (f) =>
      f.fixture_reads !== undefined && f.operator !== undefined && f.operator.id === rule.operator.id && f.operator.version === rule.operator.version,
  );
  return form?.fixture_reads?.(rule) ?? [];
}

/** Exact (id, version) match over the form set: no prefix, no case folding, no "latest" fallback (R11). */
export function lookupOperator(
  op: {
    readonly id: string;
    readonly version: string;
  },
  forms: readonly RuleFormDefinition[] = BUILTIN_FORMS,
): Result<OperatorEvaluator, UnknownOperator> {
  const form = forms.find((f) => f.operator !== undefined && f.operator.id === op.id && f.operator.version === op.version);
  if (form?.operator === undefined) return err({ kind: UnverifiedReason.UnknownOperator, id: op.id, version: op.version });
  return ok(form.operator.evaluate);
}

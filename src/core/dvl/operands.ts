// NOTE DVL decodes individual literals at the source boundary. An unknown
// operator stays local to the clauses that cite it. Its siblings can still run.
import * as Schema from "effect/Schema";
import {
  CardinalityKind,
  CoordinateFrame,
  Layout,
  ObservationCapability,
  SizeWord,
  VerifierKind,
  ViewportClass,
  WidthWord,
} from "../enums";
import { RectField } from "../operators/stable-geometry";
import {
  Arr,
  FiniteNumber,
  NonEmptyString,
  PositiveInteger,
} from "../schema/decode";

export const CardinalitySchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal(CardinalityKind.One) }),
  Schema.Struct({ kind: Schema.Literal(CardinalityKind.AtLeastOne) }),
  Schema.Struct({ kind: Schema.Literal(CardinalityKind.Exactly), n: PositiveInteger }),
  Schema.Struct({ kind: Schema.Literal(CardinalityKind.Absent) }),
);
export type Cardinality = typeof CardinalitySchema.Type;

const RoleRefSchema = Schema.Struct({ role_ref: NonEmptyString });

// NOTE SIS-1318 review — a numeric style property may be bounded (`{ "min": 1 }`, `{ "max": 24 }`,
// or both) instead of pinned: "a visible outline" is outline-width ≥ 1 with no design number invented,
// where an exact `3` would be the prototype's illustrative pixel and an omitted width lets
// `outline: 0 solid ink` pass (cross-model round 6).
const ExpectedBound = Schema.Struct({ min: Schema.optional(FiniteNumber), max: Schema.optional(FiniteNumber) });
const ExpectedValue = Schema.Union(
  FiniteNumber,
  Schema.String,
  Arr(Schema.Union(FiniteNumber, Schema.String)),
  ExpectedBound,
);

/**
 * The operator-specific expectation bag. Every field is optional at the schema
 * level; each operator validates the subset it needs (an empty or ill-typed bag
 * is `OutcomeKind.Invalid`, never vacuously satisfied).
 */
const ExpectedFields = {
  // numeric-range
  measurement: Schema.optional(Schema.String),
  unit: Schema.optional(Schema.String),
  tolerance: Schema.optional(FiniteNumber),
  min: Schema.optional(Schema.Union(FiniteNumber, RoleRefSchema)),
  max: Schema.optional(Schema.Union(FiniteNumber, RoleRefSchema)),
  min_exclusive: Schema.optional(Schema.Boolean),
  max_exclusive: Schema.optional(Schema.Boolean),
  // computed-style (role_ref resolves to `value`)
  role_ref: Schema.optional(NonEmptyString),
  // NOTE SIS-1769 KTD6 / ADR-0094:D17 — a `value` bag may hold ONE nested map (`custom_property`:
  // name → expected string or allowed set). It is the last union member, so every bag that decoded
  // before decodes to the identical value; decode stays loose about which key holds a map and what the
  // map holds — the computed-style operator rejects a bad one as its own rule's contract defect, never
  // a blocked run. The widening is knowingly on the shared `value` field (ADR-0094:D17 writes the key
  // inside the bag); computed-style is the only operator that reads `value`.
  value: Schema.optional(
    Schema.Union(ExpectedValue, Schema.Record({ key: Schema.String, value: Schema.Union(ExpectedValue, Schema.Record({ key: Schema.String, value: ExpectedValue })) })),
  ),
  // element-state
  visible: Schema.optional(Schema.Boolean),
  actionable: Schema.optional(Schema.Boolean),
  sequence: Schema.optional(Arr(Schema.String)),
  // named-region-text
  text: Schema.optional(Schema.String),
  normalize_whitespace: Schema.optional(Schema.Boolean),
  // spatial-relation
  relation: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  coordinate_frame: Schema.optional(Schema.Enums(CoordinateFrame)),
  // stable-geometry
  stable_fields: Schema.optional(Arr(Schema.Enums(RectField))),
  // attribute-transition
  attribute_name: Schema.optional(NonEmptyString),
  attribute_change: Schema.optional(
    Schema.Union(Schema.Literal("changed"), Schema.Literal("unchanged")),
  ),
  // presence-transition
  before_count: Schema.optional(FiniteNumber),
  after_count: Schema.optional(FiniteNumber),
  // NOTE SIS-1817 KTD2 / ADR-0094:D78 — the line rule's parts and claims, decoded as an OPEN record like `relation`:
  // one typed parser (the line form's) reads it at load and in the operator, so one malformed line is refused on
  // its own rule's rows instead of failing the contract's decode and blocking every row.
  line: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  // NOTE SIS-1819 KTD2 / ADR-0094:D84–D86 — the three text forms' bodies, each an OPEN record for the line's reason:
  // one typed parser per form (`text-shape.ts`) reads it at load and in the operator, so one malformed part is
  // refused on its own rule's rows and never fails the contract's decode. Optional with no default (ADR-0094:D27).
  outline: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  equality: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  aria_outline: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  // NOTE SIS-1818 KTD11 / ADR-0094:D73 — same-as: the other state whose capture at the same width and text size this
  // one is compared with. Its rect fields reuse `stable_fields` (one key for one concept), defaulting to all four.
  same_as: Schema.optional(Schema.Struct({ state: NonEmptyString })),
};
export const ExpectedSchema = Schema.Struct(ExpectedFields);
export type Expected = typeof ExpectedSchema.Type;

export const TransitionRefSchema = Schema.Struct({
  from: NonEmptyString,
  action_id: NonEmptyString,
  to: NonEmptyString,
});
export type TransitionRef = typeof TransitionRefSchema.Type;

// NOTE Scope words are shared with the obligations ledger.
/** ADR-0094:D32 — `where`: one layout, the literal `all`, or a list of layouts. Emptiness and repeats are the hook's. */
export const WhereSchema = Schema.Union(Schema.Enums(Layout), Schema.Literal("all"), Arr(Schema.Enums(Layout)));
export type Where = typeof WhereSchema.Type;

/** The where + width + text-size members, shared by a rule's and an obligation's applicability (one vocabulary). */
export const ScopeWordFields = {
  where: Schema.optional(WhereSchema),
  width: Schema.optional(Schema.Enums(WidthWord)),
  text_size: Schema.optional(Schema.Enums(SizeWord)),
};

/** ADR-0094:D33 — a rule's state list: state ids, or the literal `all` (every state the binding declares). */
export const StatesSchema = Schema.Union(Arr(NonEmptyString), Schema.Literal("all"));

export const RuleApplicabilitySchema = Schema.Struct({
  fixture_id: NonEmptyString,
  state: Schema.optional(NonEmptyString),
  states: Schema.optional(StatesSchema),
  transition: Schema.optional(TransitionRefSchema),
  viewport: Schema.optional(Schema.Enums(ViewportClass)),
  ...ScopeWordFields,
  consumer: NonEmptyString,
});
export type RuleApplicability = typeof RuleApplicabilitySchema.Type;

export const RuleSubjectSchema = Schema.Struct({
  semantic_id: NonEmptyString,
  cardinality: CardinalitySchema,
});
export type RuleSubject = typeof RuleSubjectSchema.Type;

// NOTE SIS-1817 KTD2 / ADR-0094:D75 / ADR-0094:D76 — `for_each` names the rule's scope subject and the count of scope
// elements it must judge. `count` decodes as any finite number and may be absent: a missing, zero or fractional
// count is refused per rule by the for_each form's load check, so one bad count never blocks the whole contract
// (a schema-level positive integer would). Optional with no default, so a legacy rule gains no key.
export const ForEachSchema = Schema.Struct({ subject: NonEmptyString, count: Schema.optional(FiniteNumber) });
export type ForEach = typeof ForEachSchema.Type;

/** ADR-0094:D37 — one citation of a rule's `cites` list: the clause id and the revision the rule was written against. */
export const CitationSchema = Schema.Struct({ id: NonEmptyString, revision: NonEmptyString });
export type Citation = typeof CitationSchema.Type;


export type Operands = {
  readonly rule_id: string;
  readonly evidence_class?: "fixture-based";
  readonly operator: { readonly id: string; readonly version: string };
  readonly applicability: RuleApplicability;
  readonly subjects: readonly RuleSubject[];
  readonly for_each?: ForEach | undefined;
  readonly expected: Expected;
  readonly capability_required: ObservationCapability;
  readonly verifier_kind: VerifierKind;
};
export type Declaration = Operands & { readonly cites: readonly Citation[] };
export type ClaimSpec = Operands & { readonly source_obligation_id: string; readonly source_revision: string };
export type Dimensions = { readonly widths?: readonly number[]; readonly text_sizes?: readonly number[] };
export type Source = Dimensions & { readonly declarations: readonly Declaration[] };

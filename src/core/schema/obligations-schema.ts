// NOTE KTD5 / ADR-0094 D5 — the machine-readable applicable-obligation list the
// workflow writes and the CLI reads. Applicability is INHERITED from here (R25);
// the evaluator adds nothing and drops nothing. `not_applicable` is a transported
// source decision that must carry authority + rationale (IT11: a bare flag is not
// a disposition). `unsupported_by_engine` declares an obligation the initial
// operator vocabulary cannot decide (R55) so its row terminates as
// `capability-unsupported` — never as an omission.
import { canonicalJson, sha256Hex } from "../identity";
import * as Schema from "effect/Schema";
import { OutcomeClass, SupportingFamily, VerifierKind, ViewportClass } from "../enums";
import { ScopeWordFields } from "../dvl/operands";
import { rowLabelOf, scopeOf } from "../scope/scope";
import { Arr, decodeWith, NonEmptyString, SchemaVersion, Sha256Hex } from "./decode";

// NOTE SIS-1341 KTD1 / R1 / R3 / T3 — the OPTIONAL outcome block that makes an entry a matrix entry.
// Its presence declares the class; the refinement below makes the class-conditional fields
// required or forbidden by class, so a healthy entry can never name a fault trigger (the door
// through which a fault run could "credit" the healthy row) and an induced-fault entry can never
// omit its control. `faces` are binding semantic ids the classifier keys on — declared, never
// inferred from the observation (I1). Shipped lists carry no `outcome` and keep decoding.
const FacesSchema = Schema.Struct({ rendered: NonEmptyString, error: NonEmptyString, diagnostic: NonEmptyString });

// NOTE SIS-1367 #2 — an invalid-input entry has no faces; what it promises is the ABSENCE of named
// subjects (the rich widget, the error face). `absent` names them on the ENTRY, so the classifier
// checks those subjects and not "some rule declared something absent" (an Absent rule on an
// unrelated element used to satisfy IT7 while the widget stood on the page).
export const OutcomeBlockSchema = Schema.Struct({
  outcome_class: Schema.Enums(OutcomeClass),
  expected_outcome: Schema.Struct({ state: NonEmptyString, faces: Schema.optional(FacesSchema), absent: Schema.optional(Arr(NonEmptyString).pipe(Schema.minItems(1))) }),
  fault_trigger_ref: Schema.optional(NonEmptyString),
  healthy_control_ref: Schema.optional(NonEmptyString),
  invalid_fixture_ref: Schema.optional(Schema.Struct({ fixture_id: NonEmptyString, fixture_hash: Sha256Hex })),
  closing_asset: Schema.optional(Schema.Struct({ asset_id: NonEmptyString, expected_sha256: Sha256Hex })),
  supporting_evidence: Schema.optional(Arr(Schema.Struct({ family: Schema.Enums(SupportingFamily), ref: NonEmptyString }))),
}).pipe(
  Schema.filter((o) => {
    const has = (k: keyof typeof o) => o[k] !== undefined;
    switch (o.outcome_class) {
      case OutcomeClass.Healthy:
        if (has("fault_trigger_ref")) return "a healthy entry cannot carry fault_trigger_ref (a healthy row never names a fault)";
        if (has("healthy_control_ref")) return "a healthy entry cannot carry healthy_control_ref";
        if (has("invalid_fixture_ref")) return "a healthy entry cannot carry invalid_fixture_ref";
        if (!has("closing_asset")) return "a healthy entry requires closing_asset (the served dependency whose delivery closes the row)";
        if (o.expected_outcome.faces === undefined) return "a healthy entry requires expected_outcome.faces (the rendered/error/diagnostic subjects the classifier keys on)";
        if (o.expected_outcome.absent !== undefined) return "a healthy entry cannot declare expected_outcome.absent (its faces say what must not appear)";
        return true;
      case OutcomeClass.InducedFault:
        if (!has("fault_trigger_ref")) return "an induced-fault entry requires fault_trigger_ref (the declared trigger)";
        if (!has("healthy_control_ref")) return "an induced-fault entry requires healthy_control_ref (the healthy entry on the same fixture and build)";
        if (has("invalid_fixture_ref")) return "an induced-fault entry cannot carry invalid_fixture_ref";
        if (has("closing_asset")) return "an induced-fault entry cannot carry closing_asset (only the healthy row closes on delivery)";
        if (o.expected_outcome.faces === undefined) return "an induced-fault entry requires expected_outcome.faces";
        if (o.expected_outcome.absent !== undefined) return "an induced-fault entry cannot declare expected_outcome.absent (its faces say what must not appear)";
        return true;
      case OutcomeClass.InvalidInput:
        if (has("fault_trigger_ref")) return "an invalid-input entry cannot carry fault_trigger_ref (source modification is not a fault, R22)";
        if (has("healthy_control_ref")) return "an invalid-input entry cannot carry healthy_control_ref";
        if (has("closing_asset")) return "an invalid-input entry cannot carry closing_asset";
        if (!has("invalid_fixture_ref")) return "an invalid-input entry requires invalid_fixture_ref";
        if (o.expected_outcome.faces !== undefined) return "an invalid-input entry cannot declare faces (there is no rendered or error face to expect)";
        if (o.expected_outcome.absent === undefined) return "an invalid-input entry requires expected_outcome.absent (the subjects — the rich widget, the error face — whose absence is the promise)";
        return true;
    }
  }),
);
export type OutcomeBlock = typeof OutcomeBlockSchema.Type;

// NOTE SIS-1816 KTD2 / ADR-0094:D32 / ADR-0094:D55 / ADR-0094:D65 — an obligation answers where it applies and
// how much width and text size can affect it, in the same words a rule uses (one vocabulary, `ScopeWordFields`).
// `viewport` becomes optional and keeps its old value set; no member has a default, so a legacy obligation
// decodes to exactly its JSON. Writing both forms, or neither, is refused by the load hook, which blocks the
// run as an invalid list does — never merged here.
export const ObligationApplicabilitySchema = Schema.Struct({
  surface: NonEmptyString,
  state: NonEmptyString,
  viewport: Schema.optional(Schema.Enums(ViewportClass)),
  ...ScopeWordFields,
  consumer: NonEmptyString,
});
export type ObligationApplicability = typeof ObligationApplicabilitySchema.Type;

export const ObligationSchema = Schema.Struct({
  source_obligation_id: NonEmptyString,
  source_revision: NonEmptyString,
  complete_meaning: NonEmptyString,
  // NOTE SIS-1819 / ADR-0094:D92 (plan-0652 KTD3) — the clause's reading as the brief writes it (ADR-0092:D13), the
  // ONLY text a `{ quote }` match value is checked against. `complete_meaning` also carries agent annotations, so an
  // agent could quote itself from it. Optional with no default: a legacy row decodes to exactly its JSON.
  reading: Schema.optional(Schema.String),
  // Source examples stay separate from quoteable text and agent annotations.
  wrong_builds: Schema.optional(Arr(NonEmptyString.pipe(Schema.pattern(/^[^\r\n]+$/))).pipe(Schema.minItems(1))),
  // NOTE ADR-0092:D29 (PA-8, carrying out D22 / D23) — the clause's `Reviewer-only:` text as the brief writes it,
  // without its argument: the part no rule can state, which the clause's `rendered` and `perceptual` rows judge. A
  // reviewer packet asks exactly this and names the `reading` as measured by the rules. Without it the packet asks the
  // whole clause, so a reviewer was asked to judge by eye what the rules already measured. Optional with no default: a
  // legacy row decodes unchanged.
  reviewer_only: Schema.optional(Schema.String),
  applicability: ObligationApplicabilitySchema,
  verifier_kinds: Arr(Schema.Enums(VerifierKind)).pipe(Schema.minItems(1)),
  not_applicable: Schema.optional(Schema.Struct({ authority: NonEmptyString, rationale: NonEmptyString })),
  unsupported_by_engine: Schema.optional(
    Schema.Struct({ limitation: NonEmptyString, supporting_evidence: Arr(NonEmptyString) }),
  ),
  metadata_origin: Schema.optional(NonEmptyString),
  outcome: Schema.optional(OutcomeBlockSchema),
});
export type Obligation = typeof ObligationSchema.Type;

export const ReviewEvidenceRouteSchema = Schema.Struct({
  obligation_id: NonEmptyString,
  fixture_id: NonEmptyString,
  binding_states: Arr(NonEmptyString).pipe(Schema.minItems(1)),
  /** Supplemental rendered views, each entered on its own fixture in both layouts. */
  compare_across_layouts: Schema.optional(Arr(NonEmptyString).pipe(Schema.minItems(1))),
});
export type ReviewEvidenceRoute = typeof ReviewEvidenceRouteSchema.Type;

export const ObligationListSchema = Schema.Struct({
  schema_version: SchemaVersion,
  ledger_ref: NonEmptyString,
  review_evidence_routes: Schema.optional(Arr(ReviewEvidenceRouteSchema)),
  // NOTE the author's free-text remark on the whole list (why it is empty, which register it was cut from). Nothing
  // reads it: the engine and the review packets ignore it. Optional with no default, so a list without one decodes to
  // exactly its JSON. Polecats kept writing it and the strict decoder refused the list (SIS-1843 mayor run).
  note: Schema.optional(Schema.String),
  obligations: Arr(ObligationSchema),
});
export type ObligationList = typeof ObligationListSchema.Type;

// Bind every promise and evidence route to the same revision. In particular,
// deleting a line cannot let its C-number silently refer to the next promise.
export const CAPTURE_PREFIX = "caliper-intent-v1:";
export function captureRevision(rows: readonly object[]) {
  return sha256Hex(canonicalJson(rows.map(row => ({ ...row, source_revision: null }))));
}

export const decodeObligationList = decodeWith(ObligationListSchema.pipe(Schema.filter(({ ledger_ref, obligations, review_evidence_routes: routes = [] }) => {
  if (ledger_ref.startsWith(CAPTURE_PREFIX)) {
    const revision = captureRevision(obligations);
    if (!obligations.length || routes.length || ledger_ref !== CAPTURE_PREFIX + revision || obligations.some(o => o.source_revision !== revision))
      return "Captured requirements changed. Capture the approved source again and review its citations.";
  }
  for (const route of routes) {
    if (!route.compare_across_layouts) continue;
    const row = obligations.find(o => o.source_obligation_id === route.obligation_id);
    if (!row?.verifier_kinds.includes(VerifierKind.Rendered) || rowLabelOf(scopeOf(row.applicability)) !== ViewportClass.Both) {
      return `${route.obligation_id}: compare_across_layouts requires a rendered question on both layouts`;
    }
    if (routes.some(r => r !== route && r.obligation_id === route.obligation_id)) {
      return `${route.obligation_id}: ambiguous comparison evidence route`;
    }
  }
  return true;
})));

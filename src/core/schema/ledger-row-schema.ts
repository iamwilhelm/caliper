// NOTE spec §5(d) / design-contract-evidence.md — the SIS-1332 evidence-ledger row
// (declared output shape). `RowStatus` is the three engine dispositions plus the
// TRANSPORTED `not-applicable`; the engine's evaluator has no way to emit that
// value (IT11) — it only arrives via an obligation's source-approved N/A.
// `limitations` is never empty, including on passes (I12). A `pass` row must cite
// a current manifest and at least one snapshot (I9/AC27).
import * as Schema from "effect/Schema";
import { EvidenceClass, EvidenceState, FailureTag, InstanceState, Integration, OutcomeClass, SupportingFamily, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { Arr, decodeWith, FiniteNumber, NonEmptyString, NonNegativeInteger, Sha256Hex } from "./decode";
import { ServedAssetRecordSchema } from "./snapshot-schema";

// NOTE SIS-1341 KTD1 / R23 / R19 / R37 — the outcome fields ride on the EXISTING row (all optional,
// so shipped rows and the packet path keep decoding). `supporting[].can_close` is the literal
// `false`: a supporting item that could close a row is unrepresentable, which is the mechanical
// form of "injected geometry cannot close the real-boundary row" (I7). `integration` rides inside
// `outcome` so `rows.json` alone states it (R27).
export const OutcomeRowSchema = Schema.Struct({
  outcome_class: Schema.Enums(OutcomeClass),
  healthy_control_ref: Schema.optional(NonEmptyString),
  trigger_record_ref: Schema.optional(NonEmptyString),
  failure_tag: Schema.optional(Schema.Enums(FailureTag)),
  integration: Schema.Enums(Integration),
});
export type OutcomeRow = typeof OutcomeRowSchema.Type;

export const SupportingItemSchema = Schema.Struct({ family: Schema.Enums(SupportingFamily), can_close: Schema.Literal(false), ref: NonEmptyString });
export type SupportingItem = typeof SupportingItemSchema.Type;

/**
 * Row status is a PROJECTION of the instance's terminal state (translation never
 * re-decides): `Pass`/`Fail`/`Unverified` ARE the InstanceState members, plus the
 * transported `not-applicable` that only a source-approved N/A can produce. The
 * index signature is what lets `Object.values(RowStatus)` read as strings while
 * each named member keeps its literal type.
 */
export const RowStatus: {
  readonly Pass: InstanceState.Pass;
  readonly Fail: InstanceState.Fail;
  readonly Unverified: InstanceState.Unverified;
  readonly NotApplicable: "not-applicable";
  readonly [member: string]: string;
} = {
  Pass: InstanceState.Pass,
  Fail: InstanceState.Fail,
  Unverified: InstanceState.Unverified,
  NotApplicable: "not-applicable",
};
export type RowStatus = InstanceState.Pass | InstanceState.Fail | InstanceState.Unverified | "not-applicable";

const RowStatusSchema = Schema.Union(
  Schema.Literal(InstanceState.Pass),
  Schema.Literal(InstanceState.Fail),
  Schema.Literal(InstanceState.Unverified),
  Schema.Literal("not-applicable"),
);

// NOTE SIS-1816 KTD3 / ADR-0094:D37 — a row's applicability keeps its shape whatever words its obligation was
// written in: `viewport` is the row LABEL (`mobile`, `desktop`, `any`, or `both` on a routed row), projected from
// the obligation's words by `rowClassesOf`/`rowLabelOf`. Readiness and review key judgments by this label, so a
// retrofitted `all` + `independent` obligation keeps the `any` rows its stored judgments name.
export const RowApplicabilitySchema = Schema.Struct({ surface: NonEmptyString, state: NonEmptyString, viewport: Schema.Enums(ViewportClass), consumer: NonEmptyString });
export type RowApplicability = typeof RowApplicabilitySchema.Type;

// NOTE SIS-1816 KTD12 / ADR-0094:D61 / ADR-0094:D28 — what each rule that judged the row was judged over: states,
// widths and text sizes seen, and each subject's FEWEST elements in any judged capture. Optional (every earlier row
// still decodes); present on every row a rule reached the captures of.
export const RuleCountsSchema = Schema.Struct({
  rule_id: NonEmptyString,
  source_revision: Schema.optional(NonEmptyString),
  states: NonNegativeInteger,
  widths: NonNegativeInteger,
  text_sizes: NonNegativeInteger,
  elements: Schema.Record({ key: Schema.String, value: NonNegativeInteger }),
});

export const LedgerRowSchema = Schema.Struct({
  contract: Schema.Struct({ source_obligation_id: NonEmptyString, source_revision: NonEmptyString, complete_meaning: NonEmptyString }),
  applicability: RowApplicabilitySchema,
  status: RowStatusSchema,
  unverified_reason: Schema.optional(Schema.Enums(UnverifiedReason)),
  not_applicable: Schema.optional(Schema.Struct({ authority: NonEmptyString, rationale: NonEmptyString })),
  artifact: Schema.Struct({ build_sha: Schema.String, artifact_revision: Schema.String, manifest_ref: Schema.String }),
  fixture: Schema.Struct({ fixture_id: NonEmptyString, content_hash: Sha256Hex }),
  verifier: Schema.Struct({
    kind: Schema.Enums(VerifierKind),
    rule_id: Schema.String,
    operator: Schema.Struct({ id: Schema.String, version: Schema.String }),
    reviewer_identity: Schema.optional(NonEmptyString),
    // SIS-1324: the rule-granular reuse key — what this verdict read (contract block
    // + resolved rules). Optional so summaries from earlier engines keep decoding; the reuse
    // comparison falls back to contract/binding versions when either side lacks it.
    rule_sha256: Schema.optional(Sha256Hex),
  }),
  evidence: Schema.Struct({
    run_id: NonEmptyString,
    command_or_session: Schema.String,
    snapshot_refs: Arr(NonEmptyString),
    expected: Schema.Unknown,
    observed: Schema.Unknown,
    unit: Schema.String,
    tolerance: FiniteNumber,
    artifact_paths: Arr(Schema.String),
    packet_ref: Schema.optional(Schema.Struct({ packet_id: NonEmptyString, packet_version: NonEmptyString })),
    evidence_class: Schema.optional(Schema.Enums(EvidenceClass)),
    served_asset: Schema.optional(ServedAssetRecordSchema),
    // SIS-1769 / ADR-0094:D10 — on a row closed by a module-script asset, the figure subject's drawn-mark
    // count per resolved element, in element order: the half of the closing evidence the record cannot
    // carry. Absent on every other row (a Worker closing row has none, and absence is not an empty list).
    drawn_marks: Schema.optional(Arr(NonNegativeInteger)),
    supporting: Schema.optional(Arr(SupportingItemSchema)),
    counts: Schema.optional(Arr(RuleCountsSchema)),
  }),
  outcome: Schema.optional(OutcomeRowSchema),
  rationale: NonEmptyString,
  limitations: NonEmptyString,
  engine: Schema.Struct({
    instance_id: NonEmptyString,
    engine_version: NonEmptyString,
    collector_version: NonEmptyString,
    profile_version: NonEmptyString,
    evidence_state: Schema.Enums(EvidenceState),
  }),
}).pipe(
  Schema.filter((row) => {
    if (row.status === RowStatus.Unverified && row.unverified_reason === undefined) return "an unverified row needs a typed unverified_reason";
    if (row.status === RowStatus.NotApplicable && row.not_applicable === undefined) return "a not-applicable row needs authority and rationale";
    if (row.status === RowStatus.Pass) {
      if (row.engine.evidence_state !== EvidenceState.Current) return "a pass row must cite current evidence (I9)";
      if (row.artifact.manifest_ref.trim().length === 0) return "a pass row must cite a manifest (AC27)";
      if (row.evidence.snapshot_refs.length === 0) return "a pass row must link its observation";
    }
    return true;
  }),
);
export type LedgerRow = typeof LedgerRowSchema.Type;

export const decodeLedgerRow = decodeWith(LedgerRowSchema);

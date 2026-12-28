// NOTE ADR-0092 D1 / spec-0423 §5.1 — the ONE file a run writes. It replaces `run-result.json` +
// `rows.json` + `report.md` + `dependencies.json`: "which build, which document" is a property of
// the summary (`head`, `served`, `fixtures[].files[].sha256` — R5), the four cost figures ride in it
// (R4), and the outcome matrix is computed in the same run (SIS-1341:L-1). Nothing here is an
// archive: the file lives in a gitignored directory and the next run overwrites it. Excess
// properties are rejected at decode so `report`, `pass_rate`, or `manifest_refs` cannot return
// through the back door (C4). There is deliberately no scalar that summarizes the rows (I5 of
// ADR-0094: seven passes must never hide an eighth `unverified`).
//
// `served.asset_identity` is the content identity of the bundle the run observed (KTD14: `js`/`css`
// hashed asset names + the source commit and diff hash the build was made from; never a build
// nonce). A calibration run (`--fixture` / `--url`, no served bundle) records the engine's own
// dev identity: empty asset names and the invoking checkout's head — stated here so a reader of a
// pack summary knows the identity is the checkout, not a bundle.
import * as Schema from "effect/Schema";
import { ObservationCapability, VerifierKind, ViewportClass } from "../enums";
import { Arr, decodeWith, FiniteNumber, NonEmptyString, NonNegativeInteger, PositiveInteger, Sha256Hex } from "./decode";
import { LedgerRowSchema } from "./ledger-row-schema";
import { ReconciliationSchema, RunDiagnosticSchema, TriggerRecordSchema } from "./run-result-schema";
import { EnvironmentSchema, InteractionReceiptSchema } from "./snapshot-schema";
import { CollectionFailuresSchema, EditCheckSchema } from "./edit-check-schema";

const CommitSha = Schema.String.pipe(Schema.pattern(/^[0-9a-f]{40}$/, { message: () => "must be a 40-hex commit sha" }));

export const AssetIdentitySchema = Schema.Struct({
  js: Schema.String,
  css: Schema.String,
  source_commit: CommitSha,
  source_diff_sha256: Sha256Hex,
});
export type AssetIdentity = typeof AssetIdentitySchema.Type;

export const ViewportSizeSchema = Schema.Struct({ w: PositiveInteger, h: PositiveInteger });

export const CaptureRecordSchema = Schema.Struct({
  /** False for diagnostic screenshots, including a healthy entry showing its error face. */
  confirmed: Schema.optional(Schema.Boolean),
  state_id: NonEmptyString,
  viewport: ViewportSizeSchema,
  wall_ms: NonNegativeInteger,
  screenshot: NonEmptyString,
  screenshot_sha256: Sha256Hex,
  /**
   * Present when the screenshot was taken at a viewport other than `viewport`: a capture subject taller
   * than the declared viewport is shot at the declared width and its own height so the whole element is
   * in frame. The snapshot the rules evaluate was collected at `viewport`; this field is the record of
   * the geometry the PIXELS were produced at, so a reader never has to infer it from the image.
   */
  capture_viewport: Schema.optional(ViewportSizeSchema),
  /**
   * SIS-1407 — how the pixels were framed: `fullpage` (top-anchored, scroll-normalized)
   * or `subject` (the binding's `capture_subject` element; Playwright scrolls its element into frame).
   * SIS-1403's flapping states were exactly the fullPage set, discovered by diffing PNGs — the tag makes
   * a scroll-class flap classifiable on sight (and by `--probe-determinism`'s flapper table). Optional:
   * absent on a summary an older collector wrote.
   */
  capture_kind: Schema.optional(Schema.Literal("fullpage", "subject")),
  /**
   * SIS-1407 — `resetScrollForCapture`'s observation for a `fullpage` capture ({attempts, window_y,
   * dirty_containers}): recorded per capture instead of discarded, so a scroll-class anomaly is
   * diagnosable from the summary alone. Optional for the same reason.
   */
  scroll_reset: Schema.optional(Schema.Struct({ attempts: NonNegativeInteger, window_y: NonNegativeInteger, dirty_containers: NonNegativeInteger })),
  /**
   * SIS-1816 KTD10 / ADR-0094:D54 — the text size (css px) the capture was taken at. A capture is identified by
   * (state, viewport, text size), so two captures at one width and two sizes are two records. Absent reads as 16.
   */
  text_size_px: Schema.optional(PositiveInteger),
});
export type CaptureRecord = typeof CaptureRecordSchema.Type;

/**
 * NOTE SIS-1816 KTD12 / ADR-0094:D37 / ADR-0092:D1 — the failing rows grouped under the rule that failed them, as a
 * field of the one summary (never a second file): one law that fails three clauses' rows appears once with its three
 * rows, and a row two rules failed is listed under both. Rows keep their own shape in `rows`.
 */
export const FailuresByRuleSchema = Arr(
  Schema.Struct({
    rule_id: NonEmptyString,
    rows: Arr(Schema.Struct({ source_obligation_id: NonEmptyString, verifier_kind: Schema.Enums(VerifierKind), state: NonEmptyString, viewport: Schema.Enums(ViewportClass) })),
  }),
);
export type FailuresByRule = typeof FailuresByRuleSchema.Type;

export const PageLoadsSchema = Schema.Struct({
  state_matrix: NonNegativeInteger,
  transition_resets: NonNegativeInteger,
  // NOTE SIS-1818 KTD17 / ADR-0092:D17 — the third load kind, a reload that clears an earlier state's steps. A run
  // always writes it; it is optional on read so a summary written before it existed still decodes (ADR-0094:D27).
  step_resets: Schema.optional(NonNegativeInteger),
});
export type PageLoads = typeof PageLoadsSchema.Type;

const PageLoadTimingSchema = Schema.Struct({
  fixture_id: NonEmptyString,
  state_id: NonEmptyString,
  viewport: ViewportSizeSchema,
  edit_id: Schema.optional(NonEmptyString),
  wall_ms: NonNegativeInteger,
  explicit: Schema.Boolean,
  phases_ms: Schema.optional(Schema.Record({ key: NonEmptyString, value: NonNegativeInteger })),
});
export type PageLoadTiming = typeof PageLoadTimingSchema.Type;

export const SummaryCostsSchema = Schema.Struct({
  captures: NonNegativeInteger,
  wall_ms: NonNegativeInteger,
  files: NonNegativeInteger,
  bytes: NonNegativeInteger,
  page_loads: PageLoadsSchema,
});

export const BudgetRecordSchema = Schema.Struct({
  page_load_ms: Schema.optional(PositiveInteger),
  capture_ms: Schema.NullOr(FiniteNumber),
  run_ms: Schema.NullOr(FiniteNumber),
  ok: Schema.Boolean,
});
export type BudgetRecord = typeof BudgetRecordSchema.Type;

// The outcome matrix view is a plain data structure computed by `outcomeMatrixView`; it is carried
// verbatim. Its entries are validated loosely (shape, not enums) so the matrix module stays the
// single owner of the entry vocabulary.
const MatrixEntrySchema = Schema.Struct({
  source_obligation_id: NonEmptyString,
  verifier_kind: NonEmptyString,
  outcome_class: NonEmptyString,
  status: NonEmptyString,
  failure_tag: Schema.optional(Schema.String),
  unverified_reason: Schema.optional(Schema.String),
  healthy_control_ref: Schema.optional(Schema.String),
  instance_id: NonEmptyString,
  run_id: Schema.String,
  run_state: Schema.String,
  build_sha: Schema.String,
  fixture_hash: Schema.String,
  consumer: Schema.String,
  surface: Schema.String,
  viewport: Schema.String,
  source_revision: Schema.String,
  from_expected_state: Schema.Boolean,
});

export const OutcomeMatrixViewSchema = Schema.Struct({
  entries: Schema.Array(MatrixEntrySchema),
  healthy_not_passing: Schema.Array(Schema.String),
  build_identities: Schema.Array(Schema.String),
  fixture_hashes_by_class: Schema.Record({ key: Schema.String, value: Schema.Array(Schema.String) }),
  inconsistent: Schema.Array(Schema.String),
});

export const RunSummarySchema = Schema.Struct({
  head: Schema.Struct({ commit: CommitSha, dirty: Schema.Boolean }),
  inputs: Schema.Struct({
    contract_version: NonEmptyString,
    binding_version: NonEmptyString,
    profile_version: Schema.String,
    obligation_list_ref: Schema.String,
  }),
  served: Schema.Struct({ asset_identity: AssetIdentitySchema }),
  fixtures: Arr(Schema.Struct({ id: NonEmptyString, files: Arr(Schema.Struct({ path: NonEmptyString, sha256: Sha256Hex })) })),
  captures: Arr(CaptureRecordSchema),
  rows: Arr(LedgerRowSchema),
  matrix: OutcomeMatrixViewSchema,
  run_diagnostics: Arr(RunDiagnosticSchema),
  reconciliation: ReconciliationSchema,
  costs: SummaryCostsSchema,
  // Spans clean pages and deliberate edits. The costs above count clean pages only.
  page_load_timings: Schema.optional(Arr(PageLoadTimingSchema)),
  budget: BudgetRecordSchema,
  // Run bookkeeping a reader may want but the identity never depends on: absent from a hand-built
  // summary, present on every engine-written one.
  run_id: Schema.optional(NonEmptyString),
  started_at: Schema.optional(NonEmptyString),
  engine_version: Schema.optional(NonEmptyString),
  collector_version: Schema.optional(NonEmptyString),
  command_or_session: Schema.optional(Schema.String),
  environment: Schema.optional(EnvironmentSchema),
  capability_envelope: Schema.optional(Arr(Schema.Enums(ObservationCapability))),
  trigger_records: Schema.optional(Arr(TriggerRecordSchema)),
  interaction_receipts: Schema.optional(Arr(InteractionReceiptSchema)),
  collection_failures: Schema.optional(CollectionFailuresSchema),
  failures_by_rule: Schema.optional(FailuresByRuleSchema),
  // SIS-1820 U6 / ADR-0094:D112 — present only on a run given `--edits`; absent, the summary is today's (ADR-0094:D27).
  edit_check: Schema.optional(EditCheckSchema),
  mechanical_check: Schema.optional(Schema.Struct({
    ...EditCheckSchema.fields,
    planning_ms: NonNegativeInteger,
    probes: Schema.Array(Schema.Struct({ edit_id: Schema.String, change: Schema.String,
      targets: Schema.Array(Schema.Struct({ rule_id: Schema.String, claims: Schema.Array(Schema.String) })) })),
    incomplete: Schema.Array(Schema.Struct({ edit_id: Schema.String, rule_id: Schema.String, claim: Schema.String })),
    manual: Schema.Array(Schema.Struct({ rule_id: Schema.String, claims: Schema.Array(Schema.String), fields: Schema.Array(Schema.String) })),
  })),
});
export type RunSummary = typeof RunSummarySchema.Type;

export const decodeRunSummary = decodeWith(RunSummarySchema);

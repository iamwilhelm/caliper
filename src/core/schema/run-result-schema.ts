// NOTE spec §5(g) / R29 / I5 — the run result is the SET of rows plus diagnostics,
// reconciliation, costs, and identity. There is deliberately no field whose value
// summarizes the rows into a scalar (no pass rate, score, or count of passes):
// a summary is exactly the thing that lets seven passes hide an eighth
// `unverified` (F5). Excess properties are rejected at decode, so `pass_rate`
// cannot be smuggled in from outside either.
import * as Schema from "effect/Schema";
import { DiagnosticSeverity, FaultKind, FaultMechanism, Integration, Layout, ObservationCapability } from "../enums";
import { Arr, decodeWith, FiniteNumber, NonEmptyString, NonNegativeInteger } from "./decode";
import { LedgerRowSchema } from "./ledger-row-schema";
import { ManifestRefSchema } from "./manifest-schema";
import { EnvironmentSchema } from "./snapshot-schema";

export const RunDiagnosticSchema = Schema.Struct({
  severity: Schema.Enums(DiagnosticSeverity),
  code: NonEmptyString,
  message: Schema.String,
});
export type RunDiagnostic = typeof RunDiagnosticSchema.Type;

export const ReconciliationSchema = Schema.Struct({
  obligations_in: NonNegativeInteger,
  rows_out: NonNegativeInteger,
  missing: Arr(Schema.String),
  unlisted: Arr(Schema.String),
});
export type Reconciliation = typeof ReconciliationSchema.Type;

export const RunCostsSchema = Schema.Struct({
  wall_ms_by_phase: Schema.Record({ key: Schema.String, value: FiniteNumber }),
  captures: NonNegativeInteger,
  browser_ms: FiniteNumber,
  evaluations: NonNegativeInteger,
});
export type RunCosts = typeof RunCostsSchema.Type;

export const RunInputsSchema = Schema.Struct({
  contract_ids: Arr(Schema.Struct({ contract_id: NonEmptyString, contract_version: NonEmptyString })),
  profile_version: Schema.String,
  binding_ids: Arr(Schema.String),
  obligation_list_ref: Schema.String,
  manifest_refs: Arr(ManifestRefSchema),
});
export type RunInputs = typeof RunInputsSchema.Type;

// NOTE SIS-1341 KTD2 / R9 — the run's own record of whether a declared trigger was applied to a
// state, computed from the session's route invocations and network records (never from a label).
// Keyed by (state_id, trigger_id) without the run id so instance identity stays run-invariant; the
// ledger row prefixes the run id at translation.
export const TriggerRecordSchema = Schema.Struct({
  /** Independent page loads must each witness their own trigger. */
  layout: Schema.optional(Schema.Enums(Layout)),
  state_id: NonEmptyString,
  trigger_id: NonEmptyString,
  fault_kind: Schema.Enums(FaultKind),
  mechanism: Schema.Enums(FaultMechanism),
  applied: Schema.Boolean,
  observation: Schema.String,
  route_invocations: NonNegativeInteger,
});
export type TriggerRecord = typeof TriggerRecordSchema.Type;

export const RunResultSchema = Schema.Struct({
  run_id: NonEmptyString,
  started_at: NonEmptyString,
  engine_version: NonEmptyString,
  collector_version: NonEmptyString,
  inputs: RunInputsSchema,
  environment: Schema.optional(EnvironmentSchema),
  capability_envelope: Arr(Schema.Enums(ObservationCapability)),
  rows: Arr(LedgerRowSchema),
  run_diagnostics: Arr(RunDiagnosticSchema),
  reconciliation: ReconciliationSchema,
  costs: RunCostsSchema,
  integration: Schema.Enums(Integration),
  trigger_records: Schema.optional(Arr(TriggerRecordSchema)),
  dependency_declaration_ref: Schema.optional(NonEmptyString),
});
export type RunResult = typeof RunResultSchema.Type;

export const decodeRunResult = decodeWith(RunResultSchema);

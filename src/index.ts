// NOTE ADR-0094 D1 — the "." entry point is the PURE core: schema validation and
// rule evaluation over immutable observations. It performs no browser, filesystem,
// network, clock, or LLM calls; `src/core/boundary.test.ts` pins that with a static
// import scan. Anything that touches a browser lives under "./browser".
export const ENGINE_VERSION = "0.1.0";

export * from "./core/enums";
export * from "./core/result";
export { planCaptures, type CapturePlan, type CapturePlanInput } from "./core/plan/capture-plan";
export { canonicalJson } from "./core/identity";
export type { Cardinality, TransitionRef, RuleApplicability, RuleSubject, ForEach, Citation } from "./core/dvl/operands";
export { decodeProfile, type Profile, type Role } from "./core/schema/profile-schema";
export { decodeBinding, type Binding, type Confirmation, type VisiblePredicate, type ResponseDeclaration, type SetupStep, type Action, type FaultTrigger, type ObservedAsset, type SubjectKey, SetupStepKind, ActionKind } from "./core/schema/binding-schema";
export { decodeSnapshot, type Snapshot, type ObservedSubject, type ObservedElement, type Environment, type TransitionCapture, type InteractionReceipt, type InputReceipt, type Rect, type UnboundNativeControl, type ServedAssetRecord } from "./core/schema/snapshot-schema";
export { decodeObligationList, type ObligationList, type Obligation, type OutcomeBlock, type ReviewEvidenceRoute } from "./core/schema/obligations-schema";
export { decodeLedgerRow, RowStatus, type LedgerRow, type OutcomeRow, type SupportingItem, type RowApplicability } from "./core/schema/ledger-row-schema";
export { decodeManifestRef, decodeFreshnessDecision, decodeRecaptureRequest, decodeDependencyDeclaration, type ManifestRef, type FreshnessDecisionRecord, type RecaptureRequest, type DependencyDeclaration } from "./core/schema/manifest-schema";
export { decodeRunResult, type RunResult, type RunDiagnostic, type Reconciliation, type RunCosts, type TriggerRecord } from "./core/schema/run-result-schema";
export { decodeRunSummary, RunSummarySchema, type RunSummary, type AssetIdentity, type CaptureRecord, type PageLoads, type BudgetRecord } from "./core/schema/run-summary-schema";
export type { ContractProblem } from "./core/dvl/validate";
export { validateBinding } from "./core/validate/binding-validate";
export { validateObligationList, type ObligationListProblem } from "./core/validate/obligations-validate";
export { claimsOf } from "./core/edits/claims";
export { changeCss, type Change, type StyleChange } from "./core/dvl/change";
export { decodeEdits, EditBodyKind, LoadedEditKind, type EditBody, type EditsContext, type EditsFile, type LoadedEdit, type RunnableEdit } from "./core/edits/edits-schema";
export { lookupOperator, type OperatorObservation, type OperatorEvaluator } from "./core/operators/registry";
export { OutcomeKind, type OperatorOutcome } from "./core/operators/outcome";
export { evaluate, viewportClassOf, statesOf, classesOf, MOBILE_BREAKPOINT_PX, RuleDisposition, type EvaluateInput, type EvaluateOutput, type RuleVerdictEntry } from "./core/evaluate/evaluate";
export { scopeOf, ruleStatesOf, rowClassesOf, rowLabelOf, layoutOfWidth, DEFAULT_TEXT_SIZE_PX, type Scope } from "./core/scope/scope";
export type { SetupTarget, SetupGuard, SetupOperation, SetupInstruction, StateSetup } from "./core/dvl/setup";
export type { Program, Instruction, CompiledClaim } from "./core/dvl/program";
export { readInlineBinding } from "./core/dvl/source";
export { lintDesign, type DesignDiagnostic } from "./core/dvl/design";
export { exampleList } from "./core/dvl/examples";
export { compileDvl } from "./core/dvl/compile";
export { prepareRun, type BlockingDiagnostic, type PreparedRun } from "./core/evaluate/prepare-run";
export { buildRunResult, type RunResultInput } from "./core/evaluate/run-result";
export { reconcile, UNBOUND_CONTROL_PREFIX, type ReconcileRow } from "./core/evaluate/reconcile";
export { toLedgerRow, compareSemanticRows, type LedgerContext } from "./core/ledger/ledger-translate";
export { outcomeMatrixView, type OutcomeMatrixView, type MatrixEntry, type MatrixRun } from "./core/ledger/outcome-matrix";
export { decideOutcome, type OutcomeDecision, type OutcomeContext } from "./core/evaluate/classify";
export { createPending, toValidating, toCollecting, toEvaluating, toPass, toFail, toUnverified, type Instance, type TerminalInstance, type Evidence, type OutcomeAnnotation, type OutcomeEvidence } from "./core/evaluate/instance";
export { buildPacket, validatePacket, dispatchPacket, stubTransport, packetRegistry, perceptualUnverifiedRow, transportVerdict, type Packet, type PacketInput, type PerceptualVerdict, type TransportContext, type PacketTransport, type ExcludedFieldClass } from "./core/packet";

// NOTE ADR-0094 D5 / spec §6 — the rule-instance lifecycle as a TAGGED UNION with
// explicit transition constructors. The parameter TYPES are the guard: `toPass`
// takes only an Evaluating instance, so `Pending → Pass` (IT1) and `Collecting →
// Fail` (IT5) do not typecheck, and terminal states have no outgoing constructor
// (IT7/IT8). Value-level checks back the types for callers that cast: a pass
// needs a manifest, `current` evidence, at least one snapshot, and a resolved
// count consistent with its cardinality (IT3/IT6/AC27). Terminal values are
// deep-frozen — a disposition is immutable once emitted (I6).
import { CardinalityKind, EvidenceState, InstanceState, UnverifiedReason, type EvidenceClass, type FailureTag, type OutcomeClass, type VerifierKind } from "../enums";
import { canonicalJson, freezeDeep, sha256Hex } from "../identity";
import type { ResolvedRule } from "../profile/profile-resolve";
import { err, ok, type Result } from "../result";
import type { Cardinality } from "../dvl/operands";
import type { RowApplicability, SupportingItem } from "../schema/ledger-row-schema";
import type { ManifestRef } from "../schema/manifest-schema";
import type { ServedAssetRecord } from "../schema/snapshot-schema";

// NOTE SIS-1341 KTD4 — the outcome annotation a matrix row's terminal carries. It is constructed
// WITH the terminal (cloned, frozen), never assigned afterwards, and it is run-agnostic:
// `trigger_record_ref` is `<state_id>:<trigger_id>` here and gains the run id only on the ledger
// row, so two runs over the same inputs still differ only in instance ids.
export type OutcomeAnnotation = {
  readonly outcome_class: OutcomeClass;
  readonly failure_tag?: FailureTag;
  readonly trigger_record_ref?: string;
  readonly healthy_control_ref?: string;
};

/** The evidence-class facts the ledger row projects into its `evidence` object (R19 / R17). */
export type OutcomeEvidence = {
  readonly evidence_class?: EvidenceClass;
  readonly served_asset?: ServedAssetRecord;
  /** SIS-1769 / ADR-0094:D10 — a module-script close's drawn-mark count per figure element, in element order. */
  readonly drawn_marks?: readonly number[];
  readonly supporting?: readonly SupportingItem[];
};

/**
 * NOTE SIS-1816 KTD12 / ADR-0094:D61 / ADR-0094:D28 — what one judged rule instance was judged over: how many
 * states, widths and text sizes it saw, and for each subject the FEWEST elements it resolved in any judged capture
 * (never the sum, so a capture with zero cannot hide behind one with three). It rides on the terminal and the ledger
 * row's evidence so a reader sees the judged set, not only the verdict.
 */
export type RuleCounts = {
  readonly rule_id: string;
  /** The rule's authored revision when it differs from the row's obligation revision. */
  readonly source_revision?: string;
  readonly states: number;
  readonly widths: number;
  readonly text_sizes: number;
  readonly elements: Readonly<Record<string, number>>;
};

export type TerminalExtra = {
  readonly outcome?: OutcomeAnnotation;
  readonly outcome_evidence?: OutcomeEvidence;
  /** One entry per rule that judged the row (KTD12). */
  readonly counts?: readonly RuleCounts[];
  /** On a fail: every rule that failed the row, so the summary can group rows by rule (ADR-0094:D37). */
  readonly failing_rule_ids?: readonly string[];
};

export type Diagnostic = { readonly code: string; readonly message: string };

/**
 * SIS-1324 — the rule-granular reuse key: a hash over exactly what this verdict
 * READ — the obligation's contract block (id, revision, complete meaning) plus the resolved rules
 * whose judgment it aggregates (empty for rows no rule judged — routed, capability-unsupported,
 * no-rule). Editing one rule's threshold stales only the rows that rule judged, and stales them
 * even when the pixels are unchanged (a tightened threshold under an unchanged screenshot is a
 * different assertion — the pre-0.66.4 contract_version key could reuse that stale pass).
 */
export function ruleSha256Of(v: { readonly source_obligation_id: string; readonly source_revision: string; readonly complete_meaning: string }, rules: readonly ResolvedRule[]): string {
  return sha256Hex(canonicalJson({ complete_meaning: v.complete_meaning, rules, source_obligation_id: v.source_obligation_id, source_revision: v.source_revision }));
}

export type InstanceSeed = {
  readonly run_id: string;
  readonly source_obligation_id: string;
  readonly source_revision: string;
  readonly complete_meaning: string;
  readonly verifier_kind: VerifierKind;
  /** The ROW's applicability: its state word and its row label, never the obligation's where/width words. */
  readonly applicability: RowApplicability;
};

export type Evidence = {
  readonly manifest_ref: ManifestRef;
  readonly evidence_state: EvidenceState;
  readonly snapshot_refs: readonly string[];
  readonly expected: unknown;
  readonly observed: unknown;
  readonly unit: string;
  readonly tolerance: number;
  readonly resolved_count: number;
  readonly cardinality: Cardinality;
};

export type NotApplicable = { readonly authority: string; readonly rationale: string };

// NOTE run identity lives only in `instance_id`'s derivation, not as a field: two runs over the
// same inputs must differ ONLY in instance ids (evaluate.test "a different run_id changes only
// instance ids"), so the row's run_id is supplied by the ledger context instead.
type Base = Omit<InstanceSeed, "run_id"> & { readonly instance_id: string };

export type PendingInstance = Base & { readonly state: InstanceState.Pending };
export type ValidatingInstance = Base & { readonly state: InstanceState.Validating };
export type CollectingInstance = Base & { readonly state: InstanceState.Collecting; readonly rule: ResolvedRule };
export type EvaluatingInstance = Base & { readonly state: InstanceState.Evaluating; readonly rule: ResolvedRule; readonly snapshot_refs: readonly string[] };

type TerminalBase = Base & {
  readonly limitations: string;
  readonly evidence_state: EvidenceState;
  readonly not_applicable?: NotApplicable;
  readonly outcome?: OutcomeAnnotation;
  readonly outcome_evidence?: OutcomeEvidence;
  readonly rule_sha256?: string;
  readonly counts?: readonly RuleCounts[];
};

function outcomeFields(extra: TerminalExtra | undefined): { outcome?: OutcomeAnnotation; outcome_evidence?: OutcomeEvidence; counts?: readonly RuleCounts[] } {
  return {
    ...(extra?.outcome !== undefined ? { outcome: extra.outcome } : {}),
    ...(extra?.outcome_evidence !== undefined ? { outcome_evidence: extra.outcome_evidence } : {}),
    ...(extra?.counts !== undefined ? { counts: extra.counts } : {}),
  };
}

export type PassInstance = TerminalBase & { readonly state: InstanceState.Pass; readonly rule: ResolvedRule; readonly evidence: Evidence; readonly evidence_state: EvidenceState.Current };
export type FailInstance = TerminalBase & { readonly state: InstanceState.Fail; readonly rule: ResolvedRule; readonly evidence: Evidence; readonly failing_rule_ids: readonly string[] };
export type UnverifiedInstance = TerminalBase & {
  readonly state: InstanceState.Unverified;
  readonly rule?: ResolvedRule;
  readonly reason: UnverifiedReason;
  readonly diagnostics: readonly Diagnostic[];
};

export type TerminalInstance = PassInstance | FailInstance | UnverifiedInstance;
export type Instance = PendingInstance | ValidatingInstance | CollectingInstance | EvaluatingInstance | TerminalInstance;

/** Clone-then-freeze: a terminal instance owns its data; freezing never reaches into caller-owned inputs. */
function deepFreeze<T>(value: T): T {
  return freezeDeep(structuredClone(value));
}

/** instance_id = sha256 over the seed's identity fields — stable across runs of the same run_id. */
function instanceId(seed: InstanceSeed): string {
  return sha256Hex(JSON.stringify([seed.run_id, seed.source_obligation_id, seed.verifier_kind, seed.applicability.surface, seed.applicability.state, seed.applicability.viewport, seed.applicability.consumer]));
}

export function createPending(seed: InstanceSeed): PendingInstance {
  const { run_id: _run, ...rest } = seed;
  return { ...rest, instance_id: instanceId(seed), state: InstanceState.Pending };
}

export function toValidating(p: PendingInstance): ValidatingInstance {
  if (p.state !== InstanceState.Pending) throw new Error(`toValidating: expected a pending instance, got ${String(p.state)}`);
  return { ...p, state: InstanceState.Validating };
}

export function toCollecting(v: ValidatingInstance, input: { readonly rule: ResolvedRule }): CollectingInstance {
  if (v.state !== InstanceState.Validating) throw new Error(`toCollecting: expected a validating instance, got ${String(v.state)}`);
  return { ...v, state: InstanceState.Collecting, rule: input.rule };
}

export function toEvaluating(c: CollectingInstance, input: { readonly snapshot_refs: readonly string[] }): EvaluatingInstance {
  if (c.state !== InstanceState.Collecting) throw new Error(`toEvaluating: expected a collecting instance, got ${String(c.state)}`);
  if (input.snapshot_refs.length === 0) throw new Error("toEvaluating: nothing was observed (IT2 — an empty snapshot list cannot enter Evaluating)");
  return { ...c, state: InstanceState.Evaluating, snapshot_refs: input.snapshot_refs };
}

export type PassRefusal = { readonly reason: UnverifiedReason; readonly detail: string };

const PASS_LIMITATIONS = "Visibility established for display/visibility/hidden-attribute/zero-box, simple ancestor clipping, and sampled center-point occlusion only; geometry is not proof of perception.";

export function toPass(e: EvaluatingInstance, evidence: Evidence, extra?: TerminalExtra): Result<PassInstance, PassRefusal> {
  if ((e as { state: InstanceState }).state !== InstanceState.Evaluating) return err({ reason: UnverifiedReason.ContractInvalid, detail: `toPass: not an evaluating instance (${String((e as { state: unknown }).state)})` });
  if (evidence.manifest_ref === undefined || evidence.manifest_ref === null) return err({ reason: UnverifiedReason.ContractInvalid, detail: "a pass needs a manifest reference (AC27)" });
  if (evidence.evidence_state !== EvidenceState.Current) return err({ reason: UnverifiedReason.StaleArtifact, detail: `a pass needs current evidence; got ${evidence.evidence_state} (IT6)` });
  if (evidence.snapshot_refs.length === 0) return err({ reason: UnverifiedReason.SubjectMissing, detail: "a pass needs at least one observation" });
  if (evidence.cardinality.kind !== CardinalityKind.Absent && evidence.resolved_count === 0) return err({ reason: UnverifiedReason.SubjectMissing, detail: "zero matches cannot pass under a non-Absent cardinality (IT3)" });
  return ok(
    deepFreeze({
      ...e,
      state: InstanceState.Pass,
      evidence,
      evidence_state: EvidenceState.Current,
      limitations: PASS_LIMITATIONS,
      ...outcomeFields(extra),
    }),
  );
}

export function toFail(e: EvaluatingInstance, evidence: Evidence, extra?: TerminalExtra): FailInstance {
  if ((e as { state: InstanceState }).state !== InstanceState.Evaluating) throw new Error(`toFail: not an evaluating instance (${String((e as { state: unknown }).state)})`);
  return deepFreeze({
    ...e,
    state: InstanceState.Fail,
    evidence,
    // A fail always names the rules that failed it; one rule's row names that rule.
    failing_rule_ids: extra?.failing_rule_ids ?? [e.rule.rule_id],
    evidence_state: evidence.evidence_state,
    limitations: `Violation established by rendered observation under the collector's envelope; ${PASS_LIMITATIONS}`,
    ...outcomeFields(extra),
  });
}

export function toUnverified(
  from: ValidatingInstance | CollectingInstance | EvaluatingInstance,
  reason: UnverifiedReason,
  diagnostics: readonly Diagnostic[],
  extra: { readonly evidence_state?: EvidenceState; readonly not_applicable?: NotApplicable; readonly limitations?: string } & TerminalExtra = {},
): UnverifiedInstance {
  const s = (from as { state: InstanceState }).state;
  if (s !== InstanceState.Validating && s !== InstanceState.Collecting && s !== InstanceState.Evaluating) {
    throw new Error(`toUnverified: cannot leave a ${String(s)} instance`);
  }
  const base = from as Base & { rule?: ResolvedRule };
  const unverified: UnverifiedInstance = deepFreeze({
    ...base,
    state: InstanceState.Unverified,
    reason,
    diagnostics,
    evidence_state: extra.evidence_state ?? EvidenceState.Current,
    limitations: extra.limitations ?? `No verdict: ${reason}. ${diagnostics.map((d) => d.message).join(" ") || "evidence missing or unusable"}`.trim(),
    rule_sha256: ruleSha256Of(base, base.rule !== undefined ? [base.rule] : []),
    ...(extra.not_applicable !== undefined ? { not_applicable: extra.not_applicable } : {}),
    ...outcomeFields(extra),
  });
  return unverified;
}

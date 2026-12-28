// NOTE SIS-1341 KTD4 / spec-0409 §4.3 / §7 T9–T18 — the classification guards an outcome-matrix
// row passes through AFTER the ordinary observation has been judged. The guards consult three
// things and nothing else: the ENTRY's declared class and faces (never the observation — I1), the
// binding state's declared setup, and the run's own trigger records. That is what makes an error
// face that appeared for an ambient reason a `fail` of the healthy row (T10) and never a pass of
// the fault row (T14): the page cannot tell the two apart, the session's records can.
//
// This module is pure: it decides; `evaluate.ts` constructs the terminal instance from the
// decision so fail-dominates-unverified and the instance constructors stay in one place.
import { layoutOfWidth } from "../scope/scope";
import { AssetBoundary, CardinalityKind, EvidenceClass, FailureTag, OutcomeClass, UnverifiedReason } from "../enums";
import { assetBoundary, faultStepOf, type Binding } from "../schema/binding-schema";
import type { Cardinality, ClaimSpec } from "../dvl/operands";
import type { SupportingItem } from "../schema/ledger-row-schema";
import type { Obligation, OutcomeBlock } from "../schema/obligations-schema";
import type { TriggerRecord } from "../schema/run-result-schema";
import { SCRIPT_RESOURCE_TYPE, type ServedAssetRecord, type Snapshot } from "../schema/snapshot-schema";
import type { Diagnostic, OutcomeAnnotation, OutcomeEvidence } from "./instance";

export type OrdinaryState = "pass" | "fail" | "unverified";

export type OutcomeContext = {
  readonly obligation: Obligation;
  readonly outcome: OutcomeBlock;
  readonly binding: Binding;
  /** The snapshot taken under the entry's expected state, if any. */
  readonly snapshot: Snapshot | undefined;
  readonly trigger_records: readonly TriggerRecord[];
  /** The claims for this obligation and verifier kind, including declarations of absence. */
  readonly rules: readonly ClaimSpec[];
};

/** What the evaluator must construct. `keep` = the ordinary disposition, annotated. */
export type OutcomeDecision =
  | { readonly kind: "keep"; readonly annotation: OutcomeAnnotation; readonly evidence: OutcomeEvidence }
  | { readonly kind: "unverified"; readonly reason: UnverifiedReason; readonly diagnostics: readonly Diagnostic[]; readonly annotation: OutcomeAnnotation; readonly evidence: OutcomeEvidence }
  | { readonly kind: "fail"; readonly tag: FailureTag; readonly diagnostics: readonly Diagnostic[]; readonly expected: string; readonly observed: Readonly<Record<string, unknown>>; readonly annotation: OutcomeAnnotation; readonly evidence: OutcomeEvidence };

function cardinalityHolds(card: Cardinality, n: number): boolean {
  switch (card.kind) {
    case CardinalityKind.One:
      return n === 1;
    case CardinalityKind.AtLeastOne:
      return n >= 1;
    case CardinalityKind.Exactly:
      return n === card.n;
    case CardinalityKind.Absent:
      return n === 0;
  }
}

function resolvedCount(snapshot: Snapshot, semanticId: string | undefined): number | undefined {
  return snapshot.subjects.find((s) => s.semantic_id === semanticId)?.resolved_count;
}

function textOf(snapshot: Snapshot | undefined, semanticId: string | undefined): string {
  if (snapshot === undefined || semanticId === undefined) return "";
  const el = snapshot.subjects.find((s) => s.semantic_id === semanticId)?.elements[0];
  return el === undefined ? "" : (el.text.rendered_text ?? el.text.text_content ?? "");
}

/**
 * Whether the snapshot observed a declared face at all, and if so whether it resolved and RENDERS: an
 * unobserved face is a collection gap, an absent one is a fact, and one that is in the DOM without a
 * layout box or css-visibility is `hidden` — a `display:none` face does not keep a promise about what the
 * reader sees (gpt-6-astra review of SIS-1367).
 */
function faceObservation(snapshot: Snapshot, semanticId: string | undefined): "unobserved" | "absent" | "visibility-unknown" | "hidden" | "present" {
  if (semanticId === undefined) return "unobserved";
  const record = snapshot.subjects.find((s) => s.semantic_id === semanticId);
  if (record === undefined) return "unobserved";
  if (record.resolved_count === 0) return "absent";
  let unknown = record.elements.length < record.resolved_count;
  for (const { facts } of record.elements) {
    if (!facts.present || !facts.has_layout_box) continue;
    if (facts.css_visible) return "present";
    if (facts.css_visible === undefined) unknown = true;
  }
  return unknown ? "visibility-unknown" : "hidden";
}

function appliedRecord(records: readonly TriggerRecord[], stateId: string, triggerId?: string): TriggerRecord | undefined {
  return records.find((r) => r.state_id === stateId && r.applied && (triggerId === undefined || r.trigger_id === triggerId));
}

function supportingItems(outcome: OutcomeBlock): SupportingItem[] {
  return (outcome.supporting_evidence ?? []).map((s) => ({ family: s.family, can_close: false as const, ref: s.ref }));
}

/** What closes a healthy row: the delivered record and, for a module-script asset, the figure's drawn-mark count per element. */
type Closing = { readonly record: ServedAssetRecord | undefined; readonly drawn_marks?: readonly number[]; readonly why: string };

/**
 * The served-asset record that closes a healthy row. The boundary is the one the binding UNDER
 * EVALUATION declares for the closing asset (SIS-1769 KTD2 / ADR-0094:D9): a `worker` asset closes on
 * the SIS-1341 rule — delivered 200, body hash equal to the declared hash, and a Worker started from it;
 * a `module-script` asset closes on ADR-0094:D10 / D13 (`moduleScriptClosing`).
 */
function closingRecord(outcome: OutcomeBlock, binding: Binding, snapshot: Snapshot | undefined, rules: readonly ClaimSpec[]): Closing {
  const asset = outcome.closing_asset;
  if (asset === undefined) return { record: undefined, why: "no closing asset declared" };
  // NOTE adversarial review of PR #591 (F-3): `prepareRun` validates that the closing asset is a
  // declared `observed_asset`, but `evaluate` is public and can be handed a snapshot collected under
  // another binding. A record the CURRENT binding never declared is not this binding's observation,
  // whatever its hash says — the check has to hold at the evaluation boundary too.
  const declaration = (binding.observed_assets ?? []).find((a) => a.asset_id === asset.asset_id);
  if (declaration === undefined) {
    return { record: undefined, why: `closing_asset "${asset.asset_id}" is not a declared observed_asset of the binding under evaluation; a record for it cannot be this binding's observation` };
  }
  switch (assetBoundary(declaration)) {
    case AssetBoundary.Worker:
      return workerClosing(asset, snapshot);
    case AssetBoundary.ModuleScript:
      return moduleScriptClosing(asset, outcome, snapshot, rules);
  }
}

function workerClosing(asset: NonNullable<OutcomeBlock["closing_asset"]>, snapshot: Snapshot | undefined): Closing {
  const records = snapshot?.environment.served_assets;
  if (records === undefined) return { record: undefined, why: `no served-asset observation was collected for declared asset "${asset.asset_id}" (expected sha256 ${asset.expected_sha256})` };
  const mine = records.filter((r) => r.asset_id === asset.asset_id);
  if (mine.length === 0) return { record: undefined, why: `declared asset "${asset.asset_id}" (expected sha256 ${asset.expected_sha256}) was never delivered to the session` };
  const delivered = mine.filter((r) => r.status === 200 && r.sha256 === asset.expected_sha256);
  // NOTE SIS-1367 #3 (CRH-0035) — delivery of the right bytes is not the dependency boundary being
  // exercised: a page can request the genuine script over the network (200, matching hash) and render canned
  // geometry through a fake Worker. Only a record whose URL a Worker actually started from is
  // evidence that the served dependency computed the figure; the request-only record is supporting.
  const good = delivered.find((r) => r.worker_started);
  if (good !== undefined) return { record: good, why: "delivered and a Worker started from it" };
  if (delivered.length > 0) {
    return { record: undefined, why: `declared asset "${asset.asset_id}" was delivered with the declared hash (${delivered.map((r) => `${r.delivery} status ${r.status ?? "none"}`).join("; ")}) but no Worker started from it — fetched bytes are not an exercised dependency boundary (CRH-0035)` };
  }
  const seen = mine.map((r) => `${r.delivery} status ${r.status ?? "none"} sha256 ${r.sha256 ?? "none"} worker_started ${r.worker_started}`).join("; ");
  return { record: undefined, why: `declared asset "${asset.asset_id}" expected sha256 ${asset.expected_sha256} with status 200 and a started Worker; observed ${seen}` };
}

// NOTE SIS-1769 KTD2 / ADR-0094:D10, D11, D13 (CRH-0035) — a module on the main thread has no event
// like a Worker starting from its script, so its evidence is two independent halves, both required:
// (a) the session loaded the declared bytes AS CODE — one record delivered 200, with the declared hash,
// and resource type `script` (a fetch of the same bytes beside a canned figure is the case the Worker
// rule exists for, ADR-0094:D13); (b) the figure the entry names drew — every resolved element holds at
// least one drawn mark, and some rule of this obligation × kind lists it (so "passes its checks" can
// never pass on zero checks). Presence, rendering and every rule passing are already established before
// this point (the guards above run first, keeping today's dispositions). Each half is checked whether
// or not the other holds, so the one diagnostic names EVERY missing part. A zero or absent count is
// never a `fail`: the collector cannot tell an empty figure from one drawn where it cannot see (D11).
function moduleScriptClosing(asset: NonNullable<OutcomeBlock["closing_asset"]>, outcome: OutcomeBlock, snapshot: Snapshot | undefined, rules: readonly ClaimSpec[]): Closing {
  const missing: string[] = [];

  // (a) — a script load of the declared bytes that the page evaluated (ADR-0094:D13, D21). One record
  // must hold every part: two records that each hold half never combine. `worker_started` is not read.
  const records = snapshot?.environment.served_assets;
  const mine = (records ?? []).filter((r) => r.asset_id === asset.asset_id);
  const loaded = mine.find((r) => r.status === 200 && r.sha256 === asset.expected_sha256 && r.resource_type === SCRIPT_RESOURCE_TYPE && r.module_evaluated === true);
  if (loaded === undefined) {
    const expected = `a record of declared module-script asset "${asset.asset_id}" delivered with status 200, sha256 ${asset.expected_sha256}, resource type \`script\` and evaluated by the page (its URL ran in the page's JS coverage; a modulepreload or a fetch evaluates nothing)`;
    const evaluation = (r: ServedAssetRecord): string => (r.module_evaluated === undefined ? "evaluation not recorded" : r.module_evaluated ? "evaluated" : "not evaluated");
    if (records === undefined) missing.push(`${expected}: no served-asset observation was collected`);
    else if (mine.length === 0) missing.push(`${expected}: the asset was never delivered to the session`);
    else missing.push(`${expected}; observed ${mine.map((r) => `${r.delivery} status ${r.status ?? "none"} sha256 ${r.sha256 ?? "none"} resource type ${r.resource_type ?? "none recorded"}, ${evaluation(r)}`).join("; ")}`);
  }

  // (b) — the figure drew, and the obligation states checks on it.
  const figure = outcome.expected_outcome.faces?.rendered;
  const elements = snapshot?.subjects.find((s) => s.semantic_id === figure)?.elements ?? [];
  const drawn: number[] = [];
  const undrawn: string[] = [];
  elements.forEach((el, i) => {
    const n = el.drawn_marks;
    if (n !== undefined && n > 0) drawn.push(n);
    else undrawn.push(`element ${i + 1} of ${elements.length} ${n === undefined ? "holds no drawn-mark count" : "holds 0 drawn marks"}`);
  });
  if (elements.length === 0 || undrawn.length > 0) {
    missing.push(`figure subject "${figure}" must hold at least one drawn mark in each resolved element; ${elements.length === 0 ? "no element was observed" : undrawn.join(", ")}`);
  }
  if (!rules.some((r) => r.subjects.some((s) => s.semantic_id === figure))) {
    missing.push(`no rule of this obligation and kind lists figure subject "${figure}" among its subjects, so the figure's own checks are empty`);
  }

  if (loaded === undefined || missing.length > 0) return { record: undefined, why: missing.join("; and ") };
  return { record: loaded, drawn_marks: drawn, why: "a script load of the declared bytes, and the figure drew and passed its checks" };
}

export function decideOutcome(ordinary: OrdinaryState, ctx: OutcomeContext): OutcomeDecision {
  const { outcome, binding, snapshot } = ctx;
  const layout = binding.state_entry === "per-layout" && snapshot ? layoutOfWidth(snapshot.environment.viewport.w) : undefined;
  const trigger_records = ctx.trigger_records.filter(r => r.layout === layout);
  const state = outcome.expected_outcome.state;
  const faces = outcome.expected_outcome.faces;
  const base: OutcomeAnnotation = { outcome_class: outcome.outcome_class };
  const supporting = supportingItems(outcome);
  const supportingEvidence: OutcomeEvidence = supporting.length > 0 ? { evidence_class: EvidenceClass.Supporting, supporting } : {};
  const ruleViolation = (): OutcomeAnnotation => ({ ...base, failure_tag: FailureTag.RuleViolation });
  // An entry can require a count that no assertion uses. A missing mandatory
  // observation can neither prove absence nor establish a missing region.
  const missingCount = (subject: string | undefined, annotation: OutcomeAnnotation): OutcomeDecision => ({
    kind: "unverified", reason: UnverifiedReason.SubjectMissing,
    diagnostics: [{ code: "outcome-count-unobserved", message: `no count was recorded for "${subject}" in state "${state}"` }],
    annotation, evidence: supportingEvidence,
  });
  const missingVisibility = (subject: string | undefined, annotation: OutcomeAnnotation): OutcomeDecision => ({
    kind: "unverified", reason: UnverifiedReason.CapabilityUnsupported,
    diagnostics: [{ code: "outcome-visibility-unobserved", message: `visibility was not recorded for "${subject}" in state "${state}"` }],
    annotation, evidence: supportingEvidence,
  });

  // NOTE SIS-1367 #1 — the rules are judged on the snapshot of `applicability.state`, the class on
  // the snapshot of `expected_outcome.state`. `prepareRun` refuses a list where they differ, but
  // `evaluate` is public: enforced here too, or a caller can pass a healthy entry whose rules pass
  // on a fault snapshot while the clean healthy snapshot supplies the closing asset.
  if (ctx.obligation.applicability.state !== state) {
    return {
      kind: "unverified",
      reason: UnverifiedReason.ContractInvalid,
      diagnostics: [{ code: "outcome-state-mismatch", message: `entry "${ctx.obligation.source_obligation_id}" is judged on applicability.state "${ctx.obligation.applicability.state}" but classified on expected_outcome.state "${state}"; an outcome entry is judged and classified on ONE state` }],
      annotation: base,
      evidence: supportingEvidence,
    };
  }

  switch (outcome.outcome_class) {
    case OutcomeClass.Healthy: {
      // T11 — a fault-carrying state can never close a healthy row, whatever was observed.
      const declared = faultStepOf(binding, state);
      const applied = appliedRecord(trigger_records, state);
      if (declared !== undefined || applied !== undefined) {
        const who = declared !== undefined ? `binding state "${state}" declares fault step "${declared}"` : `trigger "${applied!.trigger_id}" was applied on state "${state}"`;
        return { kind: "unverified", reason: UnverifiedReason.ContaminatedState, diagnostics: [{ code: "contaminated-state", message: `${who}; a healthy row cannot be closed from a fault-carrying state (R15)` }], annotation: base, evidence: supportingEvidence };
      }
      if (snapshot === undefined) return { kind: "keep", annotation: base, evidence: supportingEvidence };
      // T10 — the designed error face on the healthy path is an ambient failure of the success promise.
      const errorCount = resolvedCount(snapshot, faces?.error);
      if (errorCount !== undefined && errorCount > 0) {
        const diagnostic = textOf(snapshot, faces?.diagnostic);
        return {
          kind: "fail",
          tag: FailureTag.Ambient,
          diagnostics: [{ code: "ambient-error-face", message: `error face "${faces?.error}" observed on the healthy path with no recorded trigger; diagnostic: ${diagnostic || "<none>"}` }],
          expected: `rendered face "${faces?.rendered}" and no "${faces?.error}" face on the healthy path (valid source, no fault applied)`,
          observed: { error_face_resolved: errorCount, diagnostic },
          annotation: { ...base, failure_tag: FailureTag.Ambient },
          evidence: supportingEvidence,
        };
      }
      // SIS-1367 #2 — the healthy promise is the RENDERED face; a contract whose rules only forbid the
      // error face would otherwise close a blank or permanently pending component on asset delivery.
      const rendered = faceObservation(snapshot, faces?.rendered);
      if (rendered === "visibility-unknown") return missingVisibility(faces?.rendered, base);
      if (rendered === "unobserved") {
        return { kind: "unverified", reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "rendered-face-unobserved", message: `rendered face "${faces?.rendered}" was not observed in the snapshot of state "${state}"; the healthy promise cannot be judged` }], annotation: base, evidence: supportingEvidence };
      }
      if (rendered === "absent" || rendered === "hidden") {
        return {
          kind: "fail",
          tag: FailureTag.RuleViolation,
          diagnostics: [{ code: rendered === "absent" ? "rendered-face-missing" : "rendered-face-hidden", message: rendered === "absent" ? `rendered face "${faces?.rendered}" resolved 0 on the healthy path` : `rendered face "${faces?.rendered}" is in the DOM but has no layout box / is not css-visible: nothing is rendered for the reader` }],
          expected: `rendered face "${faces?.rendered}" present and rendered on the healthy path (valid source, no fault applied)`,
          observed: { rendered_face_resolved: resolvedCount(snapshot, faces?.rendered), rendered_face_rendered: false, ...(errorCount === undefined ? {} : { error_face_resolved: errorCount }) },
          annotation: ruleViolation(),
          evidence: supportingEvidence,
        };
      }
      if (ordinary === "fail") return { kind: "keep", annotation: ruleViolation(), evidence: supportingEvidence };
      if (ordinary === "unverified") return { kind: "keep", annotation: base, evidence: supportingEvidence };
      if (errorCount === undefined) return missingCount(faces?.error, base);
      // T9 / T12 — the figure rendered and every rule passed; only delivery of the declared asset closes the row.
      const closing = closingRecord(outcome, binding, snapshot, ctx.rules);
      if (closing.record === undefined) {
        const families = supporting.map((s) => `${s.family} (${s.ref}) cannot close`).join("; ");
        return {
          kind: "unverified",
          reason: UnverifiedReason.ClosingEvidenceMissing,
          diagnostics: [{ code: "closing-evidence-missing", message: closing.why }, ...(families ? [{ code: "supporting-evidence", message: `supporting evidence recorded, cannot close: ${families}` }] : [])],
          annotation: base,
          evidence: supportingEvidence,
        };
      }
      return { kind: "keep", annotation: base, evidence: { evidence_class: EvidenceClass.Closing, served_asset: closing.record, ...(closing.drawn_marks !== undefined ? { drawn_marks: closing.drawn_marks } : {}), ...(supporting.length > 0 ? { supporting } : {}) } };
    }
    case OutcomeClass.InducedFault: {
      if (snapshot === undefined) return { kind: "keep", annotation: base, evidence: supportingEvidence };
      // T14 — without the session's own record that THIS trigger was applied on THIS state, the
      // face is indistinguishable from an accidental one.
      const applied = appliedRecord(trigger_records, state, outcome.fault_trigger_ref);
      if (applied === undefined) {
        const seen = trigger_records.map((r) => `${r.state_id}:${r.trigger_id} applied=${r.applied}`).join(", ") || "none";
        return { kind: "unverified", reason: UnverifiedReason.TriggerUnrecorded, diagnostics: [{ code: "trigger-unrecorded", message: `no applied trigger record for "${outcome.fault_trigger_ref}" on state "${state}" (records: ${seen}); the error face cannot be credited as induced` }], annotation: base, evidence: supportingEvidence };
      }
      const ref = `${state}:${applied.trigger_id}`;
      const annotated: OutcomeAnnotation = { ...base, trigger_record_ref: ref, ...(outcome.healthy_control_ref !== undefined ? { healthy_control_ref: outcome.healthy_control_ref } : {}) };
      // T15 — the trigger took no effect: the figure rendered under the fault state.
      const renderedCount = resolvedCount(snapshot, faces?.rendered);
      if (renderedCount !== undefined && renderedCount > 0) {
        return {
          kind: "fail",
          tag: FailureTag.TriggerIneffective,
          diagnostics: [{ code: "trigger-ineffective", message: `trigger "${applied.trigger_id}" was applied on state "${state}" (${applied.observation}) but the rendered face "${faces?.rendered}" appeared; the fault did not take` }],
          expected: `error face "${faces?.error}" and no "${faces?.rendered}" face under applied trigger "${applied.trigger_id}"`,
          observed: { rendered_face_resolved: renderedCount, trigger: applied.observation },
          annotation: { ...annotated, failure_tag: FailureTag.TriggerIneffective },
          evidence: supportingEvidence,
        };
      }
      // T16 — the error face is up but a promised region (the diagnostic, the retained source) is
      // gone: the promise "the diagnostic explains the source problem and the source stays visible"
      // is VIOLATED, not unobservable — a missing subject under a confirmed fault face is a fail.
      // "Absent" is decided from the snapshot's own subject records, never from the rules' unverified
      // reason: a rule naming a subject the binding never declared is a contract gap (nothing was
      // observed absent), and turning it into a product fail would misfile a binding defect.
      // SIS-1367 #2 — under an applied trigger the promise is the ERROR face with its diagnostic; a
      // blank or pending component (neither face) is not a designed failure and cannot close.
      const errorFace = faceObservation(snapshot, faces?.error);
      if (errorFace === "visibility-unknown") return missingVisibility(faces?.error, annotated);
      if (errorFace === "unobserved") {
        return { kind: "unverified", reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "error-face-unobserved", message: `error face "${faces?.error}" was not observed in the snapshot of state "${state}"; the induced fault cannot be judged` }], annotation: annotated, evidence: supportingEvidence };
      }
      if (errorFace === "absent" || errorFace === "hidden") {
        return {
          kind: "fail",
          tag: FailureTag.RuleViolation,
          diagnostics: [{ code: errorFace === "absent" ? "error-face-missing" : "error-face-hidden", message: `trigger "${applied.trigger_id}" was applied on state "${state}" (${applied.observation}), but the error face "${faces?.error}" ${errorFace === "absent" ? "never appeared" : "is in the DOM without a layout box / css-visibility"}` }],
          expected: `error face "${faces?.error}" rendered with its diagnostic "${faces?.diagnostic}" under applied trigger "${applied.trigger_id}"`,
          observed: { error_face_resolved: resolvedCount(snapshot, faces?.error), error_face_rendered: false, ...(renderedCount === undefined ? {} : { rendered_face_resolved: renderedCount }), trigger: applied.observation },
          annotation: { ...annotated, failure_tag: FailureTag.RuleViolation },
          evidence: supportingEvidence,
        };
      }
      const promised = ctx.rules.flatMap((r) => r.subjects).filter((s) => s.cardinality.kind !== CardinalityKind.Absent);
      const observedGone = promised.filter((s) => {
        const record = snapshot?.subjects.find((rec) => rec.semantic_id === s.semantic_id);
        return record !== undefined && !cardinalityHolds(s.cardinality, record.resolved_count);
      });
      const diagnosticCount = resolvedCount(snapshot, faces?.diagnostic);
      const regionMissing = diagnosticCount === 0 || observedGone.length > 0;
      if (regionMissing) {
        return {
          kind: "fail",
          tag: FailureTag.RuleViolation,
          diagnostics: [{ code: "fault-region-missing", message: `error face "${faces?.error}" observed under applied trigger "${applied.trigger_id}" but a promised region is absent (diagnostic resolved ${diagnosticCount ?? "unknown"}${observedGone.length > 0 ? `; observed absent: ${observedGone.map((s) => s.semantic_id).join(", ")}` : ""})` }],
          expected: `error face "${faces?.error}" with its diagnostic "${faces?.diagnostic}" and the retained source present under applied trigger "${applied.trigger_id}"`,
          observed: { error_face_resolved: resolvedCount(snapshot, faces?.error), ...(diagnosticCount === undefined ? {} : { diagnostic_resolved: diagnosticCount }) },
          annotation: { ...annotated, failure_tag: FailureTag.RuleViolation },
          evidence: supportingEvidence,
        };
      }
      // A JUDGED fault row IS a real-browser observation under a recorded trigger: its evidence
      // closes. An unverified one (stale artifact, unsupported capability, viewport mismatch) judged
      // nothing, so its evidence closes nothing.
      if (ordinary === "fail") return { kind: "keep", annotation: { ...annotated, failure_tag: FailureTag.RuleViolation }, evidence: { ...supportingEvidence, evidence_class: EvidenceClass.Closing } };
      if (ordinary === "pass" && renderedCount === undefined) return missingCount(faces?.rendered, annotated);
      if (ordinary === "pass" && diagnosticCount === undefined) return missingCount(faces?.diagnostic, annotated);
      if (ordinary === "pass") return { kind: "keep", annotation: annotated, evidence: { ...supportingEvidence, evidence_class: EvidenceClass.Closing } };
      return { kind: "keep", annotation: annotated, evidence: supportingEvidence };
    }
    case OutcomeClass.InvalidInput: {
      // NOTE adversarial review of PR #591 (F-4): the schema REQUIRES `invalid_fixture_ref` on an
      // invalid-input entry but nothing compared it to what was observed, so the pinned hash was
      // decoration — any fixture revision with the same DOM could close the row. The snapshot's
      // manifest carries the fixture it was taken on; the declared identity must be that one.
      const ref = outcome.invalid_fixture_ref;
      if (snapshot !== undefined && ref !== undefined) {
        const seen = snapshot.manifest_ref;
        if (seen.fixture_id !== ref.fixture_id || seen.fixture_hash !== ref.fixture_hash) {
          return {
            kind: "unverified",
            reason: UnverifiedReason.ContractInvalid,
            diagnostics: [{ code: "invalid-fixture-mismatch", message: `invalid-input entry declares fixture "${ref.fixture_id}" (${ref.fixture_hash}) but the snapshot was taken on "${seen.fixture_id}" (${seen.fixture_hash}); the observed input is not the declared invalid input` }],
            annotation: base,
            evidence: supportingEvidence,
          };
        }
      }
      // IT7 — the promise "no rich widget" is decidable only through a declared absence; a contract
      // without one would let presence terminate unverified instead of fail. SIS-1367 #2: the ENTRY
      // names which subjects (`expected_outcome.absent`); a rule declaring some other element absent
      // does not stand in for them, and their presence in the snapshot is a fail, not a pass.
      const required = outcome.expected_outcome.absent ?? [];
      if (required.length === 0) {
        return { kind: "unverified", reason: UnverifiedReason.ContractInvalid, diagnostics: [{ code: "no-declared-absence", message: `invalid-input entry "${ctx.obligation.source_obligation_id}" declares no expected_outcome.absent subject; the rich widget's presence could not fail (IT7)` }], annotation: base, evidence: supportingEvidence };
      }
      const declaredAbsent = new Set(ctx.rules.flatMap((r) => r.subjects.filter((s) => s.cardinality.kind === CardinalityKind.Absent).map((s) => s.semantic_id)));
      const undeclared = required.filter((id) => !declaredAbsent.has(id));
      if (undeclared.length > 0) {
        return { kind: "unverified", reason: UnverifiedReason.ContractInvalid, diagnostics: [{ code: "no-declared-absence", message: `invalid-input entry "${ctx.obligation.source_obligation_id}" expects ${undeclared.map((id) => `"${id}"`).join(", ")} absent but no rule declares it absent; its presence could not fail (IT7)` }], annotation: base, evidence: supportingEvidence };
      }
      if (snapshot !== undefined) {
        const unobserved = required.filter((id) => resolvedCount(snapshot, id) === undefined);
        if (unobserved.length > 0) {
          return { kind: "unverified", reason: UnverifiedReason.SubjectMissing, diagnostics: [{ code: "absent-subject-unobserved", message: `declared-absent subject(s) ${unobserved.join(", ")} were not observed in the snapshot of state "${state}"; absence cannot be judged` }], annotation: base, evidence: supportingEvidence };
        }
        // For a declared absence a hidden element is still a presence: the promise is "no widget", not "no visible widget".
        const present = required.filter((id) => resolvedCount(snapshot, id) !== 0);
        if (present.length > 0) {
          return {
            kind: "fail",
            tag: FailureTag.RuleViolation,
            diagnostics: [{ code: "absent-subject-present", message: `invalid input rendered ${present.map((id) => `"${id}" (resolved ${resolvedCount(snapshot, id)})`).join(", ")}; the promise for invalid input is the raw face with no rich widget` }],
            expected: `${required.map((id) => `"${id}"`).join(", ")} absent on the invalid-input path`,
            observed: Object.fromEntries(required.map((id) => [`${id}_resolved`, resolvedCount(snapshot, id)])),
            annotation: ruleViolation(),
            evidence: supportingEvidence,
          };
        }
      }
      if (ordinary === "fail") return { kind: "keep", annotation: ruleViolation(), evidence: { ...supportingEvidence, evidence_class: EvidenceClass.Closing } };
      if (ordinary === "pass") return { kind: "keep", annotation: base, evidence: { ...supportingEvidence, evidence_class: EvidenceClass.Closing } };
      return { kind: "keep", annotation: base, evidence: supportingEvidence };
    }
  }
}

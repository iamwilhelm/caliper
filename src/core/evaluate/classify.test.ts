// proves SIS-1341:AC2 (R12 ambient fails the healthy row; R13 no accidental credit; R14 defensive-UI pass does not waive; R15 contaminated)
//        SIS-1341:AC3 (R17 closing check; R19 supporting cannot close) / SIS-1341:AC4 (R16 ineffective trigger; R20 / R21 controls)
//        SIS-1341:AC5 (R23 / R27 / R37 row fields) / SIS-1341:P-legacy-1 / SIS-1346:AC4 / ADR-0094:D5 (amended by ADR-0092:D1) / ADR-0094:C-legacy-4 / ADR-0094:C-legacy-6
//        S5–S10 / T9–T18 / T21 / IT1 IT3 IT4 IT5 IT6 IT7 IT11 IT12 / I1 I2 I3 I5 I6 I7 / AC3 AC4 AC5 AC7 AC8-core AC9-core AC10-core AC17 AC18 / KTD4
// The outcome row is STATE-BEARING (spec §7): after the ordinary S5 observation, S6 classification consults the
// entry's DECLARED class + faces and the run's trigger records, then terminates S7/S8/S9. Tests drive the public
// `evaluate` with the worker-outcomes fixture family so the split between `judge` and `classifyOutcome` stays
// the implementer's. Every guard has a faithful control beside its violating input.
// Plausible violators: an evaluator that lets the fault-state error face pass the HEALTHY entry (the negative
// control is the same face passing the FAULT entry under a trigger record); one that reads "error face present"
// as the fault entry's pass without a record; one that accepts a 200 status as delivery (the control is hash
// equality); one that reclassifies a rendered face under a fault state as a healthy pass.
import { describe, expect, test } from "bun:test";
import { EvidenceClass, FailureTag, FreshnessDecision, InstanceState, Integration, Layout, OutcomeClass, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { toLedgerRow } from "../ledger/ledger-translate";
import type { LedgerContext } from "../ledger/ledger-translate";
import { decodeLedgerRow } from "../schema/ledger-row-schema";
import {
  ASSET_BOUNDARY,
  atLeastOne,
  faultTrigger,
  moduleAsset,
  moduleHealthyRules,
  moduleObservedAsset,
  moduleObservedAssetWithoutBoundary,
  moduleOrdinaryObligation,
  moduleScriptBinding,
  moduleScriptObligations,
  moduleScriptSnapshot,
  moduleHealthyObligation,
  MODULE_ASSET_ID,
  MODULE_HEALTHY_ID,
  MODULE_PAINT_ID,
  MODULE_SCRIPT_STATES,
  MODULE_SHA_TEST,
  D2_FAULT_ID,
  D2_HEALTHY_ID,
  D2_INVALID_ID,
  D2_TIMEOUT_ID,
  faultStep,
  freshness,
  invalidRules,
  faultRules,
  healthyRules,
  INVALID_FIXTURE_HASH_TEST,
  LAYOUT_TIMEOUT_MESSAGE,
  manifestRef,
  obligation,
  outcomeObligation,
  programFor,
  projectedVisibility,
  type TestClaim,
  servedAsset,
  SUPPORTING_FAMILIES,
  triggerRecord,
  WORKER_OUTCOMES_STATES as STATES,
  WORKER_SHA_TEST,
  workerOutcomesBinding,
  workerOutcomesClaims,
  workerOutcomesObligations,
  workerOutcomesSnapshot,
} from "../test-support";
import { evaluate } from "./evaluate";
import type { EvaluateInput } from "./evaluate";

type Overrides = Partial<Omit<EvaluateInput, "program">> & { readonly claims?: readonly TestClaim[] };

function input({ claims = workerOutcomesClaims(), ...overrides }: Overrides = {}): EvaluateInput {
  const context = {
    run_id: "run-1",
    engine_version: "0.1.0",
    binding: workerOutcomesBinding(),
    obligations: workerOutcomesObligations(),
    snapshots: [workerOutcomesSnapshot(STATES.healthy)],
    transitions: [],
    trigger_records: [],
    ...overrides,
  };
  return { ...context, program: programFor(claims, context) };
}

function terminal(out: ReturnType<typeof evaluate>) {
  if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
  return out.value.instances;
}
const byId = (instances: ReturnType<typeof terminal>, id: string) => instances.find((i) => i.source_obligation_id === id && i.verifier_kind === VerifierKind.Measure)!;
const run = (overrides: Overrides = {}) => terminal(evaluate(input(overrides)));

const ctx: LedgerContext = {
  run_id: "run-1",
  command_or_session: "caliper run …",
  engine_version: "0.1.0",
  collector_version: "1",
  profile_version: "1",
  build_sha: manifestRef().build_sha,
  artifact_revision: "1",
  fixture: { fixture_id: "worker-outcomes-faithful", content_hash: manifestRef().fixture_hash },
  artifact_paths: [],
  integration: Integration.Unverified,
};
const rowOf = (i: ReturnType<typeof byId>) => toLedgerRow(i, ctx);

const unverifiedReason = (i: ReturnType<typeof byId>) => (i.state === InstanceState.Unverified ? i.reason : `not-unverified:${i.state}`);
const diagnosticsOf = (i: ReturnType<typeof byId>) => (i.state === InstanceState.Unverified ? JSON.stringify(i.diagnostics) : JSON.stringify(rowOf(i)));

// A healthy binding state that ALSO applies a fault (the author's mistake R15 guards against).
function contaminatedBinding() {
  const b = workerOutcomesBinding();
  return { ...b, states: b.states.map((s) => (s.state_id === STATES.healthy ? { ...s, setup: [...s.setup, faultStep("reject")] } : s)) };
}

describe("classify — healthy row: T9 closing pass and its controls", () => {
  test("T9 / I3: rendered face + figure rules + served Worker with the declared hash → pass, class healthy, closing evidence with the served asset on the row", () => {
    const t5 = byId(run(), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Pass);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(t5.outcome?.failure_tag).toBeUndefined();
    expect(t5.outcome?.trigger_record_ref).toBeUndefined();
    const row = rowOf(t5);
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.served_asset).toMatchObject({ asset_id: "layout-worker", status: 200, sha256: WORKER_SHA_TEST, worker_started: true });
  });

  test("R18: a figure with only five of the six authored edges fails the healthy row as rule-violation, never a pass", () => {
    const five = workerOutcomesSnapshot(STATES.healthy);
    const snap = { ...five, subjects: five.subjects.map((s) => (s.semantic_id === "edge-sync-backend" ? { ...s, resolved_count: 0, elements: [] } : s.semantic_id === "edges" ? { ...s, resolved_count: 5, elements: s.elements.slice(0, 5) } : s)) };
    const t5 = byId(run({ snapshots: [snap] }), D2_HEALTHY_ID);
    expect(t5.state).not.toBe(InstanceState.Pass);
    if (t5.state === InstanceState.Fail) expect(t5.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  });
});

describe("classify — healthy row: T10 the ambient error face (R12 / I6 / IT1 / AC3)", () => {
  // 2026-11-24 — violators: classifying the first snapshot of the state alone (an error face drawn only at a narrower
  // width of the class never reached the row); classifying a row on another class's captures.
  describe("the row is classified on its own class's captures, at every width of it", () => {
    const at = (w: number, face: "rendered" | "error") => {
      const snap = workerOutcomesSnapshot(STATES.healthy, { face, snapshot_id: `s-${w}` });
      return { ...snap, environment: { ...snap.environment, viewport: { w, h: 720 } } };
    };
    const row = (viewport: ViewportClass, faces: readonly (readonly [number, "rendered" | "error"])[]) => {
      const obligations = { ...workerOutcomesObligations(), obligations: workerOutcomesObligations().obligations.map((o) => ({ ...o, applicability: { ...o.applicability, viewport } })) };
      const claims = workerOutcomesClaims().map((r) => ({ ...r, applicability: { ...r.applicability, viewport } }));
      const healthy = byId(run({ claims, obligations, snapshots: faces.map(([w, face]) => at(w, face)), requested_viewports: faces.map(([w]) => ({ w, h: 720 })) }), D2_HEALTHY_ID);
      return [healthy.state, healthy.outcome?.failure_tag];
    };

    test("an error face at 768 decides the desktop row although 1280, captured first, shows the rendered face", () => {
      expect(row(ViewportClass.Desktop, [[1280, "rendered"], [768, "rendered"]])).toEqual([InstanceState.Pass, undefined]);
      expect(row(ViewportClass.Desktop, [[1280, "rendered"], [768, "error"]])).toEqual([InstanceState.Fail, FailureTag.Ambient]);
    });

    test("an error face at a desktop width does not decide the mobile row, and one at 375 does", () => {
      expect(row(ViewportClass.Mobile, [[1280, "rendered"], [768, "error"], [375, "rendered"]])).toEqual([InstanceState.Pass, undefined]);
      expect(row(ViewportClass.Mobile, [[1280, "rendered"], [768, "rendered"], [375, "error"]])).toEqual([InstanceState.Fail, FailureTag.Ambient]);
    });

    test("a row whose class was not captured is not cleared by that: an error face at the captured class still decides it", () => {
      expect(row(ViewportClass.Mobile, [[1280, "error"]])).toEqual([InstanceState.Fail, FailureTag.Ambient]);
    });
  });

  test("T10: the error face observed on the healthy state → fail tagged ambient with the diagnostic text captured on the row", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error", diagnostic: "_Worker is not a constructor" })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Fail);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(JSON.stringify(rowOf(t5))).toContain("_Worker is not a constructor");
    if (t5.state === InstanceState.Fail) expect(JSON.stringify(t5.evidence.observed)).toContain("_Worker is not a constructor");
  });

  test("T10 holds even when the contract forgot to declare the error face absent — the guard keys on the entry's declared faces, not on a rule", () => {
    const claims = [...healthyRules().filter((r) => r.rule_id !== "t5-error-face-absent"), ...faultRules(), ...invalidRules()];
    const t5 = byId(run({ claims, snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error", diagnostic: "layout timeout" })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Fail);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(JSON.stringify(rowOf(t5))).toContain("layout timeout");
  });

  test("I6: an ambient error face is a FAIL, not an unverified — the artifact was observed and did not keep the promise", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error" })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Fail);
    expect(unverifiedReason(t5)).toBe(`not-unverified:${InstanceState.Fail}`);
  });

  test("R14 / AC4: a FULLY correct error face (source retained, diagnostic present) on the healthy state still fails the healthy row — and the same face passes the fault entry under a trigger record", () => {
    const healthyFace = workerOutcomesSnapshot(STATES.healthy, { face: "error" });
    const faultFace = workerOutcomesSnapshot(STATES.rejection, { face: "error", snapshot_id: "s-" + "f".repeat(62) });
    const instances = run({ snapshots: [healthyFace, faultFace], trigger_records: [triggerRecord()] });
    const t5 = byId(instances, D2_HEALTHY_ID);
    const t6 = byId(instances, D2_FAULT_ID);
    expect(t5.state).toBe(InstanceState.Fail);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(t6.state).toBe(InstanceState.Pass);
  });

  test("IT1: the ambient face never credits the fault row — in the same run T6 terminates unverified: trigger-unrecorded (its state was not established with a record)", () => {
    const instances = run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error" }), workerOutcomesSnapshot(STATES.rejection, { face: "error", snapshot_id: "s-" + "f".repeat(62) })], trigger_records: [] });
    expect(byId(instances, D2_HEALTHY_ID).state).toBe(InstanceState.Fail);
    const t6 = byId(instances, D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.TriggerUnrecorded);
  });
});

describe("classify — healthy row: T11 contaminated state (R15 / IT6 / AC5)", () => {
  test("T11: the healthy entry's binding state carries a fault step; the figure rendered anyway → unverified: contaminated-state, never pass", () => {
    const t5 = byId(run({ binding: contaminatedBinding() }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ContaminatedState);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(diagnosticsOf(t5)).toMatch(/reject|fault/);
  });

  test("T11: a trigger record applied on the healthy state (binding untouched) likewise → contaminated-state", () => {
    const t5 = byId(run({ trigger_records: [triggerRecord({ state_id: STATES.healthy })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ContaminatedState);
  });

  test("T11 dominates the observation: even an error face under a contaminated healthy state is contaminated-state, not ambient", () => {
    const t5 = byId(run({ binding: contaminatedBinding(), snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error" })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ContaminatedState);
  });

  test("IT6 negative control: a trigger record on a DIFFERENT state (the rejection state) leaves the healthy row a pass", () => {
    expect(byId(run({ trigger_records: [triggerRecord({ state_id: STATES.rejection })] }), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });
});

describe("classify — healthy row: T12 supporting evidence cannot close (R17 / R19 / IT3 / AC7)", () => {
  // Regression: adversarial review of PR #591 F-3 — prepareRun checks the closing asset is declared, but
  // `evaluate` is public: a faithful snapshot (served record present, hash right) handed in beside a binding
  // that declares NO observed_assets must not close — the record is not THIS binding's observation.
  test("F-3: a served record for an asset the binding under evaluation never declared cannot close → unverified: closing-evidence-missing naming the undeclared asset", () => {
    const b = workerOutcomesBinding();
    const undeclared = { ...b, observed_assets: [] };
    const t5 = byId(run({ binding: undeclared }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(diagnosticsOf(t5)).toContain("not a declared observed_asset");
  });

  test("T12: rendered face and rules pass but NO served-asset record → unverified: closing-evidence-missing naming the declared hash", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [] })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(diagnosticsOf(t5)).toContain(WORKER_SHA_TEST);
  });

  test("T12: a served asset with status 200 but a DIFFERENT body hash (a substituted Worker) cannot close — diagnostics name declared and observed hashes", () => {
    const other = "ab".repeat(32);
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [servedAsset({ sha256: other })] })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(diagnosticsOf(t5)).toContain(WORKER_SHA_TEST);
    expect(diagnosticsOf(t5)).toContain(other);
  });

  test("T12: a 404 for the declared asset (packaging regression, §8.5) cannot close even if the hash field matches", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [servedAsset({ status: 404 })] })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
  });

  test("T12: no served_assets field on the environment at all (a collector that did not observe) → closing-evidence-missing, never a pass by omission", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: undefined })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
  });

  test("R19 / I7: the five supporting families appear on the row as supporting items with can_close: false; the evidence class is never closing", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [] })] }), D2_HEALTHY_ID);
    const row = rowOf(t5);
    expect(row.evidence.supporting?.map((s) => s.family).sort()).toEqual([...SUPPORTING_FAMILIES].sort());
    for (const s of row.evidence.supporting ?? []) expect(s.can_close).toBe(false);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
    expect(diagnosticsOf(t5)).toMatch(/cannot close/i);
  });

  test("I7 on the pass row too: the closing pass still lists its supporting items as can_close: false — nothing aggregates them into the closing class", () => {
    const row = rowOf(byId(run(), D2_HEALTHY_ID));
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.supporting?.length).toBe(SUPPORTING_FAMILIES.length);
    for (const s of row.evidence.supporting ?? []) expect(s.can_close).toBe(false);
  });
});

describe("classify — induced-fault row: T13 pass and T14 trigger-unrecorded (R9 / R10 / R13 / I2 / IT4 / IT5)", () => {
  const faultRun = (overrides: Overrides = {}) => run({ snapshots: [workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()], ...overrides });

  test("a per-layout mobile fault needs its own receipt", () => {
    const binding = { ...workerOutcomesBinding(), state_entry: "per-layout" as const };
    const verdict = (layout?: Layout) => byId(faultRun({ binding, trigger_records: [{ ...triggerRecord(), layout }] }), D2_FAULT_ID);
    expect(unverifiedReason(verdict(Layout.Desktop))).toBe(UnverifiedReason.TriggerUnrecorded);
    expect(unverifiedReason(verdict())).toBe(UnverifiedReason.TriggerUnrecorded);
    expect(verdict(Layout.Mobile).state).toBe(InstanceState.Pass);
  });

  test("T13 / I2: error face under the rejection state with its trigger applied → pass citing `<state>:<trigger>` on the instance, `<run>/<state>/<trigger>` on the row, and the healthy control", () => {
    const t6 = byId(faultRun(), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Pass);
    expect(t6.outcome).toMatchObject({ outcome_class: OutcomeClass.InducedFault, trigger_record_ref: `${STATES.rejection}:reject`, healthy_control_ref: D2_HEALTHY_ID });
    const row = rowOf(t6);
    expect(row.outcome?.trigger_record_ref).toBe(`run-1/${STATES.rejection}/reject`);
    expect(row.outcome?.healthy_control_ref).toBe(D2_HEALTHY_ID);
    expect(row.outcome?.integration).toBe(Integration.Unverified);
  });

  test("T14 / R13: the same face with NO trigger record → unverified: trigger-unrecorded (the face is correct; the record is what distinguishes deliberate from accidental)", () => {
    const t6 = byId(faultRun({ trigger_records: [] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.TriggerUnrecorded);
    expect(t6.outcome?.outcome_class).toBe(OutcomeClass.InducedFault);
  });

  test("T14 / IT14: a record with applied: false (route installed, never invoked) is not a record of application → trigger-unrecorded", () => {
    const t6 = byId(faultRun({ trigger_records: [triggerRecord({ applied: false, route_invocations: 0, observation: "route never invoked" })] }), D2_FAULT_ID);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.TriggerUnrecorded);
  });

  test("IT4: a record for a DIFFERENT state (healthy) does not credit the rejection state's row → trigger-unrecorded", () => {
    const t6 = byId(faultRun({ trigger_records: [triggerRecord({ state_id: STATES.healthy })] }), D2_FAULT_ID);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.TriggerUnrecorded);
  });

  test("IT4: a record for a different TRIGGER on the same state (stall applied, reject expected) does not credit the row → trigger-unrecorded", () => {
    const t6 = byId(faultRun({ trigger_records: [triggerRecord({ trigger_id: "stall" })] }), D2_FAULT_ID);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.TriggerUnrecorded);
  });

  test("IT4 / IT5: a healthy-state snapshot showing the error face is never reused as the fault row's observation — T6 stays state-unreachable, T5 fails ambient", () => {
    const instances = run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error" })], trigger_records: [triggerRecord()] });
    expect(byId(instances, D2_HEALTHY_ID).state).toBe(InstanceState.Fail);
    const t6 = byId(instances, D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t6)).toBe(UnverifiedReason.StateUnreachable);
  });

  test("§8.6: the layout-timeout entry passes under its own `stall` record with the page's generic `layout timeout` diagnostic and retained source", () => {
    const s7 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.timeout, { diagnostic: LAYOUT_TIMEOUT_MESSAGE })], trigger_records: [triggerRecord({ state_id: STATES.timeout, trigger_id: "stall" })] }), D2_TIMEOUT_ID);
    expect(s7.state).toBe(InstanceState.Pass);
    expect(s7.outcome?.trigger_record_ref).toBe(`${STATES.timeout}:stall`);
  });
});

describe("classify — induced-fault row: T15 trigger-ineffective and T16 rule-violation (R16 / R20 / AC8 / AC10)", () => {
  test("T15 / R16: trigger applied but the RENDERED face appeared under the fault state → fail tagged trigger-ineffective; it is not reclassified as a healthy pass", () => {
    const instances = run({ snapshots: [workerOutcomesSnapshot(STATES.rejection, { face: "rendered" })], trigger_records: [triggerRecord()] });
    const t6 = byId(instances, D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Fail);
    expect(t6.outcome?.failure_tag).toBe(FailureTag.TriggerIneffective);
    expect(byId(instances, D2_HEALTHY_ID).state).not.toBe(InstanceState.Pass);
  });

  test("T16 / AC8: trigger applied, error face shown, but the authored source is NOT retained → fail tagged rule-violation", () => {
    const t6 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.rejection, { source: "" })], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Fail);
    expect(t6.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  });

  test("T16 / AC8: trigger applied, error face shown, but the diagnostic subject resolves to nothing → fail tagged rule-violation (not subject-missing)", () => {
    const base = workerOutcomesSnapshot(STATES.rejection);
    const noDiagnostic = { ...base, subjects: base.subjects.map((s) => (s.semantic_id === "error-p" ? { ...s, resolved_count: 0, elements: [] } : s)) };
    const t6 = byId(run({ snapshots: [noDiagnostic], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Fail);
    expect(t6.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  });

  // Regression: review TR-0159 F-2 — a rule naming a subject the BINDING never declared ends unverified:
  // subject-missing for a contract gap, not an observed absence; the T16 guard must not turn it into a
  // product `fail: rule-violation`. Absence is decided from the snapshot's subject records only.
  test("T16 boundary: trigger applied, faithful error face, but a fault rule names an undeclared binding subject → unverified (contract gap), never rule-violation", () => {
    const ghostRule = { ...faultRules()[2]!, rule_id: "t6-ghost", subjects: faultRules()[2]!.subjects.map((sub) => ({ ...sub, semantic_id: "ghost-region" })) };
    const claims = [...healthyRules(), ...faultRules(), ghostRule, ...invalidRules()];
    const t6 = byId(run({ claims, snapshots: [workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Unverified);
    expect(t6.outcome?.failure_tag).toBeUndefined();
  });

  // Regression: review TR-0159 F-3 — only a JUDGED fault row's evidence closes; an unverified one judged nothing.
  test("R19: an induced-fault row that ends unverified for a non-observation reason (stale artifact) carries no closing evidence class", () => {
    const t6 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()], freshness: [freshness(FreshnessDecision.Stale, [D2_FAULT_ID])] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Unverified);
    expect(rowOf(t6).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("AC8 control: the faithful fault observation passes (so the two rule-violation variants above are rejected for their reason, not by a reject-all)", () => {
    expect(byId(run({ snapshots: [workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()] }), D2_FAULT_ID).state).toBe(InstanceState.Pass);
  });
});

describe("classify — invalid-input row: T17 / T18 / IT7 (R21 / AC9)", () => {
  const invalidRun = (overrides: Overrides = {}) => run({ snapshots: [workerOutcomesSnapshot(STATES.invalid)], ...overrides });

  test("T17: raw editable text, lint marker present, the diagram widget declared absent resolving to zero → pass, class invalid-input, no trigger ref", () => {
    const ac7 = byId(invalidRun(), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Pass);
    expect(ac7.outcome?.outcome_class).toBe(OutcomeClass.InvalidInput);
    expect(ac7.outcome?.trigger_record_ref).toBeUndefined();
  });

  // Regression: adversarial review of PR #591 F-4 — the schema requires invalid_fixture_ref but nothing compared
  // it to the snapshot's manifest, so the pinned hash was decoration: any fixture revision with the same DOM closed.
  test("F-4: the declared invalid_fixture_ref must match the snapshot's fixture — a different pinned hash → unverified: contract-invalid naming both identities", () => {
    const other = "cd".repeat(32);
    const ac7 = byId(invalidRun({ obligations: workerOutcomesObligations({ invalid_fixture_hash: other }) }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(ac7)).toBe(UnverifiedReason.ContractInvalid);
    expect(diagnosticsOf(ac7)).toContain(other);
    expect(diagnosticsOf(ac7)).toContain(INVALID_FIXTURE_HASH_TEST);
  });

  test("F-4 negative control: the faithful invalid fixture with its own pinned hash still passes (T17 unchanged)", () => {
    expect(byId(invalidRun(), D2_INVALID_ID).state).toBe(InstanceState.Pass);
  });

  test("T18 / AC9: the diagram widget rendered anyway (declared absent, resolved 1) → fail tagged rule-violation — presence fails, it does not go unverified", () => {
    const base = workerOutcomesSnapshot(STATES.invalid);
    const widget = { ...base, subjects: base.subjects.map((s) => (s.semantic_id === "diagram-face" ? { ...s, resolved_count: 1, elements: [base.subjects.find((x) => x.semantic_id === "editor")!.elements[0]!] } : s)) };
    const ac7 = byId(invalidRun({ snapshots: [widget] }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Fail);
    expect(ac7.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  });

  test("§8.7: the invalid fixture entering the layout ERROR face instead of the raw face → fail rule-violation (the promise for invalid input is the raw face)", () => {
    const base = workerOutcomesSnapshot(STATES.invalid);
    const errorFace = { ...base, subjects: base.subjects.map((s) => (s.semantic_id === "error-face" || s.semantic_id === "diagram-face" ? { ...s, resolved_count: 1, elements: [base.subjects.find((x) => x.semantic_id === "editor")!.elements[0]!] } : s)) };
    const ac7 = byId(invalidRun({ snapshots: [errorFace] }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Fail);
    expect(ac7.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  });

  test("IT7: an invalid-input entry whose rules declare NO subject absent terminates unverified: contract-invalid — presence cannot be silently unverified", () => {
    const claims = [...healthyRules(), ...faultRules(), ...invalidRules().filter((r) => !/absent/.test(r.rule_id))];
    const ac7 = byId(invalidRun({ claims }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(ac7)).toBe(UnverifiedReason.ContractInvalid);
    expect(diagnosticsOf(ac7)).toMatch(/absent/);
  });
});

describe("classify — invariants across the matrix (I1 / I5 / IT11 / IT12 / R35 / R36 / R37 / AC17 / AC18)", () => {
  test("I1: the class comes from the ENTRY — identical error-face observations under the healthy and rejection states get different verdicts by class, never by observation", () => {
    const instances = run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { face: "error" }), workerOutcomesSnapshot(STATES.rejection, { face: "error", snapshot_id: "s-" + "f".repeat(62) })], trigger_records: [triggerRecord()] });
    const t5 = byId(instances, D2_HEALTHY_ID);
    const t6 = byId(instances, D2_FAULT_ID);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(t6.outcome?.outcome_class).toBe(OutcomeClass.InducedFault);
    expect([t5.state, t6.state]).toEqual([InstanceState.Fail, InstanceState.Pass]);
  });

  test("I5 / IT12: every matrix entry receives a terminal instance even when only the healthy state was captured — the others are state-unreachable, never absent", () => {
    const instances = run();
    expect(instances.map((i) => i.source_obligation_id).sort()).toEqual([D2_INVALID_ID, D2_TIMEOUT_ID, D2_FAULT_ID, D2_HEALTHY_ID].sort());
    for (const id of [D2_FAULT_ID, D2_TIMEOUT_ID, D2_INVALID_ID]) expect(unverifiedReason(byId(instances, id))).toBe(UnverifiedReason.StateUnreachable);
  });

  test("I5: a matrix entry with no rule in the contract is a subject-missing row carrying its class, not an omission", () => {
    const claims = [...healthyRules(), ...faultRules()];
    const ac7 = byId(run({ claims }), D2_INVALID_ID);
    expect(unverifiedReason(ac7)).toBe(UnverifiedReason.SubjectMissing);
    expect(ac7.outcome?.outcome_class).toBe(OutcomeClass.InvalidInput);
  });

  test("IT11 / R35 / T21: evaluating the same inputs under two run ids yields identical dispositions, tags and refs — only instance ids differ", () => {
    const snapshots = [workerOutcomesSnapshot(STATES.healthy, { face: "error" }), workerOutcomesSnapshot(STATES.rejection, { snapshot_id: "s-" + "f".repeat(62) })];
    const a = run({ run_id: "run-1", snapshots, trigger_records: [triggerRecord()] });
    const b = run({ run_id: "run-2", snapshots, trigger_records: [triggerRecord()] });
    const strip = (xs: { instance_id: string }[]) => xs.map(({ instance_id: _id, ...rest }) => rest);
    expect(strip(a)).toEqual(strip(b));
    expect(a.map((i) => i.instance_id)).not.toEqual(b.map((i) => i.instance_id));
    expect(a.map((i) => i.outcome?.failure_tag ?? i.outcome?.trigger_record_ref ?? null)).toContain(FailureTag.Ambient);
  });

  test("R36 / AC17: every outcome row's limitations state the perceptual boundary (structure is not legibility, perception, or accessibility)", () => {
    for (const i of run()) expect(rowOf(i).limitations).toMatch(/legib|percept|accessib/i);
  });

  test("R37 / AC18: outcome rows are distinguishable from non-matrix rows by outcome.outcome_class while verifier.kind stays measure", () => {
    const list = workerOutcomesObligations({}, [...workerOutcomesObligations().obligations, obligation("DSB-9200:C5")]);
    const instances = run({ obligations: list });
    const rows = instances.map(rowOf);
    const matrixRows = rows.filter((r) => r.contract.source_obligation_id.startsWith("WORKER:"));
    expect(matrixRows).toHaveLength(4);
    for (const r of matrixRows) {
      expect(Object.values(OutcomeClass)).toContain(r.outcome?.outcome_class);
      expect(r.verifier.kind).toBe(VerifierKind.Measure);
    }
    expect(rows.find((r) => r.contract.source_obligation_id === "DSB-9200:C5")?.outcome).toBeUndefined();
  });

  test("R27: every outcome row carries outcome.integration = unverified from the ledger context", () => {
    for (const i of run()) expect(rowOf(i).outcome?.integration).toBe(Integration.Unverified);
  });

  test("R49 holds for trigger records too: `prior_trigger_records` is not an input (type level)", () => {
    // @ts-expect-error trigger records are this run's own records; a prior run's cannot be handed in
    const withPrior: EvaluateInput = { ...input(), prior_trigger_records: [triggerRecord()] };
    expect(withPrior.run_id).toBe("run-1");
  });

  test("a classed entry with a transported not_applicable is still transported, never classified into a pass", () => {
    const na = outcomeObligation("healthy", { not_applicable: { authority: "WORKER §Scope", rationale: "test transport" } });
    const t5 = byId(run({ obligations: workerOutcomesObligations({}, [na]) }), D2_HEALTHY_ID);
    expect(t5.state).not.toBe(InstanceState.Pass);
    expect(t5.not_applicable).toEqual({ authority: "WORKER §Scope", rationale: "test transport" });
  });
});

// ---------------------------------------------------------------------------------------------
// SIS-1367 — cross-model adversarial review of the merged PR #591 (gpt-6-astra). Each block names
// the finding it closes; every test below FAILED on master before the fix.

/** A snapshot of `state` with the named subjects blanked out (resolved 0, no elements). */
function blanked(state: string, ids: readonly string[], opts: Parameters<typeof workerOutcomesSnapshot>[1] = {}) {
  const snap = workerOutcomesSnapshot(state, opts);
  return { ...snap, subjects: snap.subjects.map((s) => (ids.includes(s.semantic_id) ? { ...s, resolved_count: 0, elements: [] } : s)) };
}
/** A snapshot of `state` with the named subjects REMOVED from the observation (never observed at all). */
function unobserved(state: string, ids: readonly string[]) {
  const snap = workerOutcomesSnapshot(state);
  return { ...snap, subjects: snap.subjects.filter((s) => !ids.includes(s.semantic_id)) };
}
const ERROR_FACE_SUBJECTS = ["error-face", "error-p", "error-pre"];
const failTag = (i: ReturnType<typeof byId>) => (i.state === InstanceState.Fail ? i.outcome?.failure_tag : `not-fail:${i.state}`);

describe("SIS-1367 #1 — judgment and closing evidence must come from ONE state, enforced at the evaluate boundary", () => {
  const rejectionApplicability = { surface: "diagram-block", state: STATES.rejection, viewport: workerOutcomesObligations().obligations[0]!.applicability.viewport, consumer: "worker-outcomes" };

  test("a healthy entry whose applicability.state is the rejection state (rules judged on the fault snapshot) while expected_outcome.state is healthy → unverified: contract-invalid, never a closing pass", () => {
    const healthy = outcomeObligation("healthy", { applicability: rejectionApplicability });
    const claims = faultRules(D2_HEALTHY_ID, STATES.rejection);
    const t5 = byId(run({ claims, obligations: workerOutcomesObligations({}, [healthy]), snapshots: [workerOutcomesSnapshot(STATES.healthy), workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ContractInvalid);
    expect(diagnosticsOf(t5)).toMatch(new RegExp(`${STATES.rejection}.*${STATES.healthy}|${STATES.healthy}.*${STATES.rejection}`));
    expect(rowOf(t5).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("the entry's states agree but its RULES point at the rejection state → every such rule is unverified (applicability-mismatch) and the row cannot close", () => {
    const claims = faultRules(D2_HEALTHY_ID, STATES.rejection);
    const t5 = byId(run({ claims, snapshots: [workerOutcomesSnapshot(STATES.healthy), workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(diagnosticsOf(t5)).toMatch(/applicability-mismatch|state/);
    expect(rowOf(t5).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("negative control: states agree and rules address the healthy state → the T9 pass is unchanged", () => {
    expect(byId(run(), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });
});

describe("SIS-1367 #2 — a passing rule set cannot close an outcome whose required face never appeared", () => {
  test("healthy: contract with ONLY the error-face-absent rule, blank component (no rendered face, no error face), asset delivered → fail tagged rule-violation naming the rendered face, never a closing pass", () => {
    const claims = healthyRules().filter((r) => r.rule_id === "t5-error-face-absent");
    const t5 = byId(run({ claims, snapshots: [blanked(STATES.healthy, ["rendered-face", "nodes", "edges"])] }), D2_HEALTHY_ID);
    expect(failTag(t5)).toBe(FailureTag.RuleViolation);
    expect(JSON.stringify(rowOf(t5))).toMatch(/rendered-face/);
    expect(rowOf(t5).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("healthy: the rendered face was never OBSERVED (no subject record at all) → unverified: subject-missing, not a fail and not a pass", () => {
    const claims = healthyRules().filter((r) => r.rule_id === "t5-error-face-absent");
    const t5 = byId(run({ claims, snapshots: [unobserved(STATES.healthy, ["rendered-face"])] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("induced-fault: contract with ONLY the rendered-face-absent rule, trigger applied, but the error face never appeared (blank / permanently pending) → fail tagged rule-violation, no closing evidence", () => {
    const claims = faultRules().filter((r) => r.rule_id.endsWith("rendered-face-absent"));
    const t6 = byId(run({ claims, snapshots: [blanked(STATES.rejection, ERROR_FACE_SUBJECTS)], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(failTag(t6)).toBe(FailureTag.RuleViolation);
    expect(JSON.stringify(rowOf(t6))).toMatch(/error-face/);
    expect(rowOf(t6).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("induced-fault negative control: the same one-rule contract with the faithful error face still passes", () => {
    const claims = faultRules().filter((r) => r.rule_id.endsWith("rendered-face-absent"));
    const t6 = byId(run({ claims, snapshots: [workerOutcomesSnapshot(STATES.rejection)], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(t6.state).toBe(InstanceState.Pass);
  });

  test("invalid-input: an Absent rule on an UNRELATED subject (error-face) does not satisfy the declared widget absence — with the widget present the row fails rule-violation, never passes", () => {
    const claims = invalidRules().filter((r) => r.rule_id === "ac7-error-face-absent" || r.rule_id === "ac7-lint-marker");
    const snap = workerOutcomesSnapshot(STATES.invalid);
    const withWidget = { ...snap, subjects: snap.subjects.map((s) => (s.semantic_id === "diagram-face" ? { ...s, resolved_count: 1, elements: [snap.subjects.find((x) => x.semantic_id === "editor")!.elements[0]!] } : s)) };
    const ac7 = byId(run({ claims, snapshots: [withWidget] }), D2_INVALID_ID);
    expect(ac7.state).not.toBe(InstanceState.Pass);
    expect(JSON.stringify(ac7)).toMatch(/diagram-face/);
  });

  test("invalid-input: the entry DECLARES which subjects must be absent; a rule set with no Absent rule for a declared subject → unverified: contract-invalid naming it", () => {
    const claims = invalidRules().filter((r) => r.rule_id !== "ac7-diagram-face-absent");
    const ac7 = byId(run({ claims, snapshots: [workerOutcomesSnapshot(STATES.invalid)] }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(ac7)).toBe(UnverifiedReason.ContractInvalid);
    expect(diagnosticsOf(ac7)).toMatch(/diagram-face/);
  });

  test("invalid-input: an entry handed to evaluate() with NO absent subjects (bypassing decode) → unverified: contract-invalid, never a pass", () => {
    const entry = outcomeObligation("invalid-input");
    const stripped = { ...entry, outcome: { ...entry.outcome!, expected_outcome: { state: entry.outcome!.expected_outcome.state } } };
    const ac7 = byId(run({ obligations: workerOutcomesObligations({}, [stripped]), snapshots: [workerOutcomesSnapshot(STATES.invalid)] }), D2_INVALID_ID);
    expect(ac7.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(ac7)).toBe(UnverifiedReason.ContractInvalid);
  });

  test("invalid-input negative control: the shipped rule set (diagram-face and error-face declared absent) still passes T17", () => {
    expect(byId(run({ snapshots: [workerOutcomesSnapshot(STATES.invalid)] }), D2_INVALID_ID).state).toBe(InstanceState.Pass);
  });
});

/** A snapshot of `state` whose named subjects are in the DOM but not rendered (display:none — no layout box, not css-visible). */
function hidden(state: string, ids: readonly string[]) {
  const snap = workerOutcomesSnapshot(state);
  return { ...snap, subjects: snap.subjects.map((s) => (ids.includes(s.semantic_id) ? { ...s, elements: s.elements.map((el) => ({ ...el, rect: { x: 0, y: 0, width: 0, height: 0 }, facts: { ...el.facts, has_layout_box: false, css_visible: false } })) } : s)) };
}

describe("SIS-1367 review (gpt-6-astra #3) — a face that is in the DOM but not rendered does not satisfy the positive-face guard", () => {
  for (const [state, face, id] of [[STATES.healthy, "rendered-face", D2_HEALTHY_ID], [STATES.rejection, "error-face", D2_FAULT_ID]] as const) {
    test(`projected visibility of ${face} needs CSS visibility but no clipping or occlusion`, () => {
      const snap = workerOutcomesSnapshot(state);
      const check = (fields: { css_visible?: boolean }) => byId(run({
        snapshots: [projectedVisibility(snap, face, fields)], trigger_records: [triggerRecord()],
      }), id);
      expect(check({ css_visible: true }).state).toBe(InstanceState.Pass);
      expect(check({ css_visible: false }).state).toBe(InstanceState.Fail);
      expect(unverifiedReason(check({}))).toBe(UnverifiedReason.CapabilityUnsupported);
    });
  }

  test("healthy: rendered face present with display:none (no layout box, not css-visible), only the error-face-absent rule, asset delivered → fail rule-violation, never a closing pass", () => {
    const claims = healthyRules().filter((r) => r.rule_id === "t5-error-face-absent");
    const t5 = byId(run({ claims, snapshots: [hidden(STATES.healthy, ["rendered-face"])] }), D2_HEALTHY_ID);
    expect(failTag(t5)).toBe(FailureTag.RuleViolation);
    expect(JSON.stringify(rowOf(t5))).toMatch(/rendered-face/);
    expect(rowOf(t5).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("induced-fault: error face present but hidden under the applied trigger, only the rendered-face-absent rule → fail rule-violation, no closing evidence", () => {
    const claims = faultRules().filter((r) => r.rule_id.endsWith("rendered-face-absent"));
    const t6 = byId(run({ claims, snapshots: [hidden(STATES.rejection, ["error-face"])], trigger_records: [triggerRecord()] }), D2_FAULT_ID);
    expect(failTag(t6)).toBe(FailureTag.RuleViolation);
    expect(rowOf(t6).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });
});

describe("SIS-1367 #3 — fetched Worker bytes are not an exercised Worker (CRH-0035)", () => {
  test("a served record with status 200 and the declared hash but worker_started: false (the page fetch()ed the script and rendered canned geometry) → unverified: closing-evidence-missing naming the Worker", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [servedAsset({ worker_started: false })] })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t5)).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(diagnosticsOf(t5)).toMatch(/[Ww]orker/);
    expect(rowOf(t5).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  });

  test("two records for the declared URL — one fetch() (worker_started false) and one that started a Worker — close on the Worker record", () => {
    const t5 = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [servedAsset({ worker_started: false }), servedAsset({ worker_started: true })] })] }), D2_HEALTHY_ID);
    expect(t5.state).toBe(InstanceState.Pass);
    expect(rowOf(t5).evidence.served_asset?.worker_started).toBe(true);
  });
});

describe("SIS-1367 #5 — the routed perceptual row of a matrix entry keeps its outcome class", () => {
  test("a healthy entry with verifier_kinds [measure, perceptual]: the perceptual instance is unverified: capability-unsupported AND carries outcome.outcome_class healthy (so the matrix reader cannot drop it)", () => {
    const healthy = outcomeObligation("healthy", { verifier_kinds: [VerifierKind.Measure, VerifierKind.Perceptual] });
    const instances = run({ obligations: workerOutcomesObligations({}, [healthy]) });
    const perceptual = instances.find((i) => i.source_obligation_id === D2_HEALTHY_ID && i.verifier_kind === VerifierKind.Perceptual)!;
    expect(perceptual.state).toBe(InstanceState.Unverified);
    expect(perceptual.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(rowOf(perceptual).outcome?.outcome_class).toBe(OutcomeClass.Healthy);
  });
});

// ---------------------------------------------------------------------------------------------
// SIS-1769 — a dependency loaded as a MODULE SCRIPT can close a healthy row (ADR-0094:PA-1 D9–D12, PA-2 D13).
// proves ADR-0094:D9 (the Worker half: a Worker asset still needs worker_started and never reads the resource
//        type; the boundary comes from the binding under evaluation) / ADR-0094:D10 (a) delivery and (b) the
//        figure drew, each part missing alone and together → closing-evidence-missing naming it; today's
//        dispositions kept; the closing evidence records the record and each element's count)
//        ADR-0094:D11 (a zero or absent count never establishes drawing and is never a fail)
//        ADR-0094:D12 (the controls at the classifier) / ADR-0094:D13 (only a `script` record meets D10 (a))
//        ADR-0094:D5 (typed terminal results) / ADR-0095:D73 (a main-thread module is closable at all) / plan-0624 U4 / KTD2
// Tests drive the public `evaluate` over the module-script family (test-support) so the split inside the
// classifier stays the implementer's. Every guard has the faithful module-script control beside it.
// Plausible violators: closing on the delivered hash alone (the zero-count input closes); requiring
// worker_started for a module (the faithful input stays open); ignoring the resource type (the `fetch` input
// closes); "every rule passes" with no rule naming the figure (the no-figure-rule input closes); a `fail` for
// zero marks; the module-script branch applied to an asset with no `boundary` (the Worker-asset input with a
// `script` record, a drawn figure and worker_started false closes); summing counts across figure elements
// (one empty element hides behind a drawn one); combining fields from two records (one has the hash, the
// other the script type).

const msInput = (overrides: Overrides = {}): Overrides => ({
  claims: moduleHealthyRules(),
  binding: moduleScriptBinding(),
  obligations: moduleScriptObligations(),
  snapshots: [moduleScriptSnapshot()],
  ...overrides,
});
const msHealthy = (overrides: Overrides = {}) => byId(run(msInput(overrides)), MODULE_HEALTHY_ID);
const msWith = (opts: Parameters<typeof moduleScriptSnapshot>[0], overrides: Overrides = {}) => msHealthy({ snapshots: [moduleScriptSnapshot(opts)], ...overrides });
/** The diagnostics of an unverified instance; the serialized instance otherwise (so a mismatch prints the disposition). */
const msDiagnostics = (i: ReturnType<typeof byId>) => (i.state === InstanceState.Unverified ? JSON.stringify(i.diagnostics) : `not-unverified:${i.state}:${JSON.stringify(i)}`);
const expectOpenFor = (i: ReturnType<typeof byId>, part: RegExp) => {
  expect(i.state).toBe(InstanceState.Unverified);
  expect(unverifiedReason(i)).toBe(UnverifiedReason.ClosingEvidenceMissing);
  expect(i.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
  expect(i.outcome?.failure_tag).toBeUndefined();
  expect(msDiagnostics(i)).toMatch(part);
  expect(rowOf(i).evidence.evidence_class).not.toBe(EvidenceClass.Closing);
};
const DRAWN = /drawn[ _-]?marks?/i;
const RESOURCE_TYPE = /resource[ _-]?type/i;
const STATUS = /status|404/i;
/** The healthy entry whose figure is a multi-element subject (`at-least-one`), so "each element" is observable. */
function multiFigure() {
  const binding = moduleScriptBinding({ subjects: moduleScriptBinding().subjects.map((s) => (s.semantic_id === "rendered-face" ? { ...s, expected_cardinality: atLeastOne } : s)) });
  const claims = moduleHealthyRules().map((r) => (r.rule_id === "ms-rendered-face" ? { ...r, subjects: [{ semantic_id: "rendered-face", cardinality: atLeastOne }], expected: { measurement: "resolved_count", unit: "count", tolerance: 0, min: 1 } } : r));
  return { binding, claims };
}
/**
 * The faithful module-script control, asserted beside every open case: the current Worker-only classifier keeps
 * EVERY module-script row open, so an open case alone would pass a reject-all classifier. Each open case is a
 * claim about a classifier that DOES close module-script rows, and fails for its own part.
 */
const faithfulCloses = () => expect(msHealthy().state).toBe(InstanceState.Pass);
const withoutFigureRule = () => moduleHealthyRules().filter((r) => !r.subjects.some((sub) => sub.semantic_id === "rendered-face"));

describe("classify — module-script healthy row: the faithful case closes (ADR-0094:D10 / D12 faithful control / ADR-0095:D73)", () => {
  test("a script record delivered 200 with the declared hash, a figure of 4 drawn marks and every rule passing → pass, class healthy, closing evidence holds the record (with its resource type) and the count", () => {
    const t = msHealthy();
    expect(t.state).toBe(InstanceState.Pass);
    expect(t.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(t.outcome?.failure_tag).toBeUndefined();
    const row = rowOf(t);
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.served_asset).toMatchObject({ asset_id: MODULE_ASSET_ID, status: 200, sha256: MODULE_SHA_TEST, worker_started: false, resource_type: "script" });
    expect((row.evidence as { drawn_marks?: unknown }).drawn_marks).toEqual([4]);
    expect(decodeLedgerRow(JSON.parse(JSON.stringify(row))).ok).toBe(true);
  });

  test("worker_started is not read for a module-script asset: the faithful record has worker_started false and still closes", () => {
    expect(msWith({ served_assets: [moduleAsset({ worker_started: false })] }).state).toBe(InstanceState.Pass);
  });

  test("worker_started true is no substitute for a script load: a `fetch` record that (impossibly) started a Worker stays open naming the resource type", () => {
    expectOpenFor(msWith({ served_assets: [moduleAsset({ worker_started: true, resource_type: "fetch" })] }), RESOURCE_TYPE);
  });

  test("the closing evidence holds one count per figure element, in element order — [3, 2], not a sum and not sorted", () => {
    const { binding, claims } = multiFigure();
    const t = msWith({ figure_marks: [3, 2] }, { binding, claims });
    expect(t.state).toBe(InstanceState.Pass);
    expect((rowOf(t).evidence as { drawn_marks?: unknown }).drawn_marks).toEqual([3, 2]);
  });

  test("the five supporting families still ride on the module-script pass row as can_close: false", () => {
    const t = msHealthy();
    expect(t.state).toBe(InstanceState.Pass);
    const row = rowOf(t);
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.supporting?.map((s) => s.family).sort()).toEqual([...SUPPORTING_FAMILIES].sort());
    for (const s of row.evidence.supporting ?? []) expect(s.can_close).toBe(false);
  });

  test("a rerun over the same inputs yields identical dispositions and closing evidence — only instance ids differ", () => {
    const a = run({ ...msInput(), run_id: "run-1" });
    const b = run({ ...msInput(), run_id: "run-2" });
    const strip = (xs: { instance_id: string }[]) => xs.map(({ instance_id: _id, ...rest }) => rest);
    expect(strip(a)).toEqual(strip(b));
    expect(byId(a, MODULE_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });
});

describe("classify — module-script healthy row: D10 (a) / D13 each part of the delivery missing alone", () => {
  test("status 404 (packaging regression) → closing-evidence-missing naming the status", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ status: 404 })] }), STATUS);
  });

  test("an aborted module request (requestfailed, null status and hash) → closing-evidence-missing", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ delivery: "requestfailed", status: null, sha256: null, size: null, failure_text: "net::ERR_ABORTED" })] }), /./);
  });

  test("a different body hash (a stub at another hash) → closing-evidence-missing naming declared and observed hashes", () => {
    faithfulCloses();
    const stub = "5b".repeat(32);
    const t = msWith({ served_assets: [moduleAsset({ sha256: stub })] });
    expectOpenFor(t, new RegExp(MODULE_SHA_TEST));
    expect(msDiagnostics(t)).toContain(stub);
  });

  test("D13: resource type `fetch` (the genuine bytes fetched, never loaded as code) → closing-evidence-missing naming the resource type", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ resource_type: "fetch" })] }), RESOURCE_TYPE);
  });

  test("D13: resource types `xhr` and `other` (a prefetch) are not a script load either", () => {
    faithfulCloses();
    for (const resource_type of ["xhr", "other"]) expectOpenFor(msWith({ served_assets: [moduleAsset({ resource_type })] }), RESOURCE_TYPE);
  });

  test("D13: a record with NO resource type (collected before the field existed) never meets D10 (a)", () => {
    faithfulCloses();
    const { resource_type: _r, ...legacy } = moduleAsset() as unknown as Record<string, unknown>;
    expectOpenFor(msWith({ served_assets: [legacy as never] }), RESOURCE_TYPE);
  });

  test("no served-asset record at all → closing-evidence-missing naming the declared hash; no served_assets field → the same, never a pass by omission", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [] }), new RegExp(MODULE_SHA_TEST));
    expect(unverifiedReason(msWith({ served_assets: undefined }))).toBe(UnverifiedReason.ClosingEvidenceMissing);
  });

  test("two records — a `fetch` and a `script` load, both of the declared hash — close on the script record", () => {
    faithfulCloses();
    const t = msWith({ served_assets: [moduleAsset({ resource_type: "fetch" }), moduleAsset({ resource_type: "script" })] });
    expect(t.state).toBe(InstanceState.Pass);
    expect(rowOf(t).evidence.served_asset).toMatchObject({ resource_type: "script", sha256: MODULE_SHA_TEST });
  });

  test("two records that each hold only half of (a) — a script load at another hash, a fetch at the declared hash — do not combine into a close", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ sha256: "5b".repeat(32), resource_type: "script" }), moduleAsset({ resource_type: "fetch" })] }), /./);
  });

  test("a record under an asset id the binding does not declare stays closing-evidence-missing, as today", () => {
    faithfulCloses();
    expectOpenFor(msHealthy({ binding: moduleScriptBinding({ observed_assets: [] }) }), /not a declared observed_asset/);
    const renamed = moduleScriptBinding({ observed_assets: [{ ...moduleObservedAsset(), asset_id: "other-module" }] });
    expect(unverifiedReason(msHealthy({ binding: renamed }))).toBe(UnverifiedReason.ClosingEvidenceMissing);
  });
});

describe("classify — module-script healthy row: D10 (b) / D11 the figure drew", () => {
  test("D12: the module delivered with the declared hash while the figure holds NO drawn mark stays open → closing-evidence-missing naming the drawn marks — a delivered hash alone never closes", () => {
    faithfulCloses();
    expectOpenFor(msWith({ figure_marks: [0] }), DRAWN);
  });

  test("D11: a figure element that holds no count (an older collector) never establishes drawing → closing-evidence-missing naming the drawn marks", () => {
    faithfulCloses();
    expectOpenFor(msWith({ figure_marks: [undefined] }), DRAWN);
  });

  test("D11: a zero count is never a fail — the row is unverified with no failure tag, because the collector cannot tell an empty figure from one drawn where it cannot see", () => {
    faithfulCloses();
    const t = msWith({ figure_marks: [0] });
    expect(t.state).not.toBe(InstanceState.Fail);
    expect(t.outcome?.failure_tag).toBeUndefined();
  });

  test("each resolved figure element must hold a mark: [3, 0] stays open naming the drawn marks (a sum or an any-element check would close)", () => {
    faithfulCloses();
    const { binding, claims } = multiFigure();
    expectOpenFor(msWith({ figure_marks: [3, 0] }, { binding, claims }), DRAWN);
    expectOpenFor(msWith({ figure_marks: [3, undefined] }, { binding, claims }), DRAWN);
  });

  test("D12: a figure that no rule of its obligation names stays open → closing-evidence-missing naming the missing rule and the figure subject", () => {
    faithfulCloses();
    const t = msHealthy({ claims: withoutFigureRule() });
    expectOpenFor(t, /rule/i);
    expect(msDiagnostics(t)).toContain("rendered-face");
  });

  test("a rule naming the figure under ANOTHER obligation does not count: the rule must belong to the healthy obligation and kind", () => {
    faithfulCloses();
    const elsewhere = { ...moduleHealthyRules()[0]!, rule_id: "ms-paint-figure-present", source_obligation_id: MODULE_PAINT_ID };
    const claims = [...withoutFigureRule(), elsewhere];
    const obligations = moduleScriptObligations({}, [moduleHealthyObligation(), moduleOrdinaryObligation(MODULE_PAINT_ID)]);
    const t = msHealthy({ claims, obligations });
    expectOpenFor(t, /rule/i);
  });

  test("two parts missing — no drawn mark AND a `fetch` record — are both named in the diagnostic", () => {
    faithfulCloses();
    const t = msWith({ figure_marks: [0], served_assets: [moduleAsset({ resource_type: "fetch" })] });
    expectOpenFor(t, DRAWN);
    expect(msDiagnostics(t)).toMatch(RESOURCE_TYPE);
  });

  test("two parts missing — no rule names the figure AND the hash differs — are both named in the diagnostic", () => {
    faithfulCloses();
    const stub = "5b".repeat(32);
    const t = msWith({ served_assets: [moduleAsset({ sha256: stub })] }, { claims: withoutFigureRule() });
    expectOpenFor(t, /rule/i);
    expect(msDiagnostics(t)).toContain(stub);
  });
});

describe("classify — module-script healthy row: today's dispositions are kept (ADR-0094:D10 'keep the dispositions they have today')", () => {
  const blankedFigure = () => {
    const snap = moduleScriptSnapshot();
    return { ...snap, subjects: snap.subjects.map((s) => (s.semantic_id === "rendered-face" ? { ...s, resolved_count: 0, elements: [] } : s)) };
  };

  test("an error face on the healthy path → fail tagged ambient, with the module delivered and even with zero drawn marks", () => {
    faithfulCloses();
    const t = msWith({ face: "error", diagnostic: "figure module exports no renderer" });
    expect(t.state).toBe(InstanceState.Fail);
    expect(t.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(JSON.stringify(rowOf(t))).toContain("figure module exports no renderer");
  });

  test("an absent figure under a rule set that never names it → fail rule-violation naming the rendered face (the positive-face guard runs first)", () => {
    faithfulCloses();
    const claims = moduleHealthyRules().filter((r) => r.rule_id === "ms-error-face-absent");
    const t = msHealthy({ claims, snapshots: [blankedFigure()] });
    expect(failTag(t)).toBe(FailureTag.RuleViolation);
    expect(JSON.stringify(rowOf(t))).toMatch(/rendered-face/);
  });

  test("a hidden figure (in the DOM, no layout box, not css-visible) → fail rule-violation, never closing-evidence-missing", () => {
    faithfulCloses();
    const snap = moduleScriptSnapshot();
    const hiddenFigure = { ...snap, subjects: snap.subjects.map((s) => (s.semantic_id === "rendered-face" ? { ...s, elements: s.elements.map((el) => ({ ...el, rect: { x: 0, y: 0, width: 0, height: 0 }, facts: { ...el.facts, has_layout_box: false, css_visible: false } })) } : s)) };
    const claims = moduleHealthyRules().filter((r) => r.rule_id === "ms-error-face-absent");
    expect(failTag(msHealthy({ claims, snapshots: [hiddenFigure] }))).toBe(FailureTag.RuleViolation);
  });

  test("a figure subject never observed → unverified: subject-missing, not closing-evidence-missing", () => {
    faithfulCloses();
    const snap = moduleScriptSnapshot();
    const t = msHealthy({ snapshots: [{ ...snap, subjects: snap.subjects.filter((s) => s.semantic_id !== "rendered-face") }] });
    expect(unverifiedReason(t)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("a failing rule → fail rule-violation even when the figure also holds no drawn mark (the rule's verdict, not a count, is the fail)", () => {
    faithfulCloses();
    // NOTE the figure holds ONE svg; a rule demanding two is violated on an adequate observation.
    const claims = moduleHealthyRules().map((r) => (r.rule_id === "ms-figure-svg" ? { ...r, expected: { measurement: "resolved_count", unit: "count", tolerance: 0, min: 2, max: 2 } } : r));
    const t = msHealthy({ claims, snapshots: [moduleScriptSnapshot({ figure_marks: [0] })] });
    expect(failTag(t)).toBe(FailureTag.RuleViolation);
    expect(t.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
  });

  test("an unverified sibling rule (its subject never observed) keeps its own reason, not closing-evidence-missing", () => {
    faithfulCloses();
    const snap = moduleScriptSnapshot();
    const t = msHealthy({ snapshots: [{ ...snap, subjects: snap.subjects.filter((s) => s.semantic_id !== "figure-svg") }] });
    expect(t.state).toBe(InstanceState.Unverified);
    expect(unverifiedReason(t)).toBe(UnverifiedReason.SubjectMissing);
  });

  test("a trigger record applied on the healthy state → contaminated-state dominates, as today", () => {
    faithfulCloses();
    const binding = moduleScriptBinding({ fault_triggers: [faultTrigger({ url_pattern: "**/figure-module.js" })] });
    const t = msHealthy({ binding, trigger_records: [triggerRecord({ state_id: MODULE_SCRIPT_STATES.healthy })] });
    expect(unverifiedReason(t)).toBe(UnverifiedReason.ContaminatedState);
  });
});

describe("classify — the Worker half of D9 is unchanged; the boundary comes from the binding under evaluation", () => {
  test("negative control: the faithful module-script snapshot (script record, figure drawn, worker_started false) under a binding whose asset declares NO boundary is a Worker asset → closing-evidence-missing naming the Worker", () => {
    const workerBinding = moduleScriptBinding({ observed_assets: [moduleObservedAssetWithoutBoundary()] });
    faithfulCloses();
    const t = msHealthy({ binding: workerBinding });
    expectOpenFor(t, /[Ww]orker/);
  });

  test("an explicit boundary: worker behaves exactly as an absent one (the module-script branch is never reached)", () => {
    faithfulCloses();
    expectOpenFor(msHealthy({ binding: moduleScriptBinding({ observed_assets: [moduleObservedAsset(ASSET_BOUNDARY.worker)] }) }), /[Ww]orker/);
    const workerExplicit = workerOutcomesBinding({ observed_assets: [{ ...workerOutcomesBinding().observed_assets![0]!, boundary: ASSET_BOUNDARY.worker } as never] });
    expect(byId(run({ binding: workerExplicit }), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });

  test("D13: a Worker asset never reads the resource type — a Worker record with resource_type `fetch` and worker_started true still closes; without the field it closes too (T9)", () => {
    const fetchTyped = { ...servedAsset(), resource_type: "fetch" } as ReturnType<typeof servedAsset>;
    expect(byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [fetchTyped] })] }), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
    expect(byId(run(), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });

  test("a Worker asset still needs worker_started: a `script` record of the declared hash beside a drawn figure, worker_started false → closing-evidence-missing", () => {
    const scriptTyped = { ...servedAsset({ worker_started: false }), resource_type: "script" } as ReturnType<typeof servedAsset>;
    const t = byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [scriptTyped] })] }), D2_HEALTHY_ID);
    expect(unverifiedReason(t)).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(diagnosticsOf(t)).toMatch(/[Ww]orker/);
  });
});

// ---------------------------------------------------------------------------------------------
// SIS-1769 review cycle 1 (finding i-qc77) — a module-script record closes only on an EVALUATED module
// (ADR-0094:PA-5, D21 / D22, proposed).
// proves ADR-0094:D21 (D10 (a) also needs `module_evaluated: true`: the session's JS coverage saw the record's URL
//        run; absent or false never meets it; a Worker record does not read it) / ADR-0094:D22 (the modulepreload-only
//        control stays open naming the missing evaluation; a record collected without the field never closes)
// Plausible violators: reading `script` as evaluated (a modulepreload of the genuine bytes is `script`, 200 and the
// declared hash, and never runs); treating an absent field as evaluated; taking the evaluation from another record of
// the same asset (a fetch() that "ran" beside a preload that did not).
const EVALUATION = /evaluat/i;

describe("classify — module-script healthy row: D21 the module must have been evaluated", () => {
  test("faithful: the evaluated script record closes, and the closing record says module_evaluated: true", () => {
    const t = msWith({ served_assets: [moduleAsset({ module_evaluated: true })] });
    expect(t.state).toBe(InstanceState.Pass);
    expect(rowOf(t).evidence.served_asset).toMatchObject({ resource_type: "script", module_evaluated: true });
  });

  test("module_evaluated: false (script, 200, declared hash, figure drawn) → closing-evidence-missing naming the evaluation", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ module_evaluated: false })] }), EVALUATION);
  });

  test("D22: a record collected WITHOUT the field never meets D10 (a) → closing-evidence-missing naming the evaluation", () => {
    faithfulCloses();
    const { module_evaluated: _m, ...legacy } = moduleAsset() as unknown as Record<string, unknown>;
    expectOpenFor(msWith({ served_assets: [legacy as never] }), EVALUATION);
  });

  test("D22: the modulepreload-only record — `script`, 200, the declared hash, never evaluated — beside a drawn figure whose rules pass stays open naming the evaluation", () => {
    faithfulCloses();
    const preload = moduleAsset({ resource_type: "script", status: 200, sha256: MODULE_SHA_TEST, module_evaluated: false });
    const t = msWith({ served_assets: [preload], figure_marks: [5] });
    expectOpenFor(t, EVALUATION);
    expect(t.state).not.toBe(InstanceState.Fail);
  });

  test("two records of the asset do not combine: an unevaluated script load beside an evaluated `fetch` record stays open", () => {
    faithfulCloses();
    expectOpenFor(msWith({ served_assets: [moduleAsset({ module_evaluated: false }), moduleAsset({ resource_type: "fetch", module_evaluated: true })] }), /./);
  });

  test("an unevaluated record beside an evaluated script record of the declared hash closes on the evaluated one (preload, then import)", () => {
    const t = msWith({ served_assets: [moduleAsset({ module_evaluated: false }), moduleAsset({ module_evaluated: true })] });
    expect(t.state).toBe(InstanceState.Pass);
    expect(rowOf(t).evidence.served_asset).toMatchObject({ module_evaluated: true });
  });

  test("two parts missing — not evaluated AND no drawn mark — are both named", () => {
    faithfulCloses();
    const t = msWith({ served_assets: [moduleAsset({ module_evaluated: false })], figure_marks: [0] });
    expectOpenFor(t, EVALUATION);
    expect(msDiagnostics(t)).toMatch(DRAWN);
  });

  test("a Worker asset does not read module_evaluated: a started Worker's record closes with the field absent (T9) or even false", () => {
    expect(byId(run(), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
    const withField = { ...servedAsset(), module_evaluated: false } as ReturnType<typeof servedAsset>;
    expect(byId(run({ snapshots: [workerOutcomesSnapshot(STATES.healthy, { served_assets: [withField] })] }), D2_HEALTHY_ID).state).toBe(InstanceState.Pass);
  });
});

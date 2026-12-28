import { readFileSync } from "node:fs";
// proves SIS-1341:AC4 (R10 healthy control linkage) / SIS-1341:AC1 (R2 distinct entries) / SIS-1341:AC2 (R15 validator half)
//        SIS-1341:P-legacy-1 (matrix precedes QA: a malformed matrix BLOCKS the run) / ADR-0094:D5 (amended by ADR-0092:D1)
//        R7 / R8 / R10 / R15 / S2 / T2 / T3 / KTD3
// `validateObligationList(list, binding)` is the cross-entry half of S2: refs must resolve against the
// binding (triggers, states) and against the list itself (the healthy control); its failure blocks
// `prepareRun` as `obligations-invalid`. The obligation's S2 schema half lives in obligations-schema.test.
// Plausible violators: a validator that accepts an unresolved `healthy_control_ref` (the fault row then
// "cites" a control that never ran — the negative control is a resolving ref); one that rejects every list
// (the faithful worker-outcomes matrix must pass); a `prepareRun` that decodes but never cross-checks.
import { describe, expect, test } from "bun:test";
import { DiagnosticSeverity, OutcomeClass, ViewportClass } from "../enums";
import { prepareRun } from "../evaluate/prepare-run";
import {
  D2_FAULT_ID,
  D2_HEALTHY_ID,
  D2_INVALID_ID,
  faultStep,
  obligation,
  outcomeObligation,
  WORKER_OUTCOMES_CONSUMER,
  WORKER_OUTCOMES_STATES as STATES,
  WORKER_OUTCOMES_SURFACE,
  workerOutcomesBinding,
  workerOutcomesObligations,
} from "../test-support";
import { validateObligationList } from "./obligations-validate";

const fails = (list: ReturnType<typeof workerOutcomesObligations>, binding = workerOutcomesBinding()) => {
  const res = validateObligationList(list, binding);
  if (res.ok) throw new Error("expected obligations-invalid");
  return JSON.stringify(res.error);
};

describe("obligations-validate — the faithful matrix resolves (negative control for every rejection below)", () => {
  test("four entries, two triggers, four states: ok", () => {
    expect(validateObligationList(workerOutcomesObligations(), workerOutcomesBinding()).ok).toBe(true);
  });

  test("a list with NO outcome entries (the shipped DSB lists) is ok — the validator is additive", () => {
    const plainList = workerOutcomesObligations({}, [obligation("DSB-9200:C5")]);
    expect(validateObligationList(plainList, workerOutcomesBinding()).ok).toBe(true);
  });

  test("a healthy entry alone (no fault entries) is ok — a matrix may declare only what the product promises", () => {
    expect(validateObligationList(workerOutcomesObligations({}, [outcomeObligation("healthy")]), workerOutcomesBinding()).ok).toBe(true);
  });
});

describe("obligations-validate — references resolve against the binding (R7 / R8 / KTD3)", () => {
  test("a fault_trigger_ref naming no declared binding trigger is rejected naming the ref", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("induced-fault", { outcome: { fault_trigger_ref: "ghost-trigger" } })]);
    expect(fails(list)).toContain("ghost-trigger");
  });

  test("an expected_outcome.state that is not a binding state is rejected naming the state", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy", { outcome: { expected_outcome: { state: "no-such-state", faces: { rendered: "rendered-face", error: "error-face", diagnostic: "error-p" } } } })]);
    expect(fails(list)).toContain("no-such-state");
  });

  // Regression: review TR-0159 F-4 — a closing_asset the binding never observes can never close, and the run-time
  // message ("never delivered") would send the author to the network instead of the JSON.
  // Regression: adversarial review of PR #591 F-1 — rules are judged on applicability.state's snapshot,
  // the classification on expected_outcome.state's; letting them differ builds a healthy pass out of
  // fault-state evidence (error-face rules pass on the rejection snapshot, the clean healthy snapshot closes).
  test("F-1: expected_outcome.state must equal applicability.state — a healthy entry judged on the rejection state is rejected naming both", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy", { applicability: { surface: WORKER_OUTCOMES_SURFACE, state: STATES.rejection, viewport: ViewportClass.Mobile, consumer: WORKER_OUTCOMES_CONSUMER } })]);
    const text = fails(list);
    expect(text).toContain("expected_outcome.state");
    expect(text).toContain(STATES.rejection);
    expect(text).toContain(STATES.healthy);
  });

  test("a healthy entry's closing_asset must name a declared binding observed_asset", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy", { outcome: { closing_asset: { asset_id: "elk-worker", expected_sha256: "ab".repeat(32) } } })]);
    const text = fails(list);
    expect(text).toContain("elk-worker");
    expect(text).toContain("closing_asset.asset_id");
  });

  test("declared faces must be binding subjects (the classifier keys on them — I1)", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy", { outcome: { expected_outcome: { state: "healthy", faces: { rendered: "rendered-face", error: "ghost-face", diagnostic: "error-p" } } } })]);
    expect(fails(list)).toContain("ghost-face");
  });

  test("R15 (authoring half): a healthy entry whose expected state carries a `fault` setup step is rejected naming the state", () => {
    const b = workerOutcomesBinding();
    const contaminated = { ...b, states: b.states.map((s) => (s.state_id === "healthy" ? { ...s, setup: [...s.setup, faultStep("reject")] } : s)) };
    const text = fails(workerOutcomesObligations(), contaminated);
    expect(text).toContain("healthy");
    expect(text).toMatch(/fault/);
  });

  test("an induced-fault entry whose expected state has NO fault step is rejected (the fault must be declared on the state, not assumed)", () => {
    const b = workerOutcomesBinding();
    const noStep = { ...b, states: b.states.map((s) => (s.state_id === "induced-layout-rejection" ? { ...s, setup: s.setup.filter((step) => step.kind !== "fault") } : s)) };
    expect(fails(workerOutcomesObligations(), noStep)).toContain("induced-layout-rejection");
  });

  test("an induced-fault entry's trigger must be the one its expected state applies (ref `stall` on the rejection state is rejected)", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("induced-fault", { outcome: { fault_trigger_ref: "stall" } })]);
    expect(fails(list)).toContain("stall");
  });
});

describe("obligations-validate — the healthy control resolves within the list (R10 / KTD3)", () => {
  test("a healthy_control_ref to an ABSENT entry is rejected naming the ref", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("induced-fault")]);
    expect(fails(list)).toContain(D2_HEALTHY_ID);
  });

  test("a healthy_control_ref to a NON-healthy entry is rejected (a fault row cannot be its own control)", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("induced-fault", { outcome: { healthy_control_ref: D2_FAULT_ID } })]);
    const text = fails(list);
    expect(text).toContain(D2_FAULT_ID);
    expect(text).toMatch(/healthy/);
  });

  test("a healthy_control_ref to an invalid-input entry is rejected (only a healthy-class entry can be a control)", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("invalid-input"), outcomeObligation("induced-fault", { outcome: { healthy_control_ref: D2_INVALID_ID } })]);
    expect(fails(list)).toContain(D2_INVALID_ID);
  });

  test("a healthy control on a DIFFERENT surface or consumer does not resolve (R4/I4: same fixture and build)", () => {
    const foreignSurface = outcomeObligation("healthy", { applicability: { surface: "other-surface", state: "healthy", viewport: outcomeObligation("healthy").applicability.viewport, consumer: "worker-outcomes" } });
    expect(fails(workerOutcomesObligations({}, [foreignSurface, outcomeObligation("induced-fault")]))).toContain(D2_HEALTHY_ID);
  });

  test("a resolving control passes (the negative control against reject-all)", () => {
    expect(validateObligationList(workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("induced-fault")]), workerOutcomesBinding()).ok).toBe(true);
  });
});

describe("obligations-validate — distinct entries (R2 / R6 / KTD3)", () => {
  test("two matrix entries sharing a source_obligation_id are rejected naming the id", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("healthy"), outcomeObligation("induced-fault", { source_obligation_id: D2_HEALTHY_ID })]);
    expect(fails(list)).toContain(D2_HEALTHY_ID);
  });
});

const dvl = readFileSync(new URL("../../../calibration/inputs/worker-outcomes.dvl", import.meta.url), "utf8");
const profile: unknown = JSON.parse(readFileSync(new URL("../../../calibration/profile/frozen-profile-v1.json", import.meta.url), "utf8"));

describe("prepareRun — a malformed matrix blocks the run as obligations-invalid (T3 / P-legacy-1)", () => {
  test("an unresolved healthy_control_ref → Err with code obligations-invalid, severity blocking, message naming the ref", () => {
    const list = workerOutcomesObligations({}, [outcomeObligation("induced-fault")]);
    const prepared = prepareRun({ dvl, profile, obligations: list });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.code).toBe("obligations-invalid");
    expect(prepared.error.severity).toBe(DiagnosticSeverity.Blocking);
    expect(prepared.error.message).toContain(D2_HEALTHY_ID);
  });

  test("the faithful matrix prepares (negative control) and keeps every outcome block on the prepared list", () => {
    const prepared = prepareRun({ dvl, profile, obligations: workerOutcomesObligations() });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.value.obligations.obligations.map((o) => o.outcome?.outcome_class)).toEqual([OutcomeClass.Healthy, OutcomeClass.InducedFault, OutcomeClass.InducedFault, OutcomeClass.InvalidInput]);
  });

  test("the cross-entry check runs AFTER both decodes: a malformed DVL binding blocks before the obligation matrix", () => {
    const invalid = dvl.replace(/readiness: [^;]+;/, "readiness: unknown 10ms;");
    expect(invalid).not.toBe(dvl);
    const prepared = prepareRun({ dvl: invalid, profile, obligations: workerOutcomesObligations() });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.code).toBe("contract-unreadable");
    expect(prepared.error.message).toContain("readiness");
  });
});

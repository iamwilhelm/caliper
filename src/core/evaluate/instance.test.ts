// proves ADR-0094:D5 (exactly one immutable disposition; the six illegal shortcuts; amended by ADR-0092:D1) / ADR-0094:C-legacy-5
//        R24 / R26 / R27 / S1–S7 / T1–T8 / IT1 IT2 IT3 IT5 IT6 IT7 IT8 / I6 / I9 / AC27
// The rule instance is STATE-BEARING: tests derive from spec §6. Each illegal transition is pinned
// both at the type level (`@ts-expect-error` — fails typecheck if the constructor ever admits it)
// and at runtime where a value path exists (a cast still yields Err / an unchanged frozen value).
// Plausible violators: a `status: string` mutated in place; a pass constructor that ignores
// `evidence_state`; one that accepts `resolved_count: 0` under cardinality One; terminal values that
// are ordinary mutable objects.
import { describe, expect, test } from "bun:test";
import { EvidenceState, FailureTag, InstanceState, OutcomeClass, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { absent, CALIBRATION_CONSUMER, controlHeightRule, SAMPLE_REV, manifestRef, one, profileV1, snapshot } from "../test-support";
import { resolveExpected } from "../profile/profile-resolve";
import {
  createPending,
  toCollecting,
  toEvaluating,
  toFail,
  toPass,
  toUnverified,
  toValidating,
} from "./instance";
import type { Evidence, OutcomeAnnotation } from "./instance";

const seed = () => ({
  run_id: "run-1",
  source_obligation_id: "DSB-9200:C5",
  source_revision: SAMPLE_REV,
  complete_meaning: "control ≥ 44 css-px on rendered bounds at mobile",
  verifier_kind: VerifierKind.Measure,
  applicability: { surface: "controls", state: "default", viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
});

function resolvedRule() {
  const r = resolveExpected(controlHeightRule(), profileV1());
  if (!r.ok) throw new Error("fixture rule must resolve");
  return r.value;
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    manifest_ref: manifestRef(),
    evidence_state: EvidenceState.Current,
    snapshot_refs: [snapshot().snapshot_id],
    expected: { min: 44 },
    observed: { "rect.height": 44 },
    unit: "css-px",
    tolerance: 0,
    resolved_count: 1,
    cardinality: one,
    ...overrides,
  };
}

const pending = () => createPending(seed());
const validating = () => toValidating(pending());
const collecting = () => toCollecting(validating(), { rule: resolvedRule() });
const evaluating = () => toEvaluating(collecting(), { snapshot_refs: [snapshot().snapshot_id] });

describe("instance — entry into each state (S1–S4)", () => {
  test("S1: createPending yields a pending instance with a derived instance_id and no disposition", () => {
    const p = pending();
    expect(p.state).toBe(InstanceState.Pending);
    expect(p.instance_id).toMatch(/^[0-9a-f]{64}$/);
    expect("disposition" in p).toBe(false);
  });

  test("instance_id is a function of (run_id, obligation, kind, applicability): same seed → same id, different run → different id", () => {
    expect(createPending(seed()).instance_id).toBe(createPending(seed()).instance_id);
    expect(createPending({ ...seed(), run_id: "run-2" }).instance_id).not.toBe(createPending(seed()).instance_id);
    expect(createPending({ ...seed(), verifier_kind: VerifierKind.Rendered }).instance_id).not.toBe(createPending(seed()).instance_id);
  });

  test("T1 S1→S2: toValidating enters Validating", () => {
    expect(validating().state).toBe(InstanceState.Validating);
  });

  test("T2 S2→S3: toCollecting enters Collecting carrying the resolved rule", () => {
    const c = collecting();
    expect(c.state).toBe(InstanceState.Collecting);
    expect(c.rule.rule_id).toBe("control-height-min");
  });

  test("T4 S3→S4: toEvaluating enters Evaluating with the snapshot refs it will judge", () => {
    const e = evaluating();
    expect(e.state).toBe(InstanceState.Evaluating);
    expect(e.snapshot_refs).toEqual([snapshot().snapshot_id]);
  });
});

describe("instance — terminal transitions (T3, T5, T6, T7, T8)", () => {
  test("T6 S4→S5: toPass with current, manifest-bound, cardinality-consistent evidence yields Pass", () => {
    const res = toPass(evaluating(), evidence());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.state).toBe(InstanceState.Pass);
    expect(res.value.evidence.manifest_ref.manifest_id).toBe(manifestRef().manifest_id);
    expect(res.value.evidence.evidence_state).toBe(EvidenceState.Current);
  });

  test("T7 S4→S6: toFail records expected vs observed", () => {
    const f = toFail(evaluating(), evidence({ observed: { "rect.height": 22 } }));
    expect(f.state).toBe(InstanceState.Fail);
    expect(f.evidence.observed).toEqual({ "rect.height": 22 });
    expect(f.evidence.expected).toEqual({ min: 44 });
  });

  test.each([
    UnverifiedReason.ContractInvalid,
    UnverifiedReason.ConflictingExpectations,
    UnverifiedReason.UnknownOperator,
    UnverifiedReason.CapabilityUnsupported,
    UnverifiedReason.SubjectMissing,
    UnverifiedReason.StateUnreachable,
  ])("T3 S2→S7: toUnverified(validating, %s) terminates with that typed reason", (reason) => {
    const u = toUnverified(validating(), reason, [{ code: "validation", message: `test ${reason}` }]);
    expect(u.state).toBe(InstanceState.Unverified);
    expect(u.reason).toBe(reason);
    expect(u.diagnostics.length).toBeGreaterThan(0);
  });

  test.each([
    UnverifiedReason.ReadinessTimeout,
    UnverifiedReason.ViewportMismatch,
    UnverifiedReason.SubjectMissing,
    UnverifiedReason.SubjectAmbiguous,
    UnverifiedReason.StateUnreachable,
  ])("T5 S3→S7: toUnverified(collecting, %s) terminates with that typed reason", (reason) => {
    expect(toUnverified(collecting(), reason, []).reason).toBe(reason);
  });

  test("T8 S4→S7: capability-unsupported and stale-artifact terminate an evaluating instance as Unverified", () => {
    expect(toUnverified(evaluating(), UnverifiedReason.CapabilityUnsupported, []).state).toBe(InstanceState.Unverified);
    expect(toUnverified(evaluating(), UnverifiedReason.StaleArtifact, []).state).toBe(InstanceState.Unverified);
  });
});

describe("instance — illegal transitions (each pinned, spec §6)", () => {
  test("IT1 S1→S5: pending cannot pass — type error and runtime Err", () => {
    // @ts-expect-error pending is not an evaluating instance
    const typed = () => toPass(pending(), evidence());
    expect(typeof typed).toBe("function");
    const res = toPass(pending() as never, evidence());
    expect(res.ok).toBe(false);
  });

  test("IT2 S3→S4 with a fabricated observation: toEvaluating requires real snapshot refs (an empty list is refused)", () => {
    // NOTE the operator-level pin for IT2 (undefined → 0) is in numeric-range.test.ts; here the
    // machine refuses to enter Evaluating with nothing observed.
    expect(() => toEvaluating(collecting(), { snapshot_refs: [] })).toThrow();
  });

  test("IT3 S4→S5 with an expected set that resolved to zero elements is refused under One / AtLeastOne; admitted under Absent (negative control)", () => {
    expect(toPass(evaluating(), evidence({ resolved_count: 0, cardinality: one })).ok).toBe(false);
    expect(toPass(evaluating(), evidence({ resolved_count: 0, cardinality: { kind: "at-least-one" } as never })).ok).toBe(false);
    const observedAbsence = toPass(evaluating(), evidence({ resolved_count: 0, cardinality: absent, expected: { max: 0 }, observed: { resolved_count: 0 }, unit: "count" }));
    expect(observedAbsence.ok).toBe(true);
  });

  test("IT5 S3→S6: a collecting instance cannot fail — type error and runtime Err/throw", () => {
    // @ts-expect-error collecting is not an evaluating instance
    const typed = () => toFail(collecting(), evidence());
    expect(typeof typed).toBe("function");
    expect(() => toFail(collecting() as never, evidence())).toThrow();
  });

  test("IT6 S4→S5 while the manifest is stale/invalidated is refused, and a caller-supplied `fresh` label is not part of Evidence", () => {
    expect(toPass(evaluating(), evidence({ evidence_state: EvidenceState.Stale })).ok).toBe(false);
    expect(toPass(evaluating(), evidence({ evidence_state: EvidenceState.Invalidated })).ok).toBe(false);
    // @ts-expect-error `fresh` is not an Evidence field — a label cannot override the decision
    const labeled: Evidence = { ...evidence({ evidence_state: EvidenceState.Stale }), fresh: true };
    expect(toPass(evaluating(), labeled).ok).toBe(false);
  });

  test("AC27: a pass cannot be fed by evidence without a manifest reference", () => {
    // @ts-expect-error manifest_ref is required on Evidence
    const orphan: Evidence = { ...evidence(), manifest_ref: undefined };
    expect(toPass(evaluating(), orphan).ok).toBe(false);
    expect(toPass(evaluating(), evidence({ snapshot_refs: [] })).ok).toBe(false);
  });

  test("IT7 S6→S5 / S7→S5: a terminal fail or unverified cannot be re-passed by a rerun", () => {
    const failed = toFail(evaluating(), evidence({ observed: { "rect.height": 22 } }));
    const unverified = toUnverified(evaluating(), UnverifiedReason.SubjectMissing, []);
    // @ts-expect-error a Fail instance is not an evaluating instance
    const typedFail = () => toPass(failed, evidence());
    // @ts-expect-error an Unverified instance is not an evaluating instance
    const typedUnverified = () => toPass(unverified, evidence());
    expect([typeof typedFail, typeof typedUnverified]).toEqual(["function", "function"]);
    expect(toPass(failed as never, evidence()).ok).toBe(false);
    expect(toPass(unverified as never, evidence()).ok).toBe(false);
    expect(failed.state).toBe(InstanceState.Fail);
    expect(unverified.state).toBe(InstanceState.Unverified);
  });

  test("IT8 terminal→any: no constructor accepts a terminal instance, and terminal values are frozen", () => {
    const passed = toPass(evaluating(), evidence());
    if (!passed.ok) throw new Error("fixture pass must construct");
    const p = passed.value;
    // @ts-expect-error terminal → validating
    const a = () => toValidating(p);
    // @ts-expect-error terminal → collecting
    const b = () => toCollecting(p, { rule: resolvedRule() });
    // @ts-expect-error terminal → evaluating
    const c = () => toEvaluating(p, { snapshot_refs: ["x"] });
    // @ts-expect-error terminal → unverified
    const d = () => toUnverified(p, UnverifiedReason.SubjectMissing, []);
    // @ts-expect-error terminal → fail
    const e = () => toFail(p, evidence());
    expect([a, b, c, d, e].every((f) => typeof f === "function")).toBe(true);
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.evidence)).toBe(true);
    expect(() => {
      (p as { state: InstanceState }).state = InstanceState.Fail;
    }).toThrow();
    expect(p.state).toBe(InstanceState.Pass);
  });

  test("I6: a terminal disposition is a distinct value; constructing from the same evaluating value twice does not alias", () => {
    const e = evaluating();
    const a = toFail(e, evidence({ observed: { "rect.height": 22 } }));
    const b = toUnverified(e, UnverifiedReason.CapabilityUnsupported, []);
    expect(a.state).toBe(InstanceState.Fail);
    expect(b.state).toBe(InstanceState.Unverified);
    expect(a.instance_id).toBe(b.instance_id); // same instance identity, so evaluate() must emit ONE of them — pinned in evaluate.test.ts
  });
});

describe("instance — pass invariants (I9)", () => {
  test("a Pass carries the manifest and evidence_state current; nothing else can be represented on it", () => {
    const res = toPass(evaluating(), evidence());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.evidence.evidence_state).toBe(EvidenceState.Current);
    expect(res.value.evidence.manifest_ref).toBeDefined();
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC2 (R12: the failure tag rides on the TERMINAL instance) / ADR-0094:D5 (immutable dispositions; amended by ADR-0092:D1) / I1 / I7 / KTD4
// The outcome annotation is constructed WITH the terminal instance (deep-frozen clone), never assigned to it
// afterwards: `classifyOutcome` rebuilds through these constructors. The literals below are the OutcomeClass /
// FailureTag / UnverifiedReason enum values (see enums.test); this file keeps its imports link-clean.
// Plausible violators: a tag written onto a frozen instance (throws or is silently dropped); a pass that
// carries a failure_tag; an annotation object shared between two instances.
describe("instance — outcome annotation is constructed with the terminal, never assigned (KTD4 / I1)", () => {
  test("toFail with an outcome annotation carries outcome_class and failure_tag on the frozen instance", () => {
    const f = toFail(evaluating(), evidence({ observed: { "rect.height": 22 } }), { outcome: { outcome_class: OutcomeClass.Healthy, failure_tag: FailureTag.Ambient } });
    expect(f.outcome).toEqual({ outcome_class: OutcomeClass.Healthy, failure_tag: FailureTag.Ambient });
    expect(Object.isFrozen(f.outcome)).toBe(true);
    expect(() => {
      (f as { outcome?: { failure_tag?: string } }).outcome!.failure_tag = FailureTag.RuleViolation;
    }).toThrow();
    expect(f.outcome?.failure_tag).toBe(FailureTag.Ambient);
  });

  test("toPass with an outcome annotation carries the class, the trigger record ref and the healthy control ref", () => {
    const p = toPass(evaluating(), evidence(), { outcome: { outcome_class: OutcomeClass.InducedFault, trigger_record_ref: "induced-layout-rejection:reject", healthy_control_ref: "WORKER:T5" } });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.value.outcome).toEqual({ outcome_class: OutcomeClass.InducedFault, trigger_record_ref: "induced-layout-rejection:reject", healthy_control_ref: "WORKER:T5" });
    expect(Object.isFrozen(p.value.outcome)).toBe(true);
  });

  test("toUnverified with an outcome annotation keeps the class beside the typed reason (a contaminated healthy row is still a healthy row)", () => {
    const u = toUnverified(evaluating(), UnverifiedReason.ContaminatedState, [{ code: "fault-step", message: "state healthy applied trigger reject" }], { outcome: { outcome_class: OutcomeClass.Healthy } });
    expect(u.state).toBe(InstanceState.Unverified);
    expect(u.reason).toBe(UnverifiedReason.ContaminatedState);
    expect(u.outcome).toEqual({ outcome_class: OutcomeClass.Healthy });
  });

  test("without an annotation the terminal carries no outcome field (non-matrix obligations are unchanged)", () => {
    expect(toFail(evaluating(), evidence()).outcome).toBeUndefined();
    const p = toPass(evaluating(), evidence());
    if (!p.ok) throw new Error("fixture pass must construct");
    expect(p.value.outcome).toBeUndefined();
  });

  test("the annotation is cloned: mutating the caller's object after construction does not reach the instance", () => {
    const annotation: { -readonly [K in keyof OutcomeAnnotation]: OutcomeAnnotation[K] } = { outcome_class: OutcomeClass.Healthy, failure_tag: FailureTag.Ambient };
    const f = toFail(evaluating(), evidence(), { outcome: annotation });
    annotation.failure_tag = FailureTag.RuleViolation;
    expect(f.outcome?.failure_tag).toBe(FailureTag.Ambient);
  });
});

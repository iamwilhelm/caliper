// proves ADR-0094:D5 / ADR-0094:D6 (translation inputs; both amended by ADR-0092:D1) / ADR-0094:C-legacy-5 / SIS-1340:preamble-1332-import (F1)
//        SIS-1340:AC10 (missing subject/state/binding → unverified) / R1 / R15 / R20 / R21 / R24 / R25 / R46 / R49 / R50
//        T2–T8 / IT2 IT3 IT4 IT6 IT10 IT11 IT12 / I1 / I4 / I6 / I9 / I12 / AC18 / AC19 (core) / AC22 (core)
// `evaluate` is the pure orchestration S1→terminal for every (obligation × kind × applicability).
// Plausible violators: iterating RULES instead of OBLIGATIONS (drops C2, IT10); skipping an unknown
// operator (IT4); evaluating anyway when the capability is outside the envelope (IT12); counting a
// transported N/A as pass (IT11); reading a prior run (R49). The SIS-1344 freshness rows (a stale or
// invalidated manifest decision blocks pass: AC19's declared-input half, T10, T11) were deleted with that
// retired input (ADR-0092:D1: "the current run is the evidence").
import { describe, expect, test } from "bun:test";
import { without } from "../test-support";
import { CardinalityKind, CoordinateFrame, EvidenceState, InstanceState, ObservationCapability, OperatorId, OperatorVersion, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { SetupStepKind } from "../schema/binding-schema";
import {
  absent,
  applicabilityMobile,
  answerTextRule,
  controlHeightRule,
  controlsBinding,
  law,
  programFor,
  type TestClaim,
  element,
  environment,
  manifestRef,
  obligation,
  obligationsFor,
  rect,
  rowsStableRule,
  snapshot,
  stableCapture,
  subject,
  triggerRecord,
  WORKER_OUTCOMES_STATES,
  workerOutcomesBinding,
  workerOutcomesClaims,
  workerOutcomesObligations,
  workerOutcomesSnapshot,
} from "../test-support";
import { evaluate } from "./evaluate";
import type { EvaluateInput } from "./evaluate";

type Overrides = Partial<Omit<EvaluateInput, "program">> & {
  readonly claims?: readonly TestClaim[];
  readonly dimensions?: Dimensions;
};

function input({ claims = [controlHeightRule(), answerTextRule()], dimensions, ...overrides }: Overrides = {}): EvaluateInput {
  const context = {
    run_id: "run-1",
    engine_version: "0.1.0",
    binding: controlsBinding(),
    obligations: obligationsFor(["DSB-9200:C5", "DSB-9200:C18"]),
    snapshots: [snapshot()],
    transitions: [],
    ...overrides,
  };
  return { ...context, program: programFor(claims, context, dimensions) };
}

function terminal(out: ReturnType<typeof evaluate>) {
  if (!out.ok) throw new Error(`evaluate blocked: ${JSON.stringify(out.error)}`);
  return out.value.instances;
}
const byId = (instances: ReturnType<typeof terminal>, id: string, kind = VerifierKind.Measure) =>
  instances.filter((i) => i.source_obligation_id === id && i.verifier_kind === kind);

describe("evaluate — faithful run (T2→T4→T6)", () => {
  test("the faithful snapshot passes both rules; one terminal instance per obligation×kind", () => {
    const instances = terminal(evaluate(input()));
    expect(instances.map((i) => [i.source_obligation_id, i.state])).toEqual(
      expect.arrayContaining([
        ["DSB-9200:C5", InstanceState.Pass],
        ["DSB-9200:C18", InstanceState.Pass],
      ]),
    );
    expect(instances).toHaveLength(2);
    expect(new Set(instances.map((i) => i.instance_id)).size).toBe(2);
  });

  test("I9: every pass carries a manifest reference and evidence_state current", () => {
    for (const i of terminal(evaluate(input())).filter((i) => i.state === InstanceState.Pass)) {
      expect(i.evidence.manifest_ref.manifest_id).toBe(manifestRef().manifest_id);
      expect(i.evidence.evidence_state).toBe(EvidenceState.Current);
      expect(i.evidence.snapshot_refs.length).toBeGreaterThan(0);
    }
  });

  test("T7: the `small` snapshot fails the height rule with expected ≥44 / observed 22 and passes the answer rule", () => {
    const small = snapshot({ subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", [element({ rect: rect(16, 16, 64, 22) })]) : s)) });
    const result = evaluate(input({ snapshots: [small] }));
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.rule_verdicts).toContainEqual(expect.objectContaining({
      disposition: "fail", detail: expect.stringContaining("outside the range"),
    }));
    const instances = terminal(result);
    const height = byId(instances, "DSB-9200:C5")[0]!;
    expect(height.state).toBe(InstanceState.Fail);
    if (height.state !== InstanceState.Fail) return;
    expect(height.evidence.expected).toEqual({ min: 44 });
    expect(height.evidence.observed).toEqual({ "rect.height": 22 });
    expect(byId(instances, "DSB-9200:C18")[0]?.state).toBe(InstanceState.Pass);
  });
});

describe("evaluate — shared-contract fixture custody", () => {
  const sameObligationRules = () => {
    const foundation = controlHeightRule({ rule_id: "foundation-height", applicability: applicabilityMobile("foundation-chips") });
    const temporal = controlHeightRule({ rule_id: "temporal-height", applicability: applicabilityMobile("temporal-reference") });
    return { foundation, temporal };
  };

  test("a temporal binding evaluates only the temporal fixture rule", () => {
    const { foundation, temporal } = sameObligationRules();
    const binding = controlsBinding({
      states: controlsBinding().states.map((state) =>
        state.state_id === "default"
          ? { ...state, setup: [{ kind: SetupStepKind.Navigate, fixture_id: "temporal-reference" }] }
          : state,
      ),
    });
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "temporal-reference" }) });
    const row = byId(terminal(evaluate(input({ claims: [foundation, temporal], binding, snapshots: [observed] }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    if (row.state !== InstanceState.Pass) return;
    expect(row.rule.rule_id).toBe("temporal-height");
    expect(row.evidence.manifest_ref.fixture_id).toBe("temporal-reference");
  });

  test("a foundation binding evaluates only the foundation fixture rule", () => {
    const { foundation, temporal } = sameObligationRules();
    const binding = controlsBinding({
      states: controlsBinding().states.map((state) =>
        state.state_id === "default"
          ? { ...state, setup: [{ kind: SetupStepKind.Navigate, fixture_id: "foundation-chips" }] }
          : state,
      ),
    });
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "foundation-chips" }) });
    const row = byId(terminal(evaluate(input({ claims: [foundation, temporal], binding, snapshots: [observed] }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    if (row.state !== InstanceState.Pass) return;
    expect(row.rule.rule_id).toBe("foundation-height");
    expect(row.evidence.manifest_ref.fixture_id).toBe("foundation-chips");
  });

  // SIS-1318 landing (cross-model round 7): a run pinned to one document keeps custody over the fixtures
  // the binding navigates to; a label the binding never navigates to is judged on the pinned document.
  const withStates = (fixtures: readonly string[]) => controlsBinding({
    states: [
      ...controlsBinding().states.map((state) => (state.state_id === "default" ? { ...state, setup: [{ kind: SetupStepKind.Navigate as const, fixture_id: fixtures[0]! }] } : state)),
      ...fixtures.slice(1).map((fixture_id, i) => ({ ...controlsBinding().states[0]!, state_id: `rest-${i}`, setup: [{ kind: SetupStepKind.Navigate as const, fixture_id }] })),
    ],
  });
  const tooTall = (rule_id: string, fixture: string) => controlHeightRule({ rule_id, applicability: applicabilityMobile(fixture), expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 9999 } });

  test("a state subset keeps a shared check when a sibling names the requested document", () => {
    const binding = withStates(["set", "unset"]);
    const list = obligationsFor(["DSB-9200:C5"]);
    const obligations = { ...list, obligations: list.obligations.map(o => ({ ...o, applicability: { ...o.applicability, state: "default,rest-0" } })) };
    const observed = snapshot({ state_id: "rest-0", manifest_ref: manifestRef({ fixture_id: "unset" }) });
    const local = controlHeightRule({ rule_id: "local", applicability: applicabilityMobile("unset", "rest-0") });
    const shared = (fixture: string) => {
      const rule = tooTall("shared", fixture);
      const { state: _state, ...scope } = rule.applicability;
      return { ...rule, applicability: { ...scope, states: ["default", "rest-0"] } };
    };
    const run = (fixture: string, other?: string) => {
      const snapshots = other ? [observed, snapshot({ state_id: "unrelated", manifest_ref: manifestRef({ fixture_id: other }) })] : [observed];
      const result = evaluate(input({ binding, obligations, snapshots, requested_states: ["rest-0"], claims: [local, shared(fixture)] }));
      if (!result.ok) throw Error(result.error.message);
      return result.value.instances[0]!.state;
    };
    // The first run exercises the run-wide preference. The second has a
    // capture of the named document, but none of its listed states there.
    expect(run("set")).toBe(InstanceState.Fail);
    expect(run("set", "set")).toBe(InstanceState.Fail);
    expect(run("other", "other")).toBe(InstanceState.Pass);
  });

  test("a pinned run excludes the rule of a sibling fixture the binding navigates to", () => {
    const { temporal } = sameObligationRules();
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "temporal-reference" }) });
    // the sibling rule would FAIL if judged (min 9999); the row passes only because custody excluded it
    const row = byId(terminal(evaluate(input({ claims: [temporal, tooTall("foundation-height", "foundation-chips")], binding: withStates(["temporal-reference", "foundation-chips"]), snapshots: [observed], pinned_document: "temporal-reference" }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    if (row.state !== InstanceState.Pass) return;
    expect(row.rule.rule_id).toBe("temporal-height");
  });

  test("a pinned run keeps a rule whose fixture label the binding never navigates to (the calibration `stable` path)", () => {
    const { temporal } = sameObligationRules();
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "temporal-reference" }) });
    // the labelled rule fails on the pinned document, proving it was judged there
    const row = byId(terminal(evaluate(input({ claims: [temporal, tooTall("stable-height", "stable")], binding: withStates(["temporal-reference"]), snapshots: [observed], pinned_document: "temporal-reference" }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Fail);
    if (row.state !== InstanceState.Fail) return;
    expect(row.rule.rule_id).toBe("stable-height");
  });

  test("a pinned document the binding never navigates to is a case label: every rule is judged on it", () => {
    const { foundation, temporal } = sameObligationRules();
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "small" }) });
    const row = byId(terminal(evaluate(input({ claims: [foundation, tooTall("temporal-tall", "temporal-reference")], binding: withStates(["foundation-chips", "temporal-reference"]), snapshots: [observed], pinned_document: "small" }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Fail);
    if (row.state !== InstanceState.Fail) return;
    expect(row.rule.rule_id).toBe("temporal-tall");
    void temporal;
  });

  // Regression (SIS-1319 re-review): the fixture is a preference among siblings, not a gate. The calibration
  // and outcome packs run ONE rule set (addressed to `faithful`) across mutated fixtures; a hard gate turned
  // every such row into `no-rule` (13 cli/outcome-cli tests).
  test("a rule addressed to one fixture still judges a capture of another fixture when no sibling names the captured one", () => {
    const faithful = controlHeightRule({ rule_id: "faithful-height", applicability: applicabilityMobile("faithful") });
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "fake-worker" }) });
    const row = byId(terminal(evaluate(input({ claims: [faithful], snapshots: [observed] }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    if (row.state !== InstanceState.Pass) return;
    expect(row.rule.rule_id).toBe("faithful-height");
    expect(row.evidence.manifest_ref.fixture_id).toBe("fake-worker");
  });

  test("with a sibling on the captured fixture and one off it, only the sibling on the captured fixture judges", () => {
    const faithful = controlHeightRule({ rule_id: "faithful-height", applicability: applicabilityMobile("faithful") });
    const other = controlHeightRule({ rule_id: "other-height", applicability: applicabilityMobile("fake-worker") });
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "fake-worker" }) });
    const rows = byId(terminal(evaluate(input({ claims: [faithful, other], snapshots: [observed] }))), "DSB-9200:C5");
    expect(rows.map((r) => (r.state === InstanceState.Pass ? r.rule.rule_id : r.state))).toEqual(["other-height"]);
  });

  // SIS-1319 landing: the product contract is the union of every leaf's rules, so a sibling transcribed
  // against a fixture this run never loaded (another leaf's `uncommitted` state) must not have its subjects
  // demanded of this run's binding when a sibling's fixture IS in the run.
  test("a sibling whose fixture is nowhere in the run is dropped when another sibling's fixture is loaded; kept when none is", () => {
    const temporal = controlHeightRule({ rule_id: "temporal-height", applicability: applicabilityMobile("temporal-reference") });
    const reveal = controlHeightRule({ rule_id: "reveal-height", applicability: { ...applicabilityMobile("sis-1320-reveal-toggle"), state: "uncommitted" } });
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "temporal-reference" }) });
    const rows = byId(terminal(evaluate(input({ claims: [temporal, reveal], snapshots: [observed] }))), "DSB-9200:C5");
    expect(rows.map((r) => (r.state === InstanceState.Pass ? r.rule.rule_id : r.state))).toEqual(["temporal-height"]);
    const faithful = controlHeightRule({ rule_id: "faithful-height", applicability: applicabilityMobile("faithful") });
    const mutated = snapshot({ manifest_ref: manifestRef({ fixture_id: "fake-worker" }) });
    const packRows = byId(terminal(evaluate(input({ claims: [faithful], snapshots: [mutated] }))), "DSB-9200:C5");
    expect(packRows.map((r) => (r.state === InstanceState.Pass ? r.rule.rule_id : r.state))).toEqual(["faithful-height"]);
  });

  // Adversarial (gpt-6-astra, SIS-1319 re-review): the preference must never let a captured snapshot sibling
  // hide a transition sibling whose capture is missing — the missing transition stays a typed unverified row.
  test("a captured snapshot rule beside an uncaptured transition rule on the same fixture leaves the cell unverified, never a silent pass", () => {
    const height = controlHeightRule({ rule_id: "stable-height", source_obligation_id: "DSB-9200:C19", applicability: applicabilityMobile("stable") });
    const stable = rowsStableRule();
    const observed = snapshot({ manifest_ref: manifestRef({ fixture_id: "stable" }) });
    const row = byId(terminal(evaluate(input({ claims: [height, stable], obligations: obligationsFor(["DSB-9200:C19"]), snapshots: [observed], transitions: [] }))), "DSB-9200:C19")[0]!;
    expect(row.state).toBe(InstanceState.Unverified);
    if (row.state !== InstanceState.Unverified) return;
    expect(row.diagnostics.map((d) => d.code)).toContain(`rule:${stable.rule_id}`);
    expect(row.diagnostics.some((d) => d.message.includes("transition-missing") || d.message.includes("no completed capture"))).toBe(true);
  });
});

describe("evaluate — I4: instances = obligations × kinds × applicability, or the run is blocked", () => {
  test("AC18 / F1: a ledger with C1–C3 and rules for C1, C3 emits C2 as unverified: subject-missing (no rule) — never omitted (IT10)", () => {
    const claims = [controlHeightRule({ source_obligation_id: "DSB-9200:C1" }), answerTextRule({ source_obligation_id: "DSB-9200:C3" })];
    const instances = terminal(evaluate(input({ claims, obligations: obligationsFor(["DSB-9200:C1", "DSB-9200:C2", "DSB-9200:C3"]) })));
    expect(instances).toHaveLength(3);
    const c2 = byId(instances, "DSB-9200:C2")[0]!;
    expect(c2.state).toBe(InstanceState.Unverified);
    if (c2.state !== InstanceState.Unverified) return;
    expect(c2.reason).toBe(UnverifiedReason.SubjectMissing);
    expect(JSON.stringify(c2.diagnostics)).toMatch(/no rule/i);
  });

  test("an obligation with two verifier kinds yields two instances, one per kind (R50: the measure pass never closes the perceptual kind)", () => {
    const obligations = { ...obligationsFor([]), obligations: [obligation("DSB-9200:C5", [VerifierKind.Measure, VerifierKind.Perceptual])] };
    const instances = terminal(evaluate(input({ claims: [controlHeightRule()], obligations })));
    expect(instances).toHaveLength(2);
    expect(byId(instances, "DSB-9200:C5", VerifierKind.Measure)[0]?.state).toBe(InstanceState.Pass);
    const perceptual = byId(instances, "DSB-9200:C5", VerifierKind.Perceptual)[0]!;
    expect(perceptual.state).not.toBe(InstanceState.Pass);
    expect(perceptual.instance_id).not.toBe(byId(instances, "DSB-9200:C5")[0]?.instance_id);
  });

  test("IT11: a source-approved not_applicable obligation is transported with its authority and is never a pass", () => {
    const obligations = {
      ...obligationsFor([]),
      obligations: [obligation("DSB-9200:C7", [VerifierKind.Measure], { not_applicable: { authority: "DSB-9200 r1 §Scope", rationale: "desktop-only item" } })],
    };
    const instances = terminal(evaluate(input({ claims: [], obligations })));
    expect(instances).toHaveLength(1);
    const na = instances[0]!;
    expect(na.state).not.toBe(InstanceState.Pass);
    expect(na.not_applicable).toEqual({ authority: "DSB-9200 r1 §Scope", rationale: "desktop-only item" });
  });

  test("the evaluator has no way to emit not_applicable from a rule: an obligation WITHOUT the source flag never gets one", () => {
    for (const i of terminal(evaluate(input()))) expect(i.not_applicable).toBeUndefined();
  });

  test("a rule whose source_obligation_id is absent from the ledger cannot invent an obligation (R25): it is reported contract-invalid, not evaluated", () => {
    const claims = [controlHeightRule(), answerTextRule({ source_obligation_id: "DSB-9200:C99" })];
    const out = evaluate(input({ claims, obligations: obligationsFor(["DSB-9200:C5"]) }));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.instances.map((i) => i.source_obligation_id)).toEqual(["DSB-9200:C5"]);
    expect(out.value.diagnostics).toContainEqual(expect.objectContaining({ code: expect.stringMatching(/contract-invalid|unlisted/), message: expect.stringContaining("DSB-9200:C99") }));
  });

  test("R55: an obligation marked unsupported_by_engine terminates unverified: capability-unsupported with the limitation text (never pass, never absent)", () => {
    const obligations = {
      ...obligationsFor([]),
      obligations: [
        obligation("DSB-9201:C-legacy-2", [VerifierKind.Browser], {
          unsupported_by_engine: { limitation: "browser-temporal behavior outside the initial operator vocabulary", supporting_evidence: ["scripts/qa-pager-smoke.sh"] },
        }),
      ],
    };
    const instances = terminal(evaluate(input({ claims: [], obligations })));
    const row = byId(instances, "DSB-9201:C-legacy-2", VerifierKind.Browser)[0]!;
    expect(row.state).toBe(InstanceState.Unverified);
    if (row.state !== InstanceState.Unverified) return;
    expect(row.reason).toBe(UnverifiedReason.CapabilityUnsupported);
    expect(JSON.stringify(row.diagnostics)).toContain("browser-temporal behavior outside the initial operator vocabulary");
  });
});

describe("evaluate — validation failures terminate in S7 with the matching reason (T3 / IT4 / IT12 / AC22)", () => {
  test("IT4: an unknown operator id yields unverified: unknown-operator for THAT instance; the other rule still passes", () => {
    const claims = [controlHeightRule({ operator: { id: "regex-match", version: OperatorVersion.V1 } }), answerTextRule()];
    const instances = terminal(evaluate(input({ claims })));
    const c5 = byId(instances, "DSB-9200:C5")[0]!;
    expect(c5.state).toBe(InstanceState.Unverified);
    if (c5.state === InstanceState.Unverified) expect(c5.reason).toBe(UnverifiedReason.UnknownOperator);
    expect(byId(instances, "DSB-9200:C18")[0]?.state).toBe(InstanceState.Pass);
  });

  test("IT4: an unknown operator VERSION likewise terminates in unverified: unknown-operator", () => {
    const claims = [controlHeightRule({ operator: { id: OperatorId.NumericRange, version: "2" } }), answerTextRule()];
    const c5 = byId(terminal(evaluate(input({ claims }))), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.UnknownOperator);
  });

  test("conflicting expectations terminate BOTH conflicting instances as unverified: conflicting-expectations", () => {
    const conflicting = controlHeightRule({ rule_id: "control-height-40", expected: { measurement: "rect.height", unit: "css-px", tolerance: 0, min: 40 } });
    const claims = [controlHeightRule(), conflicting, answerTextRule()];
    const instances = terminal(evaluate(input({ claims })));
    const c5 = byId(instances, "DSB-9200:C5");
    expect(c5.length).toBeGreaterThan(0);
    for (const i of c5) expect(i.state === InstanceState.Unverified && i.reason).toBe(UnverifiedReason.ConflictingExpectations);
    expect(byId(instances, "DSB-9200:C18")[0]?.state).toBe(InstanceState.Pass);
  });

  test("AC22 (a): a rule subject with no binding entry → unverified: subject-missing before any observation is consulted", () => {
    const binding = controlsBinding();
    const withoutControl = { ...binding, subjects: binding.subjects.filter((s) => s.semantic_id !== "control") };
    const c5 = byId(terminal(evaluate(input({ binding: withoutControl }))), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.SubjectMissing);
  });

  test("AC22 (b): a rule applicability state with no declared state setup → unverified: state-unreachable", () => {
    const rule = controlHeightRule({ applicability: { ...controlHeightRule().applicability, state: "pressed" } });
    const c5 = byId(terminal(evaluate(input({ claims: [rule, answerTextRule()] }))), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.StateUnreachable);
  });

  test("AC22 (c): a binding for a different consumer → unverified: subject-missing for every rule of this consumer", () => {
    const foreign = { ...controlsBinding(), consumer_id: "some-other-consumer" };
    const instances = terminal(evaluate(input({ binding: foreign })));
    expect(instances).toHaveLength(2);
    for (const i of instances) expect(i.state === InstanceState.Unverified && i.reason).toBe(UnverifiedReason.SubjectMissing);
  });

  test("IT12: a rule requiring occlusion-proof is unverified: capability-unsupported and is NOT evaluated (its text is wrong, yet no fail)", () => {
    const rule = answerTextRule({ capability_required: ObservationCapability.OcclusionProof });
    const wrong = snapshot({ subjects: snapshot().subjects.map((s) => (s.semantic_id === "answer" ? subject("answer", [element({ text: { text_content: "wrong" } })]) : s)) });
    const c18 = byId(terminal(evaluate(input({ claims: [controlHeightRule(), rule], snapshots: [wrong] }))), "DSB-9200:C18")[0]!;
    expect(c18.state).toBe(InstanceState.Unverified);
    if (c18.state === InstanceState.Unverified) expect(c18.reason).toBe(UnverifiedReason.CapabilityUnsupported);
  });
});

describe("evaluate — collection outcomes (T4 / T5 / IT2 / IT3 / IT6 / AC19)", () => {
  test("T5: One with zero matches in the snapshot → unverified: subject-missing; never a vacuous pass (IT3)", () => {
    const missing = snapshot({ subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", []) : s)) });
    const c5 = byId(terminal(evaluate(input({ snapshots: [missing] }))), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.SubjectMissing);
  });

  test("T5: One with two matches → unverified: subject-ambiguous; never first-match", () => {
    const dup = snapshot({ subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", [element(), element()]) : s)) });
    const result = evaluate(input({ snapshots: [dup] }));
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.rule_verdicts).toContainEqual(expect.objectContaining({
      reason: UnverifiedReason.SubjectAmbiguous, detail: expect.stringMatching(/control.*2/),
    }));
    const c5 = byId(terminal(result), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Unverified && c5.reason).toBe(UnverifiedReason.SubjectAmbiguous);
  });

  test("KTD17 / AC29: Absent cardinality with zero matches under an expected-absence rule PASSES for the declared reason", () => {
    const rule = controlHeightRule({
      rule_id: "indicator-absent-desktop",
      applicability: { ...controlHeightRule().applicability, viewport: ViewportClass.Desktop },
      subjects: [{ semantic_id: "control", cardinality: absent }],
      expected: { measurement: "resolved_count", unit: "count", tolerance: 0, max: 0 },
    });
    const binding = controlsBinding();
    const absentBinding = { ...binding, subjects: binding.subjects.map((s) => (s.semantic_id === "control" ? { ...s, expected_cardinality: absent } : s)) };
    const desktop = snapshot({ environment: environment({ viewport: { w: 1280, h: 720 } }), manifest_ref: manifestRef({ viewport: { w: 1280, h: 720 } }), subjects: [subject("control", [])] });
    // NOTE R25: the row carries the OBLIGATION's applicability, so the obligation must be listed at
    // desktop for a desktop rule + desktop snapshot to close it (see the negative control below).
    const mobileList = obligationsFor(["DSB-9200:C5"]);
    const listedAtDesktop = { ...mobileList, obligations: mobileList.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, viewport: ViewportClass.Desktop } })) };
    const c5 = byId(terminal(evaluate(input({ claims: [rule], binding: absentBinding, obligations: listedAtDesktop, snapshots: [desktop] }))), "DSB-9200:C5")[0]!;
    expect(c5.state).toBe(InstanceState.Pass);
    expect(absent.kind).toBe(CardinalityKind.Absent);
  });

  test("R25 negative control: a desktop rule + desktop snapshot cannot close an obligation LISTED at mobile → unverified: viewport-mismatch (applicability-mismatch)", () => {
    // NOTE the row would otherwise claim mobile conformance on desktop evidence — the PR #585
    // review finding. Rule and snapshot agree with each other; only the ledger entry differs.
    const rule = controlHeightRule({
      rule_id: "indicator-absent-desktop",
      applicability: { ...controlHeightRule().applicability, viewport: ViewportClass.Desktop },
      subjects: [{ semantic_id: "control", cardinality: absent }],
      expected: { measurement: "resolved_count", unit: "count", tolerance: 0, max: 0 },
    });
    const binding = controlsBinding();
    const absentBinding = { ...binding, subjects: binding.subjects.map((s) => (s.semantic_id === "control" ? { ...s, expected_cardinality: absent } : s)) };
    const desktop = snapshot({ environment: environment({ viewport: { w: 1280, h: 720 } }), manifest_ref: manifestRef({ viewport: { w: 1280, h: 720 } }), subjects: [subject("control", [])] });
    const listedAtMobile = obligationsFor(["DSB-9200:C5"]); // test-support lists obligations at mobile
    const c5 = byId(terminal(evaluate(input({ claims: [rule], binding: absentBinding, obligations: listedAtMobile, snapshots: [desktop] }))), "DSB-9200:C5")[0]!;
    expect(c5.state).toBe(InstanceState.Unverified);
    if (c5.state !== InstanceState.Unverified) return;
    expect(c5.reason).toBe(UnverifiedReason.ViewportMismatch);
    expect(c5.diagnostics).toContainEqual(expect.objectContaining({ code: "applicability-mismatch" }));
  });

  test("IT2: a snapshot lacking the measurement the rule reads is unverified, never a pass/fail computed from zero", () => {
    const rule = controlHeightRule({ expected: { measurement: "overflow_x_excess_px", unit: "css-px", tolerance: 0, max: 0 } });
    const noOverflow = without(element(), "overflow_x_excess_px");
    const s = snapshot({ subjects: snapshot().subjects.map((x) => (x.semantic_id === "control" ? subject("control", [noOverflow]) : x)) });
    const c5 = byId(terminal(evaluate(input({ claims: [rule], obligations: obligationsFor(["DSB-9200:C5"]), snapshots: [s] }))), "DSB-9200:C5")[0]!;
    expect(c5.state).toBe(InstanceState.Unverified);
  });

  test("AC19 (collector side): a snapshot whose CONFIRMED viewport is 1280×720 cannot satisfy a [viewport:mobile] rule → viewport-mismatch", () => {
    const desktop = snapshot({ environment: environment({ viewport: { w: 1280, h: 720 } }), manifest_ref: manifestRef({ viewport: { w: 1280, h: 720 } }) });
    const instances = terminal(evaluate(input({ snapshots: [desktop] })));
    for (const i of instances) expect(i.state === InstanceState.Unverified && i.reason).toBe(UnverifiedReason.ViewportMismatch);
  });

  test("a snapshot for a different state is not used for a rule's state (no cross-state borrowing)", () => {
    const advancedOnly = snapshot({ state_id: "advanced" });
    const c5 = byId(terminal(evaluate(input({ snapshots: [advancedOnly] }))), "DSB-9200:C5")[0]!;
    expect(c5.state).toBe(InstanceState.Unverified);
  });

  test("a transition rule is judged on a transition capture: `stable` passes, and with no capture supplied it is unverified: state-unreachable", () => {
    const claims = [rowsStableRule()];
    const withCapture = byId(terminal(evaluate(input({ claims, obligations: obligationsFor(["DSB-9200:C19"]), transitions: [stableCapture()] }))), "DSB-9200:C19")[0]!;
    expect(withCapture.state).toBe(InstanceState.Pass);
    const without = byId(terminal(evaluate(input({ claims, obligations: obligationsFor(["DSB-9200:C19"]), transitions: [] }))), "DSB-9200:C19")[0]!;
    expect(without.state === InstanceState.Unverified && without.reason).toBe(UnverifiedReason.StateUnreachable);
  });
});

describe("evaluate — unbound native controls need disposition (R21 / AC15)", () => {
  test("an unbound 22px control in the snapshot becomes its own unverified row, so the surface cannot be fully passing", () => {
    const s = snapshot({ unbound_native_controls: [{ locator: "main > button:nth-of-type(2)", tag: "button", rect: rect(96, 16, 64, 22), text_content: "Extra" }] });
    const instances = terminal(evaluate(input({ snapshots: [s] })));
    const extra = instances.filter((i) => i.state === InstanceState.Unverified);
    expect(extra.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(extra)).toMatch(/disposition/i);
    expect(JSON.stringify(extra)).toContain("Extra");
  });

  test("with no unbound controls, no extra row appears (negative control)", () => {
    expect(terminal(evaluate(input()))).toHaveLength(2);
  });
});

describe("evaluate — determinism and purity (I1 / R1 / R49)", () => {
  test("I1: the same input evaluated twice yields identical instances", () => {
    expect(evaluate(input())).toEqual(evaluate(input()));
  });

  test("a different run_id changes only instance ids, never dispositions or evidence", () => {
    const a = terminal(evaluate(input({ run_id: "run-1" })));
    const b = terminal(evaluate(input({ run_id: "run-2" })));
    const strip = (xs: { instance_id: string }[]) => xs.map(({ instance_id: _id, ...rest }) => rest);
    expect(strip(a)).toEqual(strip(b));
    expect(a.map((i) => i.instance_id)).not.toEqual(b.map((i) => i.instance_id));
  });

  test("SIS-1341 IT11 / R35: run-id invariance extends to OUTCOME entries — dispositions, tags and trigger refs identical, only instance ids differ", () => {
    // NOTE the literal tags below are the FailureTag / OutcomeClass enum values (enums.test); this file
    // stays link-clean so the pre-SIS-1341 suite keeps running while U1/U2 land.
    const snapshots = [workerOutcomesSnapshot(WORKER_OUTCOMES_STATES.healthy, { face: "error" }), workerOutcomesSnapshot(WORKER_OUTCOMES_STATES.rejection, { snapshot_id: "s-" + "f".repeat(62) })];
    const outcomeInput = (run_id: string): EvaluateInput => ({ ...input({ run_id, claims: workerOutcomesClaims(), binding: workerOutcomesBinding(), obligations: workerOutcomesObligations(), snapshots }), trigger_records: [triggerRecord()] });
    const a = terminal(evaluate(outcomeInput("run-1")));
    const b = terminal(evaluate(outcomeInput("run-2")));
    const strip = (xs: { instance_id: string }[]) => xs.map(({ instance_id: _id, ...rest }) => rest);
    expect(strip(a)).toEqual(strip(b));
    expect(a.map((i) => i.instance_id)).not.toEqual(b.map((i) => i.instance_id));
    expect(a.map((i) => [i.source_obligation_id, i.state, i.outcome?.outcome_class, i.outcome?.failure_tag ?? i.outcome?.trigger_record_ref ?? null])).toEqual(
      expect.arrayContaining([
        ["WORKER:T5", InstanceState.Fail, "healthy", "ambient"],
        ["WORKER:T6", InstanceState.Pass, "induced-fault", "induced-layout-rejection:reject"],
      ]),
    );
  });

  test("R49: evaluate has no channel for prior runs — a `prior_runs` input is a type error", () => {
    // @ts-expect-error prior observations cannot be handed to the evaluator (reuse only under SIS-1344 policy)
    const withPrior: EvaluateInput = { ...input(), prior_runs: [] };
    expect(withPrior.run_id).toBe("run-1");
  });

  test("I12: every terminal instance, including passes, carries non-empty limitations", () => {
    for (const i of terminal(evaluate(input()))) expect(i.limitations).toMatch(/\S/);
  });

  test("I6: exactly one terminal instance per instance_id", () => {
    const ids = terminal(evaluate(input())).map((i) => i.instance_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// =============================================================================================
// CRPS-0423 (ADR-0092:D2 / ADR-0092:C-legacy-1 · R3 / R7 · AC2 · KTD4 — TP2): snapshots keyed by (state, class)
// One run captures every declared state at BOTH design-system classes; a rule is evaluated against the
// snapshot whose (state, class) matches its applicability — never against "whichever was captured last".
// The fixtures below make the two classes DISAGREE on the measured value (mobile control 44px passes,
// desktop control 30px fails the same ≥44 rule), so a state-only lookup that reads the wrong class flips
// a verdict instead of passing silently. A `both` obligation yields exactly one row per class from one
// run with no `viewport-mismatch` / `state-unreachable` placeholder (AC2); a subset run that captured only
// one class still yields the typed placeholder for the other (the mechanism never says "pass" for an
// uncaptured cell — the negative control against a lookup that falls back to any class).
// NOTE test_writer (CRPS-0423): written before the keyed evaluator existed; `snapshot()` is the test-support
// builder so a later change to the snapshot's identity fields lands in one place.
// =============================================================================================
describe("evaluate — (state, class)-keyed snapshot lookup: `both` closes per class inside one run (R3 / AC2 / KTD4)", () => {
  const desktopEnv = () => environment({ viewport: { w: 1280, h: 720 } });
  const withControlHeight = (s: ReturnType<typeof snapshot>, height: number) =>
    ({ ...s, subjects: s.subjects.map((x) => (x.semantic_id === "control" ? subject("control", [element({ rect: rect(16, 16, 64, height) })]) : x)) });
  const mobileDefault = () => withControlHeight(snapshot({ snapshot_id: "s-" + "1".repeat(62), state_id: "default", environment: environment(), manifest_ref: manifestRef({ viewport: { w: 375, h: 812 }, state: "default" }) }), 44);
  const desktopDefault = () => withControlHeight(snapshot({ snapshot_id: "s-" + "2".repeat(62), state_id: "default", environment: desktopEnv(), manifest_ref: manifestRef({ viewport: { w: 1280, h: 720 }, state: "default" }) }), 30);
  const mobileAdvanced = () => withControlHeight(snapshot({ snapshot_id: "s-" + "3".repeat(62), state_id: "advanced", environment: environment(), manifest_ref: manifestRef({ viewport: { w: 375, h: 812 }, state: "advanced" }) }), 44);
  const desktopAdvanced = () => withControlHeight(snapshot({ snapshot_id: "s-" + "4".repeat(62), state_id: "advanced", environment: desktopEnv(), manifest_ref: manifestRef({ viewport: { w: 1280, h: 720 }, state: "advanced" }) }), 30);

  const mobileRule = () => controlHeightRule();
  const desktopRule = () => controlHeightRule({ rule_id: "control-height-min-desktop", applicability: { ...controlHeightRule().applicability, viewport: ViewportClass.Desktop } });
  const bothListed = () => {
    const list = obligationsFor(["DSB-9200:C5"]);
    return { ...list, obligations: list.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, viewport: ViewportClass.Both } })) };
  };
  const bothInput = (snapshots: ReturnType<typeof snapshot>[]) => input({ claims: [mobileRule(), desktopRule()], obligations: bothListed(), snapshots });

  test("with both classes captured, a `both` obligation yields exactly one row per class — mobile pass (44 ≥ 44), desktop fail (30 < 44) — and no placeholder", () => {
    const c5 = byId(terminal(evaluate(bothInput([mobileDefault(), desktopDefault()]))), "DSB-9200:C5");
    expect(c5.map((i) => [i.applicability.viewport, i.state]).sort()).toEqual([
      [ViewportClass.Desktop, InstanceState.Fail],
      [ViewportClass.Mobile, InstanceState.Pass],
    ]);
    expect(c5.filter((i) => i.state === InstanceState.Unverified)).toEqual([]);
  });

  test("a requested mobile-only run emits only the mobile row of a `both` obligation; without that request the same captures retain both classes (KTD4 / KTD10 / AC12)", () => {
    const snapshots = [mobileDefault(), desktopDefault()];
    const requested = byId(terminal(evaluate(input({
      claims: [mobileRule(), desktopRule()],
      obligations: bothListed(),
      snapshots,
      requested_viewport_classes: [ViewportClass.Mobile],
    }))), "DSB-9200:C5");
    expect(requested.map((i) => i.applicability.viewport)).toEqual([ViewportClass.Mobile]);
    expect(requested[0]?.state).toBe(InstanceState.Pass);

    const unscoped = byId(terminal(evaluate(bothInput(snapshots))), "DSB-9200:C5");
    expect(unscoped.map((i) => i.applicability.viewport).sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
  });

  test("the class decides the snapshot, not capture order: the same two snapshots listed desktop-first give the same per-class verdicts (violator: last-captured wins)", () => {
    const a = byId(terminal(evaluate(bothInput([mobileDefault(), desktopDefault()]))), "DSB-9200:C5").map((i) => [i.applicability.viewport, i.state]).sort();
    const b = byId(terminal(evaluate(bothInput([desktopDefault(), mobileDefault()]))), "DSB-9200:C5").map((i) => [i.applicability.viewport, i.state]).sort();
    expect(b).toEqual(a);
    expect(a).toEqual([[ViewportClass.Desktop, InstanceState.Fail], [ViewportClass.Mobile, InstanceState.Pass]]);
  });

  test("a mobile-only rule under a `both` obligation reads the MOBILE snapshot even when the desktop snapshot of the same state was captured last (the 30px desktop control must not leak into the mobile row)", () => {
    const list = bothListed();
    const c5 = byId(terminal(evaluate(input({ claims: [mobileRule()], obligations: list, snapshots: [mobileDefault(), desktopDefault()] }))), "DSB-9200:C5");
    const mobile = c5.find((i) => i.applicability.viewport === ViewportClass.Mobile);
    expect(mobile?.state).toBe(InstanceState.Pass);
    if (mobile?.state !== InstanceState.Pass) return;
    expect(mobile.evidence.observed).toEqual({ "rect.height": 44 });
  });

  test("negative control (subset run): only the mobile class captured → the desktop row is the typed placeholder `unverified: viewport-mismatch`, never a pass borrowed from mobile", () => {
    const c5 = byId(terminal(evaluate(bothInput([mobileDefault()]))), "DSB-9200:C5");
    const desktop = c5.find((i) => i.applicability.viewport === ViewportClass.Desktop);
    const mobile = c5.find((i) => i.applicability.viewport === ViewportClass.Mobile);
    expect(mobile?.state).toBe(InstanceState.Pass);
    expect(desktop?.state).toBe(InstanceState.Unverified);
    expect(desktop?.state === InstanceState.Unverified && desktop.reason).toBe(UnverifiedReason.ViewportMismatch);
  });

  test("multi-state (`default,pressed`-shaped) obligation: each rule reads the snapshot of the state it names; with both states captured at the rule's class no row is a placeholder and every rule passes", () => {
    const defaultRule = controlHeightRule({ rule_id: "height-default", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "default" } });
    const advancedRule = controlHeightRule({ rule_id: "height-advanced", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "advanced" } });
    const list = obligationsFor(["DSB-9200:C7"]);
    const multi = { ...list, obligations: list.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, state: "default,advanced" } })) };
    const c7 = byId(terminal(evaluate(input({ claims: [defaultRule, advancedRule], obligations: multi, snapshots: [mobileDefault(), mobileAdvanced(), desktopDefault(), desktopAdvanced()] }))), "DSB-9200:C7");
    expect(c7.length).toBeGreaterThan(0);
    for (const i of c7) expect([i.source_obligation_id, i.state]).toEqual(["DSB-9200:C7", InstanceState.Pass]);
  });

  test("a requested singleton state emits only that state from a multi-state obligation, even when both state snapshots are available (KTD4 / KTD10 / AC12)", () => {
    const defaultRule = controlHeightRule({ rule_id: "height-default", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "default" } });
    const advancedRule = controlHeightRule({ rule_id: "height-advanced", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "advanced" } });
    const list = obligationsFor(["DSB-9200:C7"]);
    const multi = { ...list, obligations: list.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, state: "default,advanced" } })) };
    const c7 = byId(terminal(evaluate(input({
      claims: [defaultRule, advancedRule],
      obligations: multi,
      snapshots: [mobileDefault(), mobileAdvanced()],
      requested_states: ["default"],
    }))), "DSB-9200:C7");

    expect(c7).toHaveLength(1);
    expect(c7[0]?.applicability.state).toBe("default");
    expect(c7[0]?.state).toBe(InstanceState.Pass);
  });

  test("requested binding state filtering preserves an undeclared source-state alias while removing declared, unrequested binding states (KTD6)", () => {
    // The register calls the focused binding state `widget-clicked`; it is source scope,
    // not a binding id. `default` is a declared binding state and may be removed here.
    const base = controlsBinding();
    const binding = {
      ...base,
      states: base.states.map((state) => state.state_id === "advanced" ? { ...state, state_id: "focused" } : state),
      actions: base.actions.map((action) => ({ ...action, expected_after_state: action.expected_after_state === "advanced" ? "focused" : action.expected_after_state })),
    };
    const list = obligationsFor(["DSB-9200:C7"]);
    const aliased = {
      ...list,
      obligations: list.obligations.map((obligation) => ({
        ...obligation,
        applicability: { ...obligation.applicability, state: "default,widget-clicked" },
      })),
    };
    const c7 = byId(terminal(evaluate(input({
      binding,
      claims: [],
      obligations: aliased,
      requested_states: ["focused"],
    }))), "DSB-9200:C7");

    expect(c7).toHaveLength(1);
    expect(c7[0]?.applicability.state).toBe("widget-clicked");
  });

  test("multi-state obligation: a transition rule belongs to the cell of its `from` state only — the other state's row carries no evidence from the capture (SIS-1323 r5)", () => {
    const list = obligationsFor(["DSB-9200:C19"]);
    const multi = { ...list, obligations: list.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, state: "default,advanced" } })) };
    const c19 = byId(terminal(evaluate(input({ claims: [rowsStableRule()], obligations: multi, snapshots: [mobileDefault(), mobileAdvanced()], transitions: [stableCapture()] }))), "DSB-9200:C19");
    const byState = new Map(c19.map((i) => [i.applicability.state, i]));
    expect(byState.get("default")?.state).toBe(InstanceState.Pass);
    const advanced = byState.get("advanced");
    expect(advanced?.state).toBe(InstanceState.Unverified);
    expect(JSON.stringify(advanced)).not.toContain("rows-stable-across-advance");
  });

  test("multi-state negative control: the `advanced` snapshot absent from the run → the advanced-scoped rule's row is `unverified: state-unreachable`, the default-scoped row still passes", () => {
    const defaultRule = controlHeightRule({ rule_id: "height-default", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "default" } });
    const advancedRule = controlHeightRule({ rule_id: "height-advanced", source_obligation_id: "DSB-9200:C7", applicability: { ...controlHeightRule().applicability, state: "advanced" } });
    const list = obligationsFor(["DSB-9200:C7"]);
    const multi = { ...list, obligations: list.obligations.map((o) => ({ ...o, applicability: { ...o.applicability, state: "default,advanced" } })) };
    const c7 = byId(terminal(evaluate(input({ claims: [defaultRule, advancedRule], obligations: multi, snapshots: [mobileDefault()] }))), "DSB-9200:C7");
    const states = c7.map((i) => i.state);
    expect(states).toContain(InstanceState.Unverified);
    const unreachable = c7.find((i) => i.state === InstanceState.Unverified);
    expect(unreachable?.state === InstanceState.Unverified && unreachable.reason).toBe(UnverifiedReason.StateUnreachable);
    expect(c7.filter((i) => i.state === InstanceState.Pass).length).toBeGreaterThanOrEqual(1);
  });
});

// ADR-0094:D4 ("for each required fixture/state/viewport") · 2026-11-24 — a run may request several widths of one
// class (`--viewport 1280x720,768x1024`). Violator: judging `matching[0]`, the widest, so a rule false at 768 passed
// in a run that captured 768, with no diagnostic.
describe("evaluate — a class-scoped rule is judged at every width of its class the run requested", () => {
  const wide = { w: 1280, h: 720 };
  const narrow = { w: 768, h: 1024 };
  const at = (viewport: { w: number; h: number }, height: number) =>
    snapshot({
      snapshot_id: `s-${viewport.w}`,
      environment: environment({ viewport }),
      manifest_ref: manifestRef({ manifest_id: `m-${viewport.w}` }),
      subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", [element({ rect: rect(16, 16, 64, height) })]) : s)),
    });
  const desktopRule = () => controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Desktop } });
  const desktopObligation = (viewport: ViewportClass = ViewportClass.Desktop) => ({ ...obligationsFor(["DSB-9200:C5"]), obligations: [{ ...obligation("DSB-9200:C5"), applicability: { surface: "controls", state: "default", viewport, consumer: "calibration" } }] });
  const row = (overrides: Overrides) => byId(terminal(evaluate(input({ claims: [desktopRule()], obligations: desktopObligation(), requested_viewports: [wide, narrow], ...overrides }))), "DSB-9200:C5")[0]!;

  test("false at 768 and true at 1280 → fail, whichever was captured first; the row names both widths and the failing one", () => {
    for (const snapshots of [[at(wide, 44), at(narrow, 30)], [at(narrow, 30), at(wide, 44)]]) {
      const r = row({ snapshots });
      expect(r.state).toBe(InstanceState.Fail);
      if (r.state !== InstanceState.Fail) return;
      expect(r.evidence.observed).toEqual({ "1280x720": { "rect.height": 44 }, "768x1024": { "rect.height": 30 } });
      expect([...r.evidence.snapshot_refs].sort()).toEqual(["s-1280", "s-768"]);
      expect(r.evidence.manifest_ref.manifest_id).toBe("m-768");
    }
  });

  test("true at both widths → pass, with both observations in the evidence", () => {
    const r = row({ snapshots: [at(wide, 44), at(narrow, 48)] });
    expect(r.state).toBe(InstanceState.Pass);
    if (r.state !== InstanceState.Pass) return;
    expect(r.evidence.observed).toEqual({ "1280x720": { "rect.height": 44 }, "768x1024": { "rect.height": 48 } });
  });

  test("a requested width with no capture → unverified with the collection's own reason, never a pass borrowed from the other width", () => {
    const missing = row({ snapshots: [at(wide, 44)] });
    expect(missing.state).toBe(InstanceState.Unverified);
    if (missing.state !== InstanceState.Unverified) return;
    expect(missing.reason).toBe(UnverifiedReason.StateUnreachable);
    expect(missing.diagnostics[0]?.message).toContain("768x1024");
    const timedOut = row({ snapshots: [at(wide, 44)], collection_failures: [{ state_id: "default", reason: UnverifiedReason.ReadinessTimeout, detail: "never still" }] });
    expect(timedOut.state).toBe(InstanceState.Unverified);
    if (timedOut.state !== InstanceState.Unverified) return;
    expect(timedOut.reason).toBe(UnverifiedReason.ReadinessTimeout);
    expect(timedOut.diagnostics[0]?.message).toBe("never still at 768x1024");
  });

  test("a violation at one width decides the row even when another requested width has no capture", () => {
    expect(row({ snapshots: [at(narrow, 30)] }).state).toBe(InstanceState.Fail);
  });

  test("one width per class: the evidence is the single observation, as before", () => {
    const r = row({ snapshots: [at(wide, 44)], requested_viewports: [wide] });
    expect(r.state === InstanceState.Pass ? r.evidence.observed : r.state).toEqual({ "rect.height": 44 });
  });

  test("`both` still closes per class: the mobile row is not judged on desktop widths", () => {
    const rows = byId(
      terminal(evaluate(input({
        claims: [controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Both } })],
        obligations: desktopObligation(ViewportClass.Both),
        snapshots: [at({ w: 375, h: 812 }, 44), at(wide, 44), at(narrow, 30)],
        requested_viewports: [{ w: 375, h: 812 }, wide, narrow],
      }))),
      "DSB-9200:C5",
    );
    expect(rows.map((r) => [r.applicability.viewport, r.state])).toEqual([[ViewportClass.Mobile, InstanceState.Pass], [ViewportClass.Desktop, InstanceState.Fail]]);
  });

  // NOTE test_writer (SIS-1816, plan-0649 U5 "Existing tests to update"): this test pinned the first-capture
  // shortcut ("`any` closes on one capture" read as "judged on one capture"). ADR-0094:D32 replaces it: `any` is
  // `all` + `independent`, judged with an "and" over every capture of its state in its range; ONE capture is
  // enough for it to CLOSE. So a single capture closes the row, and two captures with one failing fail it.
  test("ADR-0094:D32: `any` on the rule and its obligation closes on one capture, and is judged in every capture it has", () => {
    const anyRule = [controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Any } })];
    const one = row({ claims: anyRule, obligations: desktopObligation(ViewportClass.Any), snapshots: [at(wide, 44)], requested_viewports: [wide] });
    expect(one.state).toBe(InstanceState.Pass);
    const two = row({ claims: anyRule, obligations: desktopObligation(ViewportClass.Any), snapshots: [at(wide, 44), at(narrow, 30)] });
    expect(two.state).toBe(InstanceState.Fail);
  });

  test("a transition rule is judged at every captured width of its class", () => {
    const capture = (viewport: { w: number; h: number }, moved: number) => {
      const c = stableCapture();
      const env = environment({ viewport });
      const after = { ...c.after, snapshot_id: `a-${viewport.w}`, environment: env, subjects: c.after.subjects.map((s) => (s.semantic_id === "sequence-row-1" ? { ...s, elements: s.elements.map((e) => ({ ...e, rect: { ...e.rect, y: e.rect.y + moved } })) } : s)) };
      return { ...c, before: { ...c.before, snapshot_id: `b-${viewport.w}`, environment: env }, after };
    };
    const rule = rowsStableRule();
    const desktop = { ...rule, applicability: { ...rule.applicability, viewport: ViewportClass.Desktop } };
    const verdict = (moved: number) =>
      byId(terminal(evaluate(input({ claims: [desktop], obligations: { ...obligationsFor([rule.source_obligation_id]), obligations: [{ ...obligation(rule.source_obligation_id), applicability: { surface: "sequence", state: "default", viewport: ViewportClass.Desktop, consumer: "calibration" } }] }, binding: controlsBinding({ subjects: rule.subjects.map((s) => ({ semantic_id: s.semantic_id, locator: `#${s.semantic_id}`, expected_cardinality: s.cardinality })) }), transitions: [capture(wide, 0), capture(narrow, moved)], snapshots: [], requested_viewports: [wide, narrow] }))), rule.source_obligation_id)[0]!.state;
    expect(verdict(0)).toBe(InstanceState.Pass);
    expect(verdict(6)).toBe(InstanceState.Fail);
  });
});

// =============================================================================================
// SIS-1816 (plan-0649 U5 / U6) — the law words in the evaluator.
// proves ADR-0094:D37 (each citation judged in its own clause's range, counting only toward its own row) /
//        ADR-0094:D32 (a rule is judged in every capture of its state in its range, needs the captures its second
//        word asks for, and with none is `unverified`) / ADR-0094:D33 (a state list is judged in every state) /
//        ADR-0094:D55 (text sizes judged as widths are) / ADR-0094:D56 (a capture's layout is its css px width's at
//        any size) / ADR-0094:D26 (kept) / ADR-0094:D65 (a retrofitted row is its legacy twin) / ADR-0094:D28 and
//        ADR-0094:D61 (what each rule was judged over; a judged set of zero is `subject-missing`) · KTD4 / KTD11 / KTD16
// The contracts and obligation lists below are written in JSON and DECODED, as the CLI loads them, so a test reads
// the same value a run does. The snapshots differ only where a verdict must differ, so a reader of the wrong
// capture flips a verdict instead of passing silently.
// Plausible violators: C53 and C58 both judged at mobile only (the ticket's lineage violator — C58's desktop row
// would read viewport-mismatch, not fail); `by-width` judged at one width; a state list judged in its first state
// only; `slice(0, 1)` kept for `independent`; a missing capture at a size counted as a pass; counts that sum
// elements over captures (a zero hides behind a three).
// =============================================================================================
import { atLeastOne } from "../test-support";
import type { ClaimSpec, Declaration, Dimensions } from "../dvl/operands";
import { decodeObligationList } from "../schema/obligations-schema";
import type { Environment, Snapshot } from "../schema/snapshot-schema";
import { toLedgerRow, type LedgerContext } from "../ledger/ledger-translate";

type Raw = Record<string, unknown>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
function decodedOrThrow<T>(what: string, r: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }): T {
  if (!r.ok) throw new Error(`${what} does not decode: ${JSON.stringify(r.error)}`);
  return r.value;
}
const WIDTHS = [320, 375, 767, 768, 1280];
const SIZES = [16, 20];
const MOBILE = { w: 375, h: 812 };
const DESKTOP = { w: 1280, h: 720 };
const heightOf = (w: number) => (w < 768 ? 812 : 720);

const clause = (id: string, words: Raw, state = "default", kinds: VerifierKind[] = [VerifierKind.Measure]) => {
  const base = obligation(id, kinds);
  return { ...base, applicability: { surface: "controls", state, consumer: "calibration", ...words } };
};
const listOf = (...obligations: readonly unknown[]) => decodedOrThrow("obligation list", decodeObligationList(json({ ...obligationsFor([]), obligations })));

/** One capture: `control` is `height` px tall (`n` elements of it), at viewport w×h, in `state`, at `size` (absent = no size recorded). */
function shot(w: number, controlHeight: number, opts: { readonly state?: string; readonly size?: number; readonly h?: number; readonly n?: number } = {}): Snapshot {
  const state = opts.state ?? "default";
  const h = opts.h ?? heightOf(w);
  const env = { ...environment({ viewport: { w, h } }), ...(opts.size === undefined ? {} : { text_size_px: opts.size }) } as Environment;
  const tag = `${state}-${w}x${h}-${opts.size ?? 16}`;
  return snapshot({
    snapshot_id: `s-${tag}`,
    state_id: state,
    environment: env,
    manifest_ref: manifestRef({ manifest_id: `m-${tag}`, viewport: { w, h }, state }),
    subjects: snapshot().subjects.map((s) => (s.semantic_id === "control" ? subject("control", Array.from({ length: opts.n ?? 1 }, () => element({ rect: rect(16, 16, 64, controlHeight) }))) : s)),
  });
}
const everyWidth = (defectAt: number | null, opts: { readonly state?: string; readonly size?: number } = {}) => WIDTHS.map((w) => shot(w, w === defectAt ? 30 : 44, opts));

const rowsOf = (instances: ReturnType<typeof terminal>, id: string) => instances.filter((i) => i.source_obligation_id === id && i.verifier_kind === VerifierKind.Measure);
const at_ = (instances: ReturnType<typeof terminal>, id: string, viewport: ViewportClass) => rowsOf(instances, id).find((i) => i.applicability.viewport === viewport)!;
const observedOf = (i: ReturnType<typeof at_>) => (i.state === InstanceState.Pass || i.state === InstanceState.Fail ? (i.evidence.observed as Record<string, unknown>) : {});
const observedKeys = (i: ReturnType<typeof at_>) => Object.keys(observedOf(i)).sort();
const reasonOf = (i: ReturnType<typeof at_>) => (i.state === InstanceState.Unverified ? i.reason : i.state);

describe("evaluate — one law citing C53 (mobile, by-width) and C58 (all, by-width): each citation in its own clause's range (ADR-0094:D37 / ADR-0094:D32)", () => {
  const claims = [law(["DSB-9202:C53", "DSB-9202:C58"], { where: "all", width: "by-width" })];
  const obligations = () => listOf(clause("DSB-9202:C53", { where: "mobile", width: "by-width" }), clause("DSB-9202:C58", { where: "all", width: "by-width" }));
  const judge = (snapshots: Snapshot[]) => terminal(evaluate(input({ claims, dimensions: { widths: WIDTHS }, obligations: obligations(), snapshots, requested_viewports: [MOBILE, DESKTOP] })));

  test("rows keep their shape: C53 is one mobile row, C58 a mobile and a desktop row", () => {
    const instances = judge(everyWidth(null));
    expect(rowsOf(instances, "DSB-9202:C53").map((i) => i.applicability.viewport)).toEqual([ViewportClass.Mobile]);
    expect(rowsOf(instances, "DSB-9202:C58").map((i) => i.applicability.viewport).sort()).toEqual([ViewportClass.Desktop, ViewportClass.Mobile]);
  });

  test("C53's row is judged at every listed mobile width (320, 375, 767); C58's desktop row at every listed desktop width (768, 1280)", () => {
    const instances = judge(everyWidth(null));
    expect(observedKeys(at_(instances, "DSB-9202:C53", ViewportClass.Mobile))).toEqual(["320x812", "375x812", "767x812"]);
    expect(observedKeys(at_(instances, "DSB-9202:C58", ViewportClass.Mobile))).toEqual(["320x812", "375x812", "767x812"]);
    expect(observedKeys(at_(instances, "DSB-9202:C58", ViewportClass.Desktop))).toEqual(["1280x720", "768x720"]);
    for (const [id, v] of [["DSB-9202:C53", ViewportClass.Mobile], ["DSB-9202:C58", ViewportClass.Mobile], ["DSB-9202:C58", ViewportClass.Desktop]] as const) expect({ id, v, state: at_(instances, id, v).state }).toEqual({ id, v, state: InstanceState.Pass });
  });

  test("a defect only at 768 fails C58's desktop row and leaves C53's row (and C58's mobile row) passing", () => {
    const instances = judge(everyWidth(768));
    const c58d = at_(instances, "DSB-9202:C58", ViewportClass.Desktop);
    expect(c58d.state).toBe(InstanceState.Fail);
    expect(observedOf(c58d)["768x720"]).toEqual({ "rect.height": 30 });
    expect(at_(instances, "DSB-9202:C53", ViewportClass.Mobile).state).toBe(InstanceState.Pass);
    expect(at_(instances, "DSB-9202:C58", ViewportClass.Mobile).state).toBe(InstanceState.Pass);
  });

  test("negative control: the defect moved to 767 flips which rows fail — C53 and C58's mobile row fail, C58's desktop row passes", () => {
    const instances = judge(everyWidth(767));
    expect(at_(instances, "DSB-9202:C53", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
    expect(at_(instances, "DSB-9202:C58", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
    expect(at_(instances, "DSB-9202:C58", ViewportClass.Desktop).state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D32: a listed width in range with no capture leaves a by-width row unverified naming it, unless another width already fails it", () => {
    const missing767 = everyWidth(null).filter((s) => s.environment.viewport.w !== 767);
    const c53 = at_(judge(missing767), "DSB-9202:C53", ViewportClass.Mobile);
    expect(c53.state).toBe(InstanceState.Unverified);
    expect(JSON.stringify(c53.state === InstanceState.Unverified ? c53.diagnostics : [])).toContain("767x812");
    const failingElsewhere = everyWidth(320).filter((s) => s.environment.viewport.w !== 767);
    expect(at_(judge(failingElsewhere), "DSB-9202:C53", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D27: a rule with today's single citation gives today's row — one mobile capture, the single-observation evidence", () => {
    const c5 = byId(terminal(evaluate(input({ claims: [controlHeightRule()], obligations: obligationsFor(["DSB-9200:C5"]) }))), "DSB-9200:C5")[0]!;
    expect(c5.state === InstanceState.Pass && c5.evidence.observed).toEqual({ "rect.height": 44 });
    const lawC5 = byId(terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], { where: "mobile" })], obligations: obligationsFor(["DSB-9200:C5"]) }))), "DSB-9200:C5")[0]!;
    expect(lawC5.state === InstanceState.Pass && lawC5.evidence.observed).toEqual({ "rect.height": 44 });
  });
});

describe("evaluate — every capture of the state in the range, and at least what the second word asks for (ADR-0094:D32 / KTD11)", () => {
  const one = (rule: Declaration, words: Raw, dimensions: Overrides["dimensions"] = {}) => ({ claims: [rule], dimensions, obligations: listOf(clause("DSB-9200:C5", words)) });

  test("`independent` is judged in every capture of its range: a pass at 375 and a defect at 1280 fail the one `any` row", () => {
    const rows = rowsOf(terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all", width: "independent" }), { where: "all", width: "independent" }), snapshots: [shot(375, 44), shot(1280, 30)], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5");
    expect(rows.map((i) => [i.applicability.viewport, i.state])).toEqual([[ViewportClass.Any, InstanceState.Fail]]);
  });

  test("`independent` closes on one capture: a single good capture passes", () => {
    const rows = rowsOf(terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all", width: "independent" }), { where: "all", width: "independent" }), snapshots: [shot(375, 44)], requested_viewports: [MOBILE] }))), "DSB-9200:C5");
    expect(rows.map((i) => i.state)).toEqual([InstanceState.Pass]);
  });

  test("`independent` with no capture is `unverified` with the collection's reason — never a vacuous pass", () => {
    const words = { where: "all", width: "independent" };
    const timedOut = rowsOf(terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], words), words), snapshots: [], requested_viewports: [MOBILE, DESKTOP], collection_failures: [{ state_id: "default", reason: UnverifiedReason.ReadinessTimeout, detail: "never still" }] }))), "DSB-9200:C5");
    expect(timedOut.map((i) => [i.state, reasonOf(i)])).toEqual([[InstanceState.Unverified, UnverifiedReason.ReadinessTimeout]]);
    const none = rowsOf(terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], words), words), snapshots: [], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5");
    expect(none.map((i) => i.state)).toEqual([InstanceState.Unverified]);
  });

  test("`by-layout` under a widths list is judged in EVERY capture of its state in range — a defect at 767 fails the mobile row even though 375 is its one needed width", () => {
    const rows = terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all" }), { where: "all" }, { widths: WIDTHS }), snapshots: everyWidth(767), requested_viewports: [MOBILE, DESKTOP] })));
    expect(at_(rows, "DSB-9200:C5", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
    expect(at_(rows, "DSB-9200:C5", ViewportClass.Desktop).state).toBe(InstanceState.Pass);
  });

  test("`by-layout` under a widths list closes on its layouts' default widths (375, 1280): a state captured only there passes", () => {
    const rows = terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all" }), { where: "all" }, { widths: WIDTHS }), snapshots: [shot(375, 44), shot(1280, 44)], requested_viewports: [MOBILE, DESKTOP] })));
    expect(rowsOf(rows, "DSB-9200:C5").map((i) => i.state)).toEqual([InstanceState.Pass, InstanceState.Pass]);
  });

  test("`by-layout` lacking its layout's default width is `unverified` naming it (320 captured, 375 not), never a pass on another width", () => {
    const rows = terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all" }), { where: "all" }, { widths: WIDTHS }), snapshots: [shot(320, 44), shot(1280, 44)], requested_viewports: [MOBILE, DESKTOP] })));
    const mobile = at_(rows, "DSB-9200:C5", ViewportClass.Mobile);
    expect(mobile.state).toBe(InstanceState.Unverified);
    expect(JSON.stringify(mobile.state === InstanceState.Unverified ? mobile.diagnostics : [])).toContain("375x812");
  });

  test("violator: `by-width` judged at one width — a defect at 320 (not the default width) must fail the by-width row", () => {
    const rows = terminal(evaluate(input({ ...one(law(["DSB-9200:C5"], { where: "all", width: "by-width" }), { where: "all", width: "by-width" }, { widths: WIDTHS }), snapshots: everyWidth(320), requested_viewports: [MOBILE, DESKTOP] })));
    expect(at_(rows, "DSB-9200:C5", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
  });
});

describe("evaluate — legacy words under the new ones (KTD4 / ADR-0094:D65)", () => {
  const retro = { where: "all", width: "independent" };

  test("KTD4: a legacy `both` rule under an `all` + `independent` obligation needs one capture per layout — both requested captures pass; only one is `unverified`", () => {
    const both = controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Both } });
    const judge = (snapshots: Snapshot[]) => rowsOf(terminal(evaluate(input({ claims: [both], obligations: listOf(clause("DSB-9200:C5", retro)), snapshots, requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5");
    expect(judge([shot(375, 44), shot(1280, 44)]).map((i) => [i.applicability.viewport, i.state])).toEqual([[ViewportClass.Any, InstanceState.Pass]]);
    const half = judge([shot(375, 44)]);
    expect(half.map((i) => i.state)).toEqual([InstanceState.Unverified]);
    expect(JSON.stringify(half[0]!.state === InstanceState.Unverified ? half[0]!.diagnostics : [])).toContain("1280x720");
  });

  test("KTD4: a legacy `any` rule under a `both` obligation keeps today's per-class rows, each judged on its own class", () => {
    const anyRule = controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Any } });
    const both = { ...obligationsFor(["DSB-9200:C5"]), obligations: [{ ...obligation("DSB-9200:C5"), applicability: { surface: "controls", state: "default", viewport: ViewportClass.Both, consumer: "calibration" } }] };
    const rows = rowsOf(terminal(evaluate(input({ claims: [anyRule], obligations: both, snapshots: [shot(375, 44), shot(1280, 30)], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5");
    expect(rows.map((i) => [i.applicability.viewport, i.state]).sort()).toEqual([[ViewportClass.Desktop, InstanceState.Fail], [ViewportClass.Mobile, InstanceState.Pass]]);
  });

  test("ADR-0094:D65: a retrofitted obligation (`all` + `independent`) gives the row its legacy `any` twin gives — label, verdict, observation and rule_sha256", () => {
    const both = controlHeightRule({ applicability: { ...applicabilityMobile(), viewport: ViewportClass.Both } });
    const legacyList = { ...obligationsFor(["DSB-9200:C5"]), obligations: [{ ...obligation("DSB-9200:C5"), applicability: { surface: "controls", state: "default", viewport: ViewportClass.Any, consumer: "calibration" } }] };
    const strip = (i: ReturnType<typeof at_>) => ({ viewport: i.applicability.viewport, state: i.state, observed: observedOf(i), rule_sha256: i.rule_sha256 });
    const judge = (obligations: EvaluateInput["obligations"]) => rowsOf(terminal(evaluate(input({ claims: [both], obligations, snapshots: [shot(375, 44), shot(1280, 44)], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5").map(strip);
    const legacy = judge(legacyList);
    expect(legacy.map((r) => r.viewport)).toEqual([ViewportClass.Any]);
    expect(judge(listOf(clause("DSB-9200:C5", retro)))).toEqual(legacy);
  });
});

describe("evaluate — a rule's state list is judged in every listed state (ADR-0094:D33 / KTD16)", () => {
  const stated = (states: string[] | "all") => {
    const rule = law(["DSB-9200:C5"], { where: "mobile" });
    const { state: _s, ...app } = rule.applicability;
    return { ...rule, applicability: { ...app, states } };
  };
  const goodDefaultBadAdvanced = () => [shot(375, 44, { state: "default" }), shot(375, 30, { state: "advanced" })];
  const c5 = (states: string[] | "all", snapshots = goodDefaultBadAdvanced(), extra: Overrides = {}) =>
    byId(terminal(evaluate(input({ claims: [stated(states)], obligations: obligationsFor(["DSB-9200:C5"]), snapshots, requested_viewports: [MOBILE], ...extra }))), "DSB-9200:C5")[0]!;

  test("under a single-state obligation, a rule listing [default, advanced] fails when only the SECOND state violates (violator: first state only)", () => {
    const r = c5(["default", "advanced"]);
    expect(r.state).toBe(InstanceState.Fail);
    expect(Object.keys(observedOf(r)).sort()).toEqual(["advanced:375x812", "default:375x812"]);
  });

  test("`all` reaches every state the binding declares (default and advanced) and fails the same way", () => {
    expect(c5("all").state).toBe(InstanceState.Fail);
  });

  test("negative control: the same rule listing only [default] passes on the same captures", () => {
    expect(c5(["default"]).state).toBe(InstanceState.Pass);
  });

  test("a listed state with no capture (an unrequested subset) leaves the row `unverified` — never a pass on fewer states", () => {
    const r = c5(["default", "advanced"], [shot(375, 44, { state: "default" })], { requested_states: ["default"] });
    expect(r.state).toBe(InstanceState.Unverified);
  });

  test("under a multi-state obligation each cell is judged in its own state only: default passes, advanced fails, and the default cell carries no advanced evidence", () => {
    const multi = { ...obligationsFor(["DSB-9200:C5"]), obligations: [{ ...obligation("DSB-9200:C5"), applicability: { surface: "controls", state: "default,advanced", viewport: ViewportClass.Mobile, consumer: "calibration" } }] };
    const cells = rowsOf(terminal(evaluate(input({ claims: [stated(["default", "advanced"])], obligations: multi, snapshots: goodDefaultBadAdvanced(), requested_viewports: [MOBILE] }))), "DSB-9200:C5");
    const byState = new Map(cells.map((i) => [i.applicability.state, i]));
    expect(byState.get("default")?.state).toBe(InstanceState.Pass);
    expect(byState.get("advanced")?.state).toBe(InstanceState.Fail);
    expect(JSON.stringify(observedOf(byState.get("default")!))).not.toContain("advanced");
  });

  test("an outcome entry takes a rule whose states are exactly its one state; a two-state rule there is `contract-invalid`", () => {
    const healthy = WORKER_OUTCOMES_STATES.healthy;
    const outcomeRow = (states: string[]) => {
      const rules = workerOutcomesClaims().map((r, i) => {
        if (i !== 0) return r;
        const { state: _s, ...app } = r.applicability;
        return { ...r, applicability: { ...app, states } };
      });
      const out = terminal(evaluate({ ...input({ claims: rules, binding: workerOutcomesBinding(), obligations: workerOutcomesObligations(), snapshots: [workerOutcomesSnapshot(healthy)] }), trigger_records: [triggerRecord()] }));
      return out.find((i) => i.source_obligation_id === "WORKER:T5")!;
    };
    const single = terminal(evaluate({ ...input({ claims: workerOutcomesClaims(), binding: workerOutcomesBinding(), obligations: workerOutcomesObligations(), snapshots: [workerOutcomesSnapshot(healthy)] }), trigger_records: [triggerRecord()] })).find((i) => i.source_obligation_id === "WORKER:T5")!;
    expect(outcomeRow([healthy]).state).toBe(single.state);
    const two = outcomeRow([healthy, WORKER_OUTCOMES_STATES.rejection]);
    expect(two.state === InstanceState.Unverified && two.reason).toBe(UnverifiedReason.ContractInvalid);
  });
});

describe("evaluate — text sizes are judged as widths are (ADR-0094:D55 / ADR-0094:D56 / ADR-0094:G8)", () => {
  const bySize = { where: "all", text_size: "by-size" };
  const sized = (snapshots: Snapshot[], extra: Overrides = {}, words: Raw = bySize) =>
    terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words)], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots, requested_viewports: [MOBILE, DESKTOP], ...extra })));
  const atSizes = (defect: { readonly w: number; readonly size: number } | null) =>
    [375, 1280].flatMap((w) => SIZES.map((size) => shot(w, defect !== null && defect.w === w && defect.size === size ? 30 : 44, { size })));

  test("a by-size row is judged at every listed size: a defect only at 375@20 fails the mobile row, naming the size; the desktop row passes", () => {
    const rows = sized(atSizes({ w: 375, size: 20 }));
    const mobile = at_(rows, "DSB-9200:C5", ViewportClass.Mobile);
    expect(mobile.state).toBe(InstanceState.Fail);
    expect(observedKeys(mobile)).toEqual(["375x812", "375x812@20px"]);
    expect(observedOf(mobile)["375x812@20px"]).toEqual({ "rect.height": 30 });
    expect(at_(rows, "DSB-9200:C5", ViewportClass.Desktop).state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D57: a part that holds at every listed size passes under by-size", () => {
    expect(rowsOf(sized(atSizes(null)), "DSB-9200:C5").map((i) => i.state)).toEqual([InstanceState.Pass, InstanceState.Pass]);
  });

  test("ADR-0094:D57: a listed size with no capture leaves a by-size row `unverified` naming it, never a pass at 16", () => {
    const rows = sized([shot(375, 44, { size: 16 }), shot(1280, 44, { size: 16 })]);
    for (const i of rowsOf(rows, "DSB-9200:C5")) {
      expect(i.state).toBe(InstanceState.Unverified);
      expect(JSON.stringify(i.state === InstanceState.Unverified ? i.diagnostics : [])).toMatch(/20/);
    }
  });

  test("an independent-size rule is judged at every size captured in its state (ADR-0094:D55): the 375@20 defect fails it too", () => {
    const words = { where: "all" };
    const rows = terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words)], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots: atSizes({ w: 375, size: 20 }), requested_viewports: [MOBILE, DESKTOP] })));
    expect(at_(rows, "DSB-9200:C5", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
    const atSixteen = terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words)], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots: [shot(375, 44, { size: 16 }), shot(1280, 44, { size: 16 })], requested_viewports: [MOBILE, DESKTOP] })));
    expect(rowsOf(atSixteen, "DSB-9200:C5").map((i) => i.state)).toEqual([InstanceState.Pass, InstanceState.Pass]);
  });

  test("ADR-0094:D54: a size the page could not apply is a collection failure for that size only — the by-size row carries its reason; the 16-only row in the same state is judged", () => {
    const failure = { state_id: "default", reason: UnverifiedReason.CapabilityUnsupported, detail: "text size 20 did not confirm", text_size_px: 20 } as unknown as NonNullable<EvaluateInput["collection_failures"]>[number];
    const snapshots = [shot(375, 44, { size: 16 }), shot(1280, 44, { size: 16 })];
    const bySizeRows = rowsOf(sized(snapshots, { collection_failures: [failure] }), "DSB-9200:C5");
    for (const i of bySizeRows) expect(reasonOf(i)).toBe(UnverifiedReason.CapabilityUnsupported);
    const independentRows = rowsOf(sized(snapshots, { collection_failures: [failure] }, { where: "all" }), "DSB-9200:C5");
    expect(independentRows.map((i) => i.state)).toEqual([InstanceState.Pass, InstanceState.Pass]);
  });

  test("ADR-0094:D56: a 767-wide capture at size 20 is judged by the MOBILE row; a 768-wide one at 20 is not", () => {
    const words = { where: "mobile", text_size: "by-size" };
    const run = (defectAt767: boolean) =>
      at_(terminal(evaluate(input({
        claims: [law(["DSB-9200:C5"], words)], dimensions: { text_sizes: SIZES },
        obligations: listOf(clause("DSB-9200:C5", words)),
        snapshots: [shot(767, 44, { size: 16 }), shot(767, defectAt767 ? 30 : 44, { size: 20 }), shot(768, 30, { size: 20 })],
        requested_viewports: [{ w: 767, h: 812 }],
      }))), "DSB-9200:C5", ViewportClass.Mobile);
    expect(run(true).state).toBe(InstanceState.Fail);
    const clean = run(false);
    expect(clean.state).toBe(InstanceState.Pass);
    expect(observedKeys(clean)).toEqual(["767x812", "767x812@20px"]);
  });

  test("a capture with no recorded size reads as 16 (no earlier collector changed the size)", () => {
    const rows = sized([shot(375, 44), shot(375, 44, { size: 20 }), shot(1280, 44), shot(1280, 44, { size: 20 })]);
    expect(rowsOf(rows, "DSB-9200:C5").map((i) => i.state)).toEqual([InstanceState.Pass, InstanceState.Pass]);
  });
});

// NOTE test_writer (SIS-1816, review finding i-evs1): the D57 controls above all use the default by-layout width.
// An `independent` width needs ONE capture in range — but under `by-size` it needs that one capture at EVERY listed
// size (ADR-0094:D55: "the widths its where and width words ask for, at every listed size"). Plausible violators:
// closing the `any` row on its 16 captures because the width minimum (1) is met; dropping a size-20 collection
// failure's reason for a generic missing one; or over-correcting so `independent` + `by-size` demands every width.
describe("evaluate — an independent-width, by-size row needs every listed size, at one width each (ADR-0094:D55 / ADR-0094:D57)", () => {
  const words = { where: "all", width: "independent", text_size: "by-size" };
  const row = (snapshots: Snapshot[], extra: Overrides = {}, w: Raw = words) => {
    const rows = rowsOf(terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], w)], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", w)), snapshots, requested_viewports: [MOBILE, DESKTOP], ...extra }))), "DSB-9200:C5");
    expect(rows.map((i) => i.applicability.viewport)).toEqual([ViewportClass.Any]);
    return rows[0]!;
  };
  const atSixteen = () => [shot(375, 44, { size: 16 }), shot(1280, 44, { size: 16 })];

  test("ADR-0094:D55 / ADR-0094:D57: size 20 never captured at any width leaves the row `unverified` naming 20 — never a pass on the 16 captures alone", () => {
    const r = row(atSixteen());
    expect(r.state).toBe(InstanceState.Unverified);
    expect(JSON.stringify(r.state === InstanceState.Unverified ? r.diagnostics : [])).toMatch(/(^|\D)20(\D|$)/);
  });

  test("ADR-0094:D54 / ADR-0094:D55: a recorded collection failure at size 20 makes the row `unverified` with THAT failure's reason", () => {
    const failure = { state_id: "default", reason: UnverifiedReason.CapabilityUnsupported, detail: "text size 20 did not confirm", text_size_px: 20 } as unknown as NonNullable<EvaluateInput["collection_failures"]>[number];
    const r = row(atSixteen(), { collection_failures: [failure] });
    expect(r.state).toBe(InstanceState.Unverified);
    expect(reasonOf(r)).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("control (ADR-0094:D55): both sizes captured, each at one width in range, passes — `independent` does not ask for every width", () => {
    expect(row([shot(375, 44, { size: 16 }), shot(375, 44, { size: 20 })]).state).toBe(InstanceState.Pass);
    expect(row([shot(375, 44, { size: 16 }), shot(1280, 44, { size: 20 })]).state).toBe(InstanceState.Pass);
  });

  test("control (ADR-0094:D55): `independent` width + `independent` size with only 16 captured passes — its minimum is one capture", () => {
    expect(row([shot(375, 44, { size: 16 })], {}, { where: "all", width: "independent", text_size: "independent" }).state).toBe(InstanceState.Pass);
  });
});

// NOTE test_writer (SIS-1816, review finding i-irr6): every i-evs1 test above passes `requested_viewports`, so the
// run's own request named the sizes it should have. A direct `evaluate()` call may name none, and the contract may
// list no `widths` — the listed sizes are then ONLY in the contract's `text_sizes`. ADR-0094:D55 still asks for the
// row "at every listed size", and ADR-0094:D57 says a listed size with no capture leaves a by-size row unverified.
// Plausible violators: deriving the needed sizes from what was requested or captured (no request → only 16 is
// "needed", so the 16 captures close the row); applying the size need to snapshot rows but not transition rows.
describe("evaluate — with no requested viewports, an independent-width, by-size row still needs every listed size (ADR-0094:D55 / ADR-0094:D57, i-irr6)", () => {
  const words = { where: "all", width: "independent", text_size: "by-size" };
  const row = (snapshots: Snapshot[], extra: Overrides = {}) => {
    const rows = rowsOf(terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words)], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots, ...extra }))), "DSB-9200:C5");
    expect(rows.map((i) => i.applicability.viewport)).toEqual([ViewportClass.Any]);
    return rows[0]!;
  };
  const atSixteen = () => [shot(375, 44, { size: 16 }), shot(1280, 44, { size: 16 })];
  const names20 = (r: ReturnType<typeof row>) => expect(JSON.stringify(r.state === InstanceState.Unverified ? r.diagnostics : [])).toMatch(/(^|\D)20(\D|$)/);

  test("ADR-0094:D55 / ADR-0094:D57: no requested viewports, no contract widths, captures at 16 only → `unverified` naming 20, never a pass", () => {
    const r = row(atSixteen());
    expect(r.state).toBe(InstanceState.Unverified);
    names20(r);
  });

  test("ADR-0094:D54 / ADR-0094:D55: no requested viewports and a recorded collection failure at size 20 → `unverified` with THAT failure's reason", () => {
    const failure = { state_id: "default", reason: UnverifiedReason.CapabilityUnsupported, detail: "text size 20 did not confirm", text_size_px: 20 } as unknown as NonNullable<EvaluateInput["collection_failures"]>[number];
    const r = row(atSixteen(), { collection_failures: [failure] });
    expect(r.state).toBe(InstanceState.Unverified);
    expect(reasonOf(r)).toBe(UnverifiedReason.CapabilityUnsupported);
  });

  test("control (ADR-0094:D55): no requested viewports, both listed sizes captured → passes", () => {
    expect(row([shot(375, 44, { size: 16 }), shot(375, 44, { size: 20 })]).state).toBe(InstanceState.Pass);
  });

  // The transition-capture form: the same words on a stable-geometry transition rule, judged over before/after pairs.
  const sizedCapture = (size: number) => {
    const c = stableCapture();
    const env = { ...environment({ viewport: MOBILE }), text_size_px: size } as Environment;
    return { ...c, before: { ...c.before, snapshot_id: `b-${size}`, environment: env }, after: { ...c.after, snapshot_id: `a-${size}`, environment: env } };
  };
  const transitionRow = (sizes: readonly number[]) => {
    const base = rowsStableRule();
    const rows = rowsOf(terminal(evaluate(input({
      claims: [law(["DSB-9200:C19"], words, { ...base })], dimensions: { text_sizes: SIZES },
      obligations: listOf(clause("DSB-9200:C19", words)),
      binding: controlsBinding({ subjects: base.subjects.map((s) => ({ semantic_id: s.semantic_id, locator: `#${s.semantic_id}`, expected_cardinality: s.cardinality })) }),
      snapshots: [],
      transitions: sizes.map(sizedCapture),
    }))), "DSB-9200:C19");
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  test("ADR-0094:D55 / ADR-0094:D57: a transition rule, no requested viewports, transition captures at 16 only → `unverified` naming 20", () => {
    const r = transitionRow([16]);
    expect(r.state).toBe(InstanceState.Unverified);
    expect(JSON.stringify(r.state === InstanceState.Unverified ? r.diagnostics : [])).toMatch(/(^|\D)20(\D|$)/);
  });

  test("control (ADR-0094:D55): the same transition rule with captures at 16 and 20 passes", () => {
    expect(transitionRow([16, 20]).state).toBe(InstanceState.Pass);
  });
});

describe("evaluate — counts: what each rule instance was judged over (ADR-0094:D28 / ADR-0094:D61 / KTD12)", () => {
  type Counts = { readonly rule_id: string; readonly states: number; readonly widths: number; readonly text_sizes: number; readonly elements: Readonly<Record<string, number>> };
  const ctx: LedgerContext = { run_id: "run-1", command_or_session: "test", engine_version: "0.1.0", collector_version: "3", profile_version: "1", build_sha: "b".repeat(40), artifact_revision: "r", fixture: { fixture_id: "faithful", content_hash: "1".repeat(64) }, artifact_paths: [] };
  const countsOf = (i: ReturnType<typeof at_>) => (toLedgerRow(i, ctx).evidence as unknown as { readonly counts?: readonly Counts[] }).counts;
  const setBinding = () => controlsBinding({ subjects: controlsBinding().subjects.map((s) => (s.semantic_id === "control" ? { ...s, expected_cardinality: atLeastOne } : s)) });
  const setRule = (words: Raw) => law(["DSB-9200:C5"], words, { ...controlHeightRule({ subjects: [{ semantic_id: "control", cardinality: atLeastOne }] }) });

  test("ADR-0094:D61: a rule judged at three widths reports three widths, one state, one text size and its subject's elements", () => {
    const words = { where: "mobile", width: "by-width" };
    const row = at_(terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words)], dimensions: { widths: WIDTHS }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots: everyWidth(null), requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5", ViewportClass.Mobile);
    expect(countsOf(row)).toEqual([{ rule_id: "control-height-min", states: 1, widths: 3, text_sizes: 1, elements: { control: 1 } }]);
  });

  test("ADR-0094:D61: a rule with a list of two states reports two states", () => {
    const rule = law(["DSB-9200:C5"], { where: "mobile" });
    const { state: _s, ...app } = rule.applicability;
    const row = byId(terminal(evaluate(input({ claims: [{ ...rule, applicability: { ...app, states: ["default", "advanced"] } }], obligations: obligationsFor(["DSB-9200:C5"]), snapshots: [shot(375, 44, { state: "default" }), shot(375, 44, { state: "advanced" })], requested_viewports: [MOBILE] }))), "DSB-9200:C5")[0]!;
    expect(countsOf(row)).toEqual([{ rule_id: "control-height-min", states: 2, widths: 1, text_sizes: 1, elements: { control: 1 } }]);
  });

  test("ADR-0094:D61: elements is the FEWEST a subject resolved in any judged capture, not the sum (3 and 2 → 2)", () => {
    const words = { where: "all", width: "independent" };
    const row = rowsOf(terminal(evaluate(input({ claims: [setRule(words)], binding: setBinding(), obligations: listOf(clause("DSB-9200:C5", words)), snapshots: [shot(375, 44, { n: 3 }), shot(1280, 44, { n: 2 })], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    expect(countsOf(row)?.[0]?.elements).toEqual({ control: 2 });
  });

  test("ADR-0094:D28 / ADR-0094:D61: a set subject with no element in ONE judged capture is `subject-missing` with its count 0, though another capture resolves 3 — never a pass", () => {
    const words = { where: "all", width: "independent" };
    const row = rowsOf(terminal(evaluate(input({ claims: [setRule(words)], binding: setBinding(), obligations: listOf(clause("DSB-9200:C5", words)), snapshots: [shot(375, 44, { n: 3 }), shot(1280, 44, { n: 0 })], requested_viewports: [MOBILE, DESKTOP] }))), "DSB-9200:C5")[0]!;
    expect(reasonOf(row)).toBe(UnverifiedReason.SubjectMissing);
    expect(countsOf(row)?.[0]?.elements).toEqual({ control: 0 });
  });

  test("ADR-0094:PA-11: a zero that comes from a missing capture keeps the collection's reason (readiness-timeout), not subject-missing", () => {
    const row = byId(terminal(evaluate(input({ snapshots: [], requested_viewports: [MOBILE], collection_failures: [{ state_id: "default", reason: UnverifiedReason.ReadinessTimeout, detail: "never still" }] }))), "DSB-9200:C5")[0]!;
    expect(reasonOf(row)).toBe(UnverifiedReason.ReadinessTimeout);
  });

  test("ADR-0094:D61: a subject the rule declares `absent` counts zero as its claim — the row passes and reports 0", () => {
    const rule = controlHeightRule({ rule_id: "indicator-absent", subjects: [{ semantic_id: "control", cardinality: absent }], expected: { measurement: "resolved_count", unit: "count", tolerance: 0, max: 0 } });
    const binding = controlsBinding({ subjects: controlsBinding().subjects.map((s) => (s.semantic_id === "control" ? { ...s, expected_cardinality: absent } : s)) });
    const row = byId(terminal(evaluate(input({ claims: [rule], binding, obligations: obligationsFor(["DSB-9200:C5"]), snapshots: [shot(375, 44, { n: 0 })], requested_viewports: [MOBILE] }))), "DSB-9200:C5")[0]!;
    expect(row.state).toBe(InstanceState.Pass);
    expect(countsOf(row)).toEqual([{ rule_id: "indicator-absent", states: 1, widths: 1, text_sizes: 1, elements: { control: 0 } }]);
  });

  test("ADR-0094:D28: a legacy rule's row carries its counts too (one state, one width, one size)", () => {
    const row = byId(terminal(evaluate(input())), "DSB-9200:C5")[0]!;
    expect(countsOf(row)).toEqual([{ rule_id: "control-height-min", states: 1, widths: 1, text_sizes: 1, elements: { control: 1 } }]);
  });
});

// SIS-1816 (plan-0649 U6) — a count operator's zero is its claim, as `absent`'s is.
// proves ADR-0094:D61 (a judged zero is `subject-missing`, except where zero is the subject's claim) /
//        ADR-0094:D27 (every contract on master evaluates unchanged: mermaid's presence-transition rows
//        `c37-toggle-focus-visible-reached` (one, 0 → 1) and `c44-ordinary-while-failing-edited--lead`
//        (at-least-one, 0 → 0) PASS on master and must keep passing)
// A presence-transition rule's `expected` IS its subject's count before and after the action, so a zero
// it states is the claim the operator judges, never a missing subject.
// Plausible violators: exempting every transition operator (an attribute-transition over a subject that
// resolves nothing would then pass or fail on no element); exempting by cardinality (an at-least-one
// numeric-range rule with a zero capture would pass — the D61 set control above rejects that); skipping
// the operator once a zero is exempt (a count that differs from the claim would pass).
// Reused negative controls (not duplicated here): "T5: One with zero matches in the snapshot → unverified:
// subject-missing" (a non-count operator, cardinality one) and "ADR-0094:D28 / ADR-0094:D61: a set subject
// with no element in ONE judged capture is `subject-missing`" (a non-count operator, at-least-one).
describe("evaluate — a presence-transition's stated zero is its claim, not a missing subject (ADR-0094:D61 / ADR-0094:D27)", () => {
  type Capture = ReturnType<typeof stableCapture>;
  const withControls = (s: Capture["before"], n: number, attrs?: Record<string, string>) => ({
    ...s,
    subjects: s.subjects.map((x) => (x.semantic_id === "control" ? subject("control", Array.from({ length: n }, () => element(attrs === undefined ? {} : { attributes: attrs }))) : x)),
  });
  /** The `advance` transition with `control` resolving `before` elements before it and `after` elements after it. */
  const capture = (before: number, after: number): Capture => {
    const cap = stableCapture();
    return { ...cap, before: withControls(cap.before, before), after: withControls(cap.after, after) };
  };
  const presenceRule = (cardinality: typeof atLeastOne, before_count: number, after_count: number) =>
    rowsStableRule({
      rule_id: "control-presence-across-advance",
      operator: { id: OperatorId.PresenceTransition, version: OperatorVersion.V1 },
      subjects: [{ semantic_id: "control", cardinality }],
      expected: { before_count, after_count },
      capability_required: ObservationCapability.Presence,
    });
  const bindingAt = (cardinality: typeof atLeastOne) => controlsBinding({ subjects: controlsBinding().subjects.map((s) => (s.semantic_id === "control" ? { ...s, expected_cardinality: cardinality } : s)) });
  const ONE = { kind: CardinalityKind.One } as typeof atLeastOne;
  const run = (rule: ReturnType<typeof rowsStableRule>, cardinality: typeof atLeastOne, cap: Capture) =>
    byId(terminal(evaluate(input({ claims: [rule], binding: bindingAt(cardinality), obligations: obligationsFor(["DSB-9200:C19"]), transitions: [cap] }))), "DSB-9200:C19")[0]!;
  const reason = (i: ReturnType<typeof run>) => (i.state === InstanceState.Unverified ? i.reason : i.state);

  test("ADR-0094:D61 / ADR-0094:D27: a `one` subject expected 0 before and 1 after, resolving 0 then 1, PASSES — the before zero is the claim (mermaid c37)", () => {
    const row = run(presenceRule(ONE, 0, 1), ONE, capture(0, 1));
    expect(reason(row)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D61 / ADR-0094:D27: a two-rule row — an `absent` subject and an `at-least-one` subject, each expected 0 → 0 and resolving 0 in both — PASSES (mermaid c44-ordinary-while-failing-edited)", () => {
    // NOTE replica of master's DSB-9200:C44 row: `--caption` (absent, 0/0) then `--lead` (at-least-one, 0/0)
    // on one obligation. The row's merged evidence comes from the first judged rule, so the IT3 guard (zero
    // under a non-absent cardinality) is not what this pins; only that the `--lead` rule's stated zero is
    // its claim. A single-rule at-least-one 0/0 row is deliberately NOT asserted here.
    const [captionId, leadId] = ["mermaid-caption-absent", "mermaid-caption-lead"];
    const rule = (rule_id: string, semantic_id: string, cardinality: typeof atLeastOne) => ({ ...presenceRule(cardinality, 0, 0), rule_id, subjects: [{ semantic_id, cardinality }] });
    const rules = [rule("c44-ordinary-while-failing-edited--caption", captionId, absent), rule("c44-ordinary-while-failing-edited--lead", leadId, atLeastOne)];
    const base = controlsBinding();
    const binding = controlsBinding({
      subjects: [...base.subjects, { semantic_id: captionId, locator: `[data-subject="${captionId}"]`, expected_cardinality: absent }, { semantic_id: leadId, locator: `[data-subject="${leadId}"]`, expected_cardinality: atLeastOne }],
    });
    const empty = (s: Capture["before"]) => ({ ...s, subjects: [...s.subjects, subject(captionId, []), subject(leadId, [])] });
    const cap = stableCapture();
    const row = byId(terminal(evaluate(input({ claims: rules, binding, obligations: obligationsFor(["DSB-9200:C19"]), transitions: [{ ...cap, before: empty(cap.before), after: empty(cap.after) }] }))), "DSB-9200:C19")[0]!;
    expect(reason(row)).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D61: the operator still judges the count — expected 0 → 1, observed 1 → 1, FAILS", () => {
    const row = run(presenceRule(ONE, 0, 1), ONE, capture(1, 1));
    expect(reason(row)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D61: the operator still judges the count — expected 0 → 0, observed 0 → 1, FAILS (an exempt zero does not skip the judgment)", () => {
    const row = run(presenceRule(atLeastOne, 0, 0), atLeastOne, capture(0, 1));
    expect(reason(row)).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D61 negative control: an attribute-transition (not a count claim) whose `one` subject resolves 0 is `subject-missing` — the exemption is the count operator's, not every transition's", () => {
    const rule = rowsStableRule({
      rule_id: "control-state-across-advance",
      operator: { id: OperatorId.AttributeTransition, version: OperatorVersion.V1 },
      subjects: [{ semantic_id: "control", cardinality: ONE }],
      expected: { attribute_name: "data-block-state", attribute_change: "unchanged" },
      capability_required: ObservationCapability.Presence,
    });
    const row = run(rule, ONE, capture(0, 0));
    expect(reason(row)).toBe(UnverifiedReason.SubjectMissing);
  });
});

// ================================================================ SIS-1818: same-as pairs captures
// proves ADR-0094:D73 (an instance judged in a capture of its state is compared with the OTHER state's capture at the
//        same width and text size, from the same run; a missing other capture keeps the reason the engine gives a
//        missing capture) / ADR-0094:D61 (the instance's counts name the states it was judged over) · plan-0651 U5 / KTD10
// Plausible violators: pairing by viewport class (default@767 compared with advanced@375, which match while the real
// pair at 767 differs — the dropped width); pairing with any capture of the other state; a missing other capture read
// as a pass, or as `subject-missing`; counts that name only the rule's own state.
// Negative control: matching captures at every width pass.
describe("evaluate — same-as pairs each capture with the other state's capture at the same width and size (ADR-0094:D73)", () => {
  const sameAsBase = (): ClaimSpec => ({
    ...controlHeightRule(),
    rule_id: "answer-same-as-advanced",
    operator: { id: "same-as", version: OperatorVersion.V1 },
    subjects: [{ semantic_id: "answer", cardinality: { kind: CardinalityKind.One } }],
    expected: { same_as: { state: "advanced" }, coordinate_frame: CoordinateFrame.Viewport, tolerance: 0 },
    capability_required: ObservationCapability.LayoutBox,
  });
  /** A capture of `state` at width `w` (size `size`) whose answer sits at `answerY` with `text`. */
  const sa = (w: number, state: string, answerY = 300, text = "The browser holds the token.", size?: number): Snapshot => {
    const base = shot(w, 44, size === undefined ? { state } : { state, size });
    return {
      ...base,
      subjects: base.subjects.map((s) => (s.semantic_id === "answer" ? subject("answer", [element({ rect: rect(16, answerY, 343, 24), text: { text_content: text, rendered_text: text } })]) : s)),
    };
  };
  const MOBILE_WIDTHS = [320, 375, 767];
  const words = { where: "mobile", width: "by-width" };
  const judge = (snapshots: readonly Snapshot[], extra: Overrides = {}) =>
    at_(terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words, sameAsBase())], dimensions: { widths: WIDTHS }, obligations: listOf(clause("DSB-9200:C5", words)), snapshots: [...snapshots], requested_viewports: [MOBILE], ...extra }))), "DSB-9200:C5", ViewportClass.Mobile);

  test("ADR-0094:D73: matching captures of both states at every mobile width pass (negative control)", () => {
    const row = judge(MOBILE_WIDTHS.flatMap((w) => [sa(w, "default"), sa(w, "advanced")]));
    expect(row.state).toBe(InstanceState.Pass);
  });

  test("ADR-0094:D73: a difference only at 767 fails — 767 is paired with 767, never with another width of its class (the dropped width)", () => {
    const snaps = MOBILE_WIDTHS.flatMap((w) => [sa(w, "default", w === 767 ? 280 : 300), sa(w, "advanced")]);
    expect(judge(snaps).state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D73: a text difference at one width fails the row", () => {
    const snaps = MOBILE_WIDTHS.flatMap((w) => [sa(w, "default"), sa(w, "advanced", 300, w === 320 ? "The browser lost the token." : undefined)]);
    expect(judge(snaps).state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D73: the pair is by text size too — default@375 at 20 px is compared with advanced@375 at 20 px, not at 16 px", () => {
    const sizes = (w: number) => [sa(w, "default"), sa(w, "advanced"), sa(w, "default", 300, undefined, 20), sa(w, "advanced", 320, undefined, 20)];
    const words20 = { where: "mobile", text_size: "by-size" };
    const out = terminal(evaluate(input({ claims: [law(["DSB-9200:C5"], words20, sameAsBase())], dimensions: { text_sizes: SIZES }, obligations: listOf(clause("DSB-9200:C5", words20)), snapshots: sizes(375), requested_viewports: [MOBILE] })));
    expect(at_(out, "DSB-9200:C5", ViewportClass.Mobile).state).toBe(InstanceState.Fail);
  });

  test("ADR-0094:D73, ADR-0094:D61: a missing capture of the other state at one width keeps the collection's reason for that state, never pass or subject-missing", () => {
    const snaps = MOBILE_WIDTHS.flatMap((w) => (w === 767 ? [sa(w, "default")] : [sa(w, "default"), sa(w, "advanced")]));
    const row = judge(snaps, { collection_failures: [{ state_id: "advanced", reason: UnverifiedReason.ReadinessTimeout, detail: "advanced never still at 767" }] });
    expect(reasonOf(row)).toBe(UnverifiedReason.ReadinessTimeout);
  });

  test("ADR-0094:D73: a missing other capture with no recorded failure is unverified, never a pass", () => {
    const snaps = MOBILE_WIDTHS.flatMap((w) => (w === 767 ? [sa(w, "default")] : [sa(w, "default"), sa(w, "advanced")]));
    const row = judge(snaps);
    expect(row.state).toBe(InstanceState.Unverified);
    expect(reasonOf(row)).not.toBe(UnverifiedReason.SubjectMissing);
  });

  test("ADR-0094:D61: the instance's counts name both states it compared", () => {
    type Counts = { readonly states: number; readonly widths: number };
    const ctx: LedgerContext = { run_id: "run-1", command_or_session: "test", engine_version: "0.1.0", collector_version: "3", profile_version: "1", build_sha: "b".repeat(40), artifact_revision: "r", fixture: { fixture_id: "faithful", content_hash: "1".repeat(64) }, artifact_paths: [] };
    const row = judge(MOBILE_WIDTHS.flatMap((w) => [sa(w, "default"), sa(w, "advanced")]));
    const counts = (toLedgerRow(row, ctx).evidence as unknown as { readonly counts?: readonly Counts[] }).counts;
    expect(counts?.[0]).toMatchObject({ states: 2, widths: 3 });
  });
});

test("a valid profile threshold survives an unrelated unknown operator", () => {
  const claims = [controlHeightRule(), answerTextRule({ operator: { id: "unregistered", version: "1" } })];
  for (const height of [44, 43]) {
    const capture = snapshot({ subjects: [subject("control", [element({ rect: rect(16, 16, 64, height) })])] });
    const rows = terminal(evaluate(input({ claims, snapshots: [capture] })));
    const control = byId(rows, "DSB-9200:C5")[0]!;
    expect(control.state).toBe(height === 44 ? InstanceState.Pass : InstanceState.Fail);
    if (control.state === InstanceState.Pass || control.state === InstanceState.Fail) expect(control.evidence.expected).toEqual({ min: 44 });
    const rejected = byId(rows, "DSB-9200:C18")[0]!;
    expect(rejected.state === InstanceState.Unverified && rejected.reason).toBe(UnverifiedReason.UnknownOperator);
  }
});

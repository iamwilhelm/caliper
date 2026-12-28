// proves ADR-0094:D5 (record fields) / ADR-0094:D6 (translate into SIS-1332's ledger; its SIS-1344-transport half is retired) — both amended by ADR-0092:D1
//        SIS-1340:AC2 (record observation/result/limits/source/fixture/build/state/viewport) / SIS-1346:AC3
//        R26 / R28 / R31 / R38 / I1 (compareSemanticRows) / I9 / I12 / KTD14
// Plausible violators: `limitations: ""` on passes; a row object that can be edited after emission;
// a semantic comparison that includes run_id/instance_id (never identical) or excludes `observed`
// (always identical); a fail row that omits the manifest or the viewport so the reader must open the engine.
import { describe, expect, test } from "bun:test";
import { EvidenceClass, EvidenceState, FailureTag, InstanceState, Integration, OutcomeClass, UnverifiedReason, VerifierKind, ViewportClass } from "../enums";
import { toEvaluating, toCollecting, toFail, toPass, toUnverified, toValidating, createPending } from "../evaluate/instance";
import { resolveExpected } from "../profile/profile-resolve";
import { RowStatus } from "../schema/ledger-row-schema";
import { CALIBRATION_CONSUMER, controlHeightRule, SAMPLE_REV, manifestRef, one, profileV1, snapshot } from "../test-support";
import { compareSemanticRows, toLedgerRow } from "./ledger-translate";
import type { LedgerContext } from "./ledger-translate";
import { ruleSha256Of } from "../evaluate/instance";
import type { ResolvedRule } from "../profile/profile-resolve";

const ctx = (): LedgerContext => ({
  run_id: "run-1",
  command_or_session: "caliper run --contract … --obligations …",
  engine_version: "0.1.0",
  collector_version: "1",
  profile_version: "1",
  build_sha: manifestRef().build_sha,
  artifact_revision: "1",
  fixture: { fixture_id: "faithful", content_hash: manifestRef().fixture_hash },
  artifact_paths: [],
});

function evaluating() {
  const r = resolveExpected(controlHeightRule(), profileV1());
  if (!r.ok) throw new Error("fixture rule must resolve");
  const p = createPending({
    run_id: "run-1",
    source_obligation_id: "DSB-9200:C5",
    source_revision: SAMPLE_REV,
    complete_meaning: "control ≥ 44 css-px on rendered bounds at mobile",
    verifier_kind: VerifierKind.Measure,
    applicability: { surface: "controls", state: "default", viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER },
  });
  return toEvaluating(toCollecting(toValidating(p), { rule: r.value }), { snapshot_refs: [snapshot().snapshot_id] });
}
const evidence = (observed: unknown) => ({
  manifest_ref: manifestRef(),
  evidence_state: EvidenceState.Current,
  snapshot_refs: [snapshot().snapshot_id],
  expected: { min: 44 },
  observed,
  unit: "css-px",
  tolerance: 0,
  resolved_count: 1,
  cardinality: one,
});

function passRow() {
  const p = toPass(evaluating(), evidence({ "rect.height": 44 }));
  if (!p.ok) throw new Error("fixture pass must construct");
  return toLedgerRow(p.value, ctx());
}
const failRow = () => toLedgerRow(toFail(evaluating(), evidence({ "rect.height": 22 })), ctx());
const unverifiedRow = () => toLedgerRow(toUnverified(evaluating(), UnverifiedReason.SubjectMissing, [{ code: "resolve", message: "0 matches for control" }]), ctx());

describe("ledger-translate — §5(d) row content (R28)", () => {
  test("a pass row carries source identity, applicability, artifact, fixture, verifier, evidence, rationale, limitations, engine identity", () => {
    const row = passRow();
    expect(row.contract).toEqual({ source_obligation_id: "DSB-9200:C5", source_revision: SAMPLE_REV, complete_meaning: "control ≥ 44 css-px on rendered bounds at mobile" });
    expect(row.applicability).toEqual({ surface: "controls", state: "default", viewport: ViewportClass.Mobile, consumer: CALIBRATION_CONSUMER });
    expect(row.status).toBe(RowStatus.Pass);
    expect(row.artifact).toEqual({ build_sha: manifestRef().build_sha, artifact_revision: "1", manifest_ref: manifestRef().manifest_id });
    expect(row.fixture).toEqual({ fixture_id: "faithful", content_hash: manifestRef().fixture_hash });
    expect(row.verifier).toMatchObject({ kind: VerifierKind.Measure, rule_id: "control-height-min", operator: { id: "numeric-range", version: "1" } });
    expect(row.evidence).toMatchObject({ run_id: "run-1", snapshot_refs: [snapshot().snapshot_id], expected: { min: 44 }, observed: { "rect.height": 44 }, unit: "css-px", tolerance: 0 });
    expect(row.rationale).toMatch(/\S/);
    expect(row.limitations).toMatch(/\S/);
    expect(row.engine).toMatchObject({ engine_version: "0.1.0", collector_version: "1", profile_version: "1", evidence_state: EvidenceState.Current });
    expect(row.engine.instance_id).toMatch(/^[0-9a-f]{64}$/);
  });

  test("I12: limitations is populated on pass, fail, AND unverified rows", () => {
    for (const row of [passRow(), failRow(), unverifiedRow()]) expect(row.limitations.trim().length).toBeGreaterThan(0);
  });

  test("R31: a fail row is self-sufficient — source rule, expected, observed, subject/state/viewport, manifest, all present", () => {
    const row = failRow();
    expect(row.status).toBe(RowStatus.Fail);
    expect(row.verifier.rule_id).toBe("control-height-min");
    expect(row.evidence.expected).toEqual({ min: 44 });
    expect(row.evidence.observed).toEqual({ "rect.height": 22 });
    expect(row.applicability.state).toBe("default");
    expect(row.applicability.viewport).toBe(ViewportClass.Mobile);
    expect(row.artifact.manifest_ref).toBe(manifestRef().manifest_id);
    expect(row.rationale).toMatch(/22/);
    expect(row.rationale).toMatch(/44/);
  });

  test("an unverified row carries the typed reason and its diagnostics in the rationale", () => {
    const row = unverifiedRow();
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.SubjectMissing);
    expect(row.rationale).toContain("0 matches for control");
  });

  test("a stale-evidence instance is translated with evidence_state stale and status never pass", () => {
    const stale = toUnverified(evaluating(), UnverifiedReason.StaleArtifact, [{ code: "freshness", message: "SIS-1344: stale" }]);
    const row = toLedgerRow({ ...stale, evidence_state: EvidenceState.Stale }, ctx());
    expect(row.engine.evidence_state).toBe(EvidenceState.Stale);
    expect(row.status).toBe(RowStatus.Unverified);
  });
});

describe("ledger-translate — immutability (R26 / I6)", () => {
  test("an emitted row is frozen; assigning to status throws and leaves the row unchanged", () => {
    const row = failRow();
    expect(Object.isFrozen(row)).toBe(true);
    expect(() => {
      (row as { status: RowStatus }).status = RowStatus.Pass;
    }).toThrow();
    expect(row.status).toBe(RowStatus.Fail);
    expect(Object.isFrozen(row.evidence)).toBe(true);
  });

  test("translating the same instance twice yields equal, distinct rows (no shared mutable state)", () => {
    const a = failRow();
    const b = failRow();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});

describe("ledger-translate — compareSemanticRows (I1 / KTD14)", () => {
  test("rows differing only in run_id, instance_id, command_or_session, artifact_paths are semantically identical", () => {
    const a = passRow();
    const b = toLedgerRow(
      (() => {
        const p = toPass(evaluating(), evidence({ "rect.height": 44 }));
        if (!p.ok) throw new Error("x");
        return p.value;
      })(),
      { ...ctx(), run_id: "run-2", command_or_session: "other", artifact_paths: ["runs/2/report.md"] },
    );
    const cmp = compareSemanticRows(a, b);
    expect(cmp.identical).toBe(true);
    expect(cmp.differences).toEqual([]);
  });

  test("rows differing in observed value are NOT identical and the difference names the path", () => {
    const cmp = compareSemanticRows(passRow(), failRow());
    expect(cmp.identical).toBe(false);
    expect(cmp.differences.join("\n")).toMatch(/observed|status/);
  });

  test("rows differing in evidence_state are not identical (a stale rerun is a finding, not noise)", () => {
    const a = passRow();
    const b = { ...a, engine: { ...a.engine, evidence_state: EvidenceState.Stale } };
    expect(compareSemanticRows(a, b).identical).toBe(false);
  });

  test("InstanceState and RowStatus agree on the three dispositions so translation is a projection, not a re-decision", () => {
    expect([InstanceState.Pass, InstanceState.Fail, InstanceState.Unverified]).toEqual([RowStatus.Pass, RowStatus.Fail, RowStatus.Unverified]);
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC5 (R23: class, trigger record ref, control linkage, failure tag, integration reach the row)
//        ADR-0094:D6 (amended by ADR-0092:D1) / R9 (the record is referenced BY RUN identity) / R27 / R37 / I1 (compareSemanticRows) / KTD4
// The instance carries `<state_id>:<trigger_id>` (run-agnostic, so run-id invariance holds); the ROW carries
// `<run_id>/<state_id>/<trigger_id>`; that path joins IDENTITY_PATHS so `repeat` does not report every fault
// row as differing (FM-5). The literals are the enum values (enums.test); the imports stay link-clean.
// Plausible violators: `trigger_record_ref` compared semantically (every repeat differs); `outcome` dropped
// at translation so the consumer cannot tell a fault row from a healthy one (R37).
describe("ledger-translate — outcome projection (R23 / R9 / R27 / R37)", () => {
  const outcomeCtx = (run_id = "run-1"): LedgerContext => ({ ...ctx(), run_id, integration: Integration.Unverified });

  test("an induced-fault pass instance projects outcome_class, a run-id-prefixed trigger_record_ref, the control ref and integration", () => {
    const p = toPass(evaluating(), evidence({ "rect.height": 44 }), { outcome: { outcome_class: OutcomeClass.InducedFault, trigger_record_ref: "induced-layout-rejection:reject", healthy_control_ref: "WORKER:T5" } });
    if (!p.ok) throw new Error("fixture pass must construct");
    const row = toLedgerRow(p.value, outcomeCtx());
    expect(row.outcome).toEqual({ outcome_class: OutcomeClass.InducedFault, trigger_record_ref: "run-1/induced-layout-rejection/reject", healthy_control_ref: "WORKER:T5", integration: Integration.Unverified });
  });

  test("a healthy fail instance tagged ambient projects failure_tag: ambient and no trigger record ref", () => {
    const row = toLedgerRow(toFail(evaluating(), evidence({ "rect.height": 22 }), { outcome: { outcome_class: OutcomeClass.Healthy, failure_tag: FailureTag.Ambient } }), outcomeCtx());
    expect(row.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(row.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(row.outcome?.trigger_record_ref).toBeUndefined();
    expect(row.status).toBe(RowStatus.Fail);
  });

  test("an instance without an outcome annotation projects a row WITHOUT an outcome key (R37: the kind is distinguishable by presence of the block)", () => {
    expect("outcome" in failRow()).toBe(false);
    expect("outcome" in passRow()).toBe(false);
  });

  test("the projected row's outcome block is frozen with the row", () => {
    const row = toLedgerRow(toFail(evaluating(), evidence({ "rect.height": 22 }), { outcome: { outcome_class: OutcomeClass.Healthy, failure_tag: FailureTag.Ambient } }), outcomeCtx());
    expect(row.outcome).toBeDefined();
    expect(Object.isFrozen(row.outcome)).toBe(true);
  });
});

describe("ledger-translate — compareSemanticRows treats outcome.trigger_record_ref as identity (FM-5 / I1)", () => {
  const withOutcome = (row: ReturnType<typeof passRow>, outcome: Record<string, unknown>) => ({ ...row, outcome }) as never as ReturnType<typeof passRow>;

  test("two fault rows differing ONLY in the run prefix of trigger_record_ref are semantically identical", () => {
    const a = withOutcome(passRow(), { outcome_class: "induced-fault", trigger_record_ref: "run-1/induced-layout-rejection/reject", healthy_control_ref: "WORKER:T5", integration: "unverified" });
    const b = withOutcome(passRow(), { outcome_class: "induced-fault", trigger_record_ref: "run-2/induced-layout-rejection/reject", healthy_control_ref: "WORKER:T5", integration: "unverified" });
    const cmp = compareSemanticRows(a, b);
    expect(cmp.identical).toBe(true);
    expect(cmp.differences).toEqual([]);
  });

  // Regression: review TR-0159 F-1 — the fixture server binds an ephemeral port, so the served asset's absolute URL
  // differs on every run; `repeat` reported the flagship healthy row non-identical on that alone. The asset's
  // identity is its asset_id + sha256 + status, which stay compared.
  test("two healthy rows whose served_asset differs ONLY in the URL's host:port are semantically identical (the hash and status still count)", () => {
    const withAsset = (row: ReturnType<typeof passRow>, url: string) => ({ ...row, evidence: { ...row.evidence, served_asset: { asset_id: "layout-worker", url, delivery: "response", status: 200, sha256: "ab".repeat(32), size: 10, worker_started: true } } }) as never as ReturnType<typeof passRow>;
    const same = compareSemanticRows(withAsset(passRow(), "http://127.0.0.1:49782/layout-worker.js"), withAsset(passRow(), "http://127.0.0.1:50995/layout-worker.js"));
    expect(same.identical).toBe(true);
    const differentHash = withAsset(passRow(), "http://127.0.0.1:49782/layout-worker.js");
    const other = { ...differentHash, evidence: { ...differentHash.evidence, served_asset: { ...(differentHash.evidence as { served_asset: object }).served_asset, sha256: "cd".repeat(32) } } } as never as ReturnType<typeof passRow>;
    expect(compareSemanticRows(differentHash, other).identical).toBe(false);
  });

  test("two rows differing in outcome_class are NOT identical (a class change is a finding, never noise)", () => {
    const a = withOutcome(passRow(), { outcome_class: "healthy", integration: "unverified" });
    const b = withOutcome(passRow(), { outcome_class: "induced-fault", integration: "unverified" });
    const cmp = compareSemanticRows(a, b);
    expect(cmp.identical).toBe(false);
    expect(cmp.differences.join("\n")).toMatch(/outcome_class/);
  });

  test("two fail rows differing in failure_tag (ambient vs rule-violation) are NOT identical", () => {
    const a = withOutcome(failRow(), { outcome_class: "healthy", failure_tag: "ambient", integration: "unverified" });
    const b = withOutcome(failRow(), { outcome_class: "healthy", failure_tag: "rule-violation", integration: "unverified" });
    expect(compareSemanticRows(a, b).identical).toBe(false);
  });
});

describe("ledger-translate — the rule-granular reuse key (SIS-1324)", () => {
  test("an unverified row stamped by the engine carries rule_sha256 in its verifier block", () => {
    // toUnverified stamps the hash over what the verdict read (contract block; no rule attached here)
    const row = unverifiedRow();
    expect(row.verifier.rule_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the stamp covers the contract block and the rules: changing either changes the hash", () => {
    const v = { source_obligation_id: "DSB-9200:C5", source_revision: "r1", complete_meaning: "control ≥ 44 css-px" };
    const rule = { rule_id: "control-height-min", operator: { id: "numeric-range", version: "1" } } as unknown as ResolvedRule;
    const base = ruleSha256Of(v, [rule]);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    // a reworded clause is a different assertion
    expect(ruleSha256Of({ ...v, complete_meaning: "a different clause wording" }, [rule])).not.toBe(base);
    // a tightened threshold is a different assertion, even under the same clause text
    const tightened = { ...rule, expected: { min: 48 } } as unknown as ResolvedRule;
    expect(ruleSha256Of(v, [tightened])).not.toBe(base);
    // no rules (routed rows) hash the clause alone
    expect(ruleSha256Of(v, [])).not.toBe(base);
  });
});

// ------------------------------------------------------------------ SIS-1769
// proves ADR-0094:D10 (the closing evidence records the delivered record and each element's drawn-mark count, in
//        element order, on the row) / ADR-0094:D13 (the record's resource type reaches the row) / plan-0624 U4 / KTD2
// Plausible violators: a translation that keeps served_asset but drops the counts; one that sorts or sums them;
// one that invents an empty count list on rows that never closed on a module.
describe("ledger-translate — module-script closing evidence projection (ADR-0094:D10 / KTD2)", () => {
  const outcomeCtx = (): LedgerContext => ({ ...ctx(), integration: Integration.Unverified });
  const moduleRecord = { asset_id: "figure-module", url: "http://127.0.0.1:4321/figure-module.js", delivery: "response", status: 200, sha256: "3d".repeat(32), size: 2048, worker_started: false, resource_type: "script" } as never;

  test("a healthy pass carrying the module record and per-element counts projects both onto row.evidence, counts in element order", () => {
    const p = toPass(evaluating(), evidence({ "rect.height": 44 }), { outcome: { outcome_class: OutcomeClass.Healthy }, outcome_evidence: { evidence_class: EvidenceClass.Closing, served_asset: moduleRecord, drawn_marks: [3, 2] } });
    if (!p.ok) throw new Error("fixture pass must construct");
    const row = toLedgerRow(p.value, outcomeCtx());
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.served_asset).toMatchObject({ asset_id: "figure-module", resource_type: "script" });
    expect((row.evidence as { drawn_marks?: unknown }).drawn_marks).toEqual([3, 2]);
  });

  test("a Worker closing pass (no counts) projects no drawn_marks key — absence is not an empty list", () => {
    const worker = { asset_id: "layout-worker", url: "http://127.0.0.1:4321/layout-worker.js", delivery: "response", status: 200, sha256: "d2".repeat(32), size: 1024, worker_started: true } as never;
    const p = toPass(evaluating(), evidence({ "rect.height": 44 }), { outcome: { outcome_class: OutcomeClass.Healthy }, outcome_evidence: { evidence_class: EvidenceClass.Closing, served_asset: worker } });
    if (!p.ok) throw new Error("fixture pass must construct");
    const row = toLedgerRow(p.value, outcomeCtx());
    expect(row.evidence.served_asset?.worker_started).toBe(true);
    expect("drawn_marks" in row.evidence).toBe(false);
  });
});

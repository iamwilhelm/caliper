import { prepareFixture } from "../test-binding";
// proves ADR-0094:D5 (no aggregate override; blocking diagnostic on malformed input) / ADR-0094:D6 (integration unverified) — both amended by ADR-0092:D1
//        R1 (clock at the edge) / R29 / R30 / S16 / T13 / IT13 / I5 / AC23 / KTD7
// Plausible violators: a `RunResult` with `pass_rate`/`score`; a blocked run that still carries rows;
// a builder that reads Date.now(); `integration: integrated` on a dev manifest.
import { describe, expect, test } from "bun:test";
import { DiagnosticSeverity, Integration } from "../enums";
import { RowStatus } from "../schema/ledger-row-schema";
import { controlsBinding, SAMPLE_REV, programFor, ENVELOPE_V1, environment, manifestRef, obligationsFor, profileV1, snapshot, triggerRecord, workerOutcomesBinding, workerOutcomesClaims, workerOutcomesObligations, workerOutcomesSnapshot } from "../test-support";
import { decodeRunResult } from "../schema/run-result-schema";
import type { RunResult } from "../schema/run-result-schema";
import { evaluate } from "./evaluate";
import { buildRunResult } from "./run-result";
import type { RunResultInput } from "./run-result";

const STARTED = "2026-09-12T10:00:00.000Z";

const heightDvl = `@dvl 2;
@contract calibration-controls 1 {
  source: DSB-9200 ${SAMPLE_REV};
  profile: test-profile 1;
}
@state default {
  viewport: mobile;
  @rule control-height-min C5 { control { height: >= $touch-target-min-mobile; } }
}
`;

function evaluated(): RunResultInput {
  const prepared = prepareFixture({
    dvl: heightDvl + `@state default {
  viewport: mobile;
  @rule answer-region-text C18 { answer { text: "The browser holds the token."; } }
}
`,
    profile: profileV1(),
    binding: controlsBinding(),
    obligations: obligationsFor(["DSB-9200:C5", "DSB-9200:C18"]),
  });
  if (!prepared.ok) throw new Error(prepared.error.message);
  const out = evaluate({
    run_id: "run-1",
    engine_version: "0.1.0",
    ...prepared.value,
    snapshots: [snapshot()],
    transitions: [],
  });
  if (!out.ok) throw new Error("fixture evaluation must not block");
  return {
    kind: "evaluated",
    run_id: "run-1",
    started_at: STARTED,
    inputs: {
      contract_ids: [{ contract_id: "calibration-controls", contract_version: "1" }],
      profile_version: "1",
      binding_ids: ["calibration-controls-binding"],
      obligation_list_ref: obligationsFor([]).ledger_ref,
      manifest_refs: [manifestRef()],
    },
    environment: environment(),
    capability_envelope: ENVELOPE_V1,
    obligations: obligationsFor(["DSB-9200:C5", "DSB-9200:C18"]),
    instances: out.value.instances,
    diagnostics: out.value.diagnostics,
    costs: { wall_ms_by_phase: { validate: 1, collect: 900, evaluate: 2 }, captures: 1, browser_ms: 900, evaluations: 2 },
    engine_version: "0.1.0",
    collector_version: "1",
    command_or_session: "caliper run …",
  };
}

function blocked(): RunResultInput {
  const prepared = prepareFixture({ dvl: "@dvl 9;", profile: profileV1(), binding: controlsBinding(), obligations: obligationsFor(["DSB-9200:C5"]) });
  if (prepared.ok) throw new Error("fixture must block");
  return {
    kind: "blocked",
    run_id: "run-b",
    started_at: STARTED,
    inputs: { contract_ids: [], profile_version: "1", binding_ids: [], obligation_list_ref: obligationsFor([]).ledger_ref, manifest_refs: [] },
    obligations: obligationsFor(["DSB-9200:C5"]),
    diagnostic: prepared.error,
    costs: { wall_ms_by_phase: { validate: 1 }, captures: 0, browser_ms: 0, evaluations: 0 },
    engine_version: "0.1.0",
    collector_version: "1",
    command_or_session: "caliper run …",
  };
}

describe("run-result — S16 blocked run (T13 / IT13 / AC23 / R30)", () => {
  test("prepareRun on an unreadable contract yields a BLOCKING diagnostic whose type has no rows field", () => {
    const prepared = prepareFixture({ dvl: "not DVL", profile: profileV1(), binding: controlsBinding(), obligations: obligationsFor(["DSB-9200:C5"]) });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error).toMatchObject({ severity: DiagnosticSeverity.Blocking, code: "contract-unreadable" });
    expect("rows" in prepared.error).toBe(false);
  });

  test("an unknown DVL version is contract-unreadable too", () => {
    const prepared = prepareFixture({ dvl: "@dvl 9;", profile: profileV1(), binding: controlsBinding(), obligations: obligationsFor(["DSB-9200:C5"]) });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.severity).toBe(DiagnosticSeverity.Blocking);
  });

  test("an unreadable obligation list blocks with its own code (the ledger, not the contract)", () => {
    const prepared = prepareFixture({ dvl: heightDvl, profile: profileV1(), binding: controlsBinding(), obligations: { schema_version: "1" } });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error).toMatchObject({ severity: DiagnosticSeverity.Blocking, code: "obligations-unreadable" });
  });

  test("the blocked run result has rows = [], a blocking diagnostic, integration unverified, and reconciliation naming every obligation as missing", () => {
    const r = buildRunResult(blocked());
    expect(r.rows).toEqual([]);
    expect(r.run_diagnostics.some((d) => d.severity === DiagnosticSeverity.Blocking)).toBe(true);
    expect(r.integration).toBe(Integration.Unverified);
    expect(r.reconciliation).toEqual({ obligations_in: 1, rows_out: 0, missing: ["DSB-9200:C5"], unlisted: [] });
  });

  test("the faithful inputs prepare without a blocking diagnostic (negative control)", () => {
    expect(prepareFixture({ dvl: heightDvl, profile: profileV1(), binding: controlsBinding(), obligations: obligationsFor(["DSB-9200:C5"]) }).ok).toBe(true);
  });
});

describe("run-result — evaluated run (§5 g)", () => {
  test("rows_out equals rows.length, missing = [], and every row is in the ledger shape", () => {
    const r = buildRunResult(evaluated());
    expect(r.rows).toHaveLength(2);
    expect(r.reconciliation).toEqual({ obligations_in: 2, rows_out: 2, missing: [], unlisted: [] });
    expect(r.rows.every((row) => row.limitations.length > 0)).toBe(true);
  });

  test("started_at and run_id are parameters: the builder reads no clock (same input → identical output twice)", () => {
    expect(buildRunResult(evaluated())).toEqual(buildRunResult(evaluated()));
    expect(buildRunResult(evaluated()).started_at).toBe(STARTED);
  });

  test("the decoded run result round-trips through the schema", () => {
    const r = buildRunResult(evaluated());
    const decoded = decodeRunResult(JSON.parse(JSON.stringify(r)));
    expect(decoded.ok).toBe(true);
  });
});

describe("run-result — I5: no scalar summarizes the rows", () => {
  test("type level: pass_rate / score / summary are not assignable to RunResult", () => {
    const r = buildRunResult(evaluated());
    // @ts-expect-error no aggregate scalar field (I5 / R29)
    const withRate: RunResult = { ...r, pass_rate: 1 };
    // @ts-expect-error no aggregate scalar field (I5 / R29)
    const withScore: RunResult = { ...r, score: 100 };
    // @ts-expect-error no aggregate scalar field (I5 / R29)
    const withSummary: RunResult = { ...r, summary: { passed: 2, failed: 0 } };
    expect([withRate, withScore, withSummary].length).toBe(3);
  });

  test("runtime: no key anywhere in the serialized run result matches score|percent|summary|total_pass|pass_rate|pass_count", () => {
    const keys: string[] = [];
    JSON.parse(JSON.stringify(buildRunResult(evaluated())), (k, v) => {
      keys.push(k);
      return v;
    });
    expect(keys.filter((k) => /score|percent|summary|total_pass|pass_rate|pass_count|passed|failed_count/i.test(k))).toEqual([]);
  });

  test("the schema rejects a run result carrying pass_rate", () => {
    const r = JSON.parse(JSON.stringify(buildRunResult(evaluated())));
    expect(decodeRunResult({ ...r, pass_rate: 1 }).ok).toBe(false);
  });

  test("a run with one unverified row is not summarized away: the row is present and there is no 'ok' flag", () => {
    const base = evaluated();
    const withMissing = { ...base, obligations: obligationsFor(["DSB-9200:C5", "DSB-9200:C18", "DSB-9200:C2"]) };
    const r = buildRunResult(withMissing);
    expect(r.reconciliation.missing).toEqual(["DSB-9200:C2"]);
    expect("ok" in r).toBe(false);
    expect(r.rows.some((row) => row.status !== RowStatus.Pass)).toBe(false); // rows themselves unchanged; the gap is in reconciliation
  });
});

// ------------------------------------------------------------------ SIS-1341
// proves SIS-1341:AC5 (R23 rows carry the class) / ADR-0094:C-legacy-5 (I8: no rollup anywhere). The R27 row
// (outcome.integration reads unverified when no freshness decision was supplied) was deleted with the retired
// SIS-1344 freshness input (ADR-0092:D1).
//        R9 (trigger application records are run outputs) / R25 (dependency_declaration_ref) / KTD1 / KTD6
// The run result gains `trigger_records` and `dependency_declaration_ref` — both NAMES of things, neither a
// verdict — and the I5 key-name guard is extended over a run that carries outcome rows and trigger records.
// Plausible violators: a run result that summarizes the outcome matrix (`healthy_ok`, `matrix_pass`); a
// builder that drops `trigger_records` on the floor so the rows' trigger refs dangle.
function outcomeEvaluated(): RunResultInput {
  const trigger_records = [triggerRecord()];
  const context = { binding: workerOutcomesBinding(), obligations: workerOutcomesObligations() };
  const out = evaluate({
    run_id: "run-o",
    engine_version: "0.1.0",
    ...context,
    program: programFor(workerOutcomesClaims(), context),
    snapshots: [workerOutcomesSnapshot("induced-layout-rejection")],
    transitions: [],
    trigger_records,
  });
  if (!out.ok) throw new Error("outcome fixture evaluation must not block");
  const base = evaluated();
  if (base.kind !== "evaluated") throw new Error("fixture must be an evaluated run");
  return {
    kind: "evaluated",
    run_id: "run-o",
    started_at: base.started_at,
    inputs: { ...base.inputs, contract_ids: [{ contract_id: "worker-outcomes", contract_version: "1" }], binding_ids: ["worker-outcomes-binding"] },
    environment: base.environment,
    capability_envelope: base.capability_envelope,
    obligations: workerOutcomesObligations(),
    instances: out.value.instances,
    diagnostics: out.value.diagnostics,
    costs: base.costs,
    engine_version: base.engine_version,
    collector_version: base.collector_version,
    command_or_session: base.command_or_session,
    trigger_records,
    dependency_declaration_ref: "dep-run-o",
  };
}

describe("run-result — outcome rows, trigger records and the dependency declaration ref (R9 / R23 / R25 / I8)", () => {
  test("trigger_records pass through verbatim and dependency_declaration_ref names the run's declaration", () => {
    const r = buildRunResult(outcomeEvaluated());
    expect(r.trigger_records).toEqual([triggerRecord()]);
    expect(r.dependency_declaration_ref).toBe("dep-run-o");
    expect(decodeRunResult(JSON.parse(JSON.stringify(r))).ok).toBe(true);
  });

  test("a run without trigger records or a declaration decodes as before (both fields are optional)", () => {
    const r = buildRunResult(evaluated());
    expect(r.trigger_records ?? []).toEqual([]);
    expect(decodeRunResult(JSON.parse(JSON.stringify(r))).ok).toBe(true);
  });

  test("I8: no key anywhere in a serialized run result carrying outcome rows and trigger records matches the rollup guard", () => {
    const keys: string[] = [];
    JSON.parse(JSON.stringify(buildRunResult(outcomeEvaluated())), (k, v) => {
      keys.push(k);
      return v;
    });
    expect(keys.filter((k) => /score|percent|summary|total_pass|pass_rate|pass_count|passed|failed_count|^ready$|conformant|healthy_ok/i.test(k))).toEqual([]);
  });

  test("the schema rejects a run result carrying an `outcome_summary` or `matrix_pass` field", () => {
    const r = JSON.parse(JSON.stringify(buildRunResult(outcomeEvaluated())));
    expect(decodeRunResult({ ...r, outcome_summary: { healthy: "pass" } }).ok).toBe(false);
    expect(decodeRunResult({ ...r, matrix_pass: true }).ok).toBe(false);
  });
});

import { withBinding } from "../core/test-binding";
// proves SIS-1341:AC2 (R9 trigger records; R11 the report names the induced fault) / SIS-1341:AC3 (R17 closing evidence on a real run)
//        SIS-1341:AC4 (R22 document pattern refused) / SIS-1341:AC5 (R25 dependencies.json; R35 reruns append) / ADR-0094:D5 / ADR-0094:D6 (both amended by ADR-0092:D1)
//        ADR-0094:C-legacy-4 (unrecorded triggers terminate typed-unverified) / ADR-0094:C-legacy-5 (I8) / S3 S4 S5 S11 / T4–T7 / T19 / IT5 / IT14 / I5 / I9
//        AC2 / AC3 / AC5 (CLI half: blocked) / AC7 / AC10 (document-pattern half) / AC11 / AC13 / KTD6 / KTD7
// The run is STATE-BEARING at the CLI: observer → setup (with fault steps) → awaited confirmation → snapshot →
// trigger records → evaluate → rows + dependencies.json. Each test runs the real CLI `main` (in process,
// src/cli/test-cli.ts) against the worker-outcomes fixture family (served by the CLI's own `--fixture` path) and reads the files.
// Plausible violators: a CLI that labels `applied: true` because the route was installed (the missing-asset
// fault run never invokes the route → `trigger-unrecorded`); `detectStates` observed once (the faithful healthy
// state needs the Worker to lay out first); a healthy row closed on a 200 with the wrong hash (AC7 variant).
//
// NOTE re-targeted under CRPS-0423 (ADR-0092:D1 / ADR-0092:C4 / KTD4, test_writer): a run now writes ONE file —
// `design-verify.json` — beside `screenshot-<state>-<class>.png`. `run-result.json`, `rows.json`, `report.md`
// and `dependencies.json` no longer exist; what `dependencies.json` proved (the served Worker hash bound to
// the run) is read from the summary's `environment.served_assets` and each row's closing evidence, and what
// the report's Class / Tag columns showed is read from `rows[].outcome`. "Reruns append / exit 4" is retired:
// the out dir is overwritten by the next run. Every SIS-1341 semantic assertion is unchanged.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fixtureHash } from "../../fixtures/index";
import { LAYOUT_WORKER_SHA256 } from "../../fixtures/worker-outcomes";
import { DiagnosticSeverity, EvidenceClass, FailureTag, OutcomeClass, UnverifiedReason, VerifierKind } from "../core/enums";
import { RowStatus } from "../core/schema/ledger-row-schema";
import type { LedgerRow } from "../core/schema/ledger-row-schema";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import {
  controlsBinding,
  controlsObligations,
  D2_FAULT_ID,
  D2_HEALTHY_ID,
  D2_INVALID_ID,
  D2_TIMEOUT_ID,
  faultStep,
  faultTrigger,
  INDUCED_MESSAGE,
  LAYOUT_TIMEOUT_MESSAGE,
  outcomeObligation,
  profileV1,
  stallTrigger,
  SUPPORTING_FAMILIES,
  WORKER_OUTCOMES_FIXTURES as FIXTURES,
  WORKER_OUTCOMES_STATES as STATES,
  workerOutcomesBinding,
  workerOutcomesObligations,
} from "../core/test-support";
import { bounded } from "../browser/test-deadlines";
import { cli, closeCliBrowser, controlsDvl, workerOutcomesDvl } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const tmp = () => mkdtempSync(join(tmpdir(), "dv-outcome-cli-"));
const readJson = <T,>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;

const INPUTS = tmp();
const PROFILE = join(INPUTS, "profile.json");
const IDS = () => ({ worker_sha256: LAYOUT_WORKER_SHA256, invalid_fixture_hash: fixtureHash(fixture(FIXTURES.invalidSource)) });

type Files = { contract: string; obligations: string };
function writeInputs(name: string, overrides: { contract?: string; binding?: unknown; obligations?: unknown } = {}): Files {
  const dir = join(INPUTS, name);
  mkdirSync(dir, { recursive: true });
  const files = { contract: join(dir, "contract.dvl"), obligations: join(dir, "obligations.json") };
  writeFileSync(files.contract, withBinding(overrides.contract ?? workerOutcomesDvl(), overrides.binding ?? workerOutcomesBinding()));
  writeFileSync(files.obligations, JSON.stringify(overrides.obligations ?? workerOutcomesObligations(IDS()), null, 2));
  return files;
}
let FAITHFUL: Files;
let CONTROLS: Files;
beforeAll(() => {
  writeFileSync(PROFILE, JSON.stringify(profileV1(), null, 2));
  FAITHFUL = writeInputs("faithful");
  CONTROLS = writeInputs("controls", { contract: controlsDvl, binding: controlsBinding(), obligations: controlsObligations() });
});
afterAll(() => {});

async function run(files: Files, fixtureId: string, state: string, out: string, extra: string[] = []) {
  return cli(["run", "--contract", files.contract, "--profile", PROFILE, "--obligations", files.obligations, "--fixture", fixtureId, "--viewport", "375x812", "--state", state, "--out", out, ...extra]);
}
const SUMMARY = "design-verify.json";
const resultOf = (out: string) => readJson<RunSummary>(join(out, SUMMARY));
const rowsOf = (out: string) => resultOf(out).rows;
const rowFor = (out: string, id: string) => rowsOf(out).find((r) => r.contract.source_obligation_id === id)!;
/** The archive files a run no longer writes (ADR-0092:D1 / ADR-0092:C4). */
const ARCHIVE_FILES = ["run-result.json", "rows.json", "report.md", "dependencies.json", "invalidation.json", "matrix.json", "matrix.md"];

test("--fixture @binding uses each state's actual worker fixture in one report", async () => {
  const out = tmp();
  const states = [STATES.healthy, STATES.rejection, STATES.timeout, STATES.invalid];
  const r = await run(FAITHFUL, "@binding", states.join(","), out);
  expect(r.code).toBe(0);
  const result = resultOf(out);
  expect(result.fixtures.map(f => f.id).sort()).toEqual([FIXTURES.faithful, FIXTURES.invalidSource].sort());
  expect(result.trigger_records?.filter(t => t.applied).map(t => t.state_id)).toEqual([STATES.rejection, STATES.timeout]);
  for (const [i, id] of [D2_HEALTHY_ID, D2_FAULT_ID, D2_TIMEOUT_ID, D2_INVALID_ID].entries()) {
    const fixture_id = states[i] === STATES.invalid ? FIXTURES.invalidSource : FIXTURES.faithful;
    expect(rowFor(out, id)).toMatchObject({
      status: RowStatus.Pass,
      fixture: { fixture_id, content_hash: fixtureHash(fixture(fixture_id)) },
    });
  }
}, 60000);

test("--fixture @binding rejects a selected state without a named fixture before launch", async () => {
  const r = await run(CONTROLS, "@binding", "advanced", tmp());
  expect(r.code).toBe(5);
  expect(r.stderr).toMatch(/advanced.*navigate/);
});

describe("cli — healthy run on the faithful fixture: closing evidence bound to the run's summary (AC6-delivery / AC13 / R17 / R25 / KTD6 / KTD7)", () => {
  test("T5 passes with closing evidence carrying the served Worker's real hash; the other matrix rows are state-unreachable; missing = []; exit 1", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Pass);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(t5.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(t5.evidence.served_asset?.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(t5.evidence.served_asset?.status).toBe(200);
    expect(t5.evidence.served_asset?.worker_started).toBe(true);
    expect(t5.evidence.supporting?.map((s) => s.family).sort()).toEqual([...SUPPORTING_FAMILIES].sort());
    for (const s of t5.evidence.supporting ?? []) expect(s.can_close).toBe(false);
    for (const id of [D2_FAULT_ID, D2_TIMEOUT_ID, D2_INVALID_ID]) {
      const row = rowFor(out, id);
      expect({ id, status: row.status, reason: row.unverified_reason }).toEqual({ id, status: RowStatus.Unverified, reason: UnverifiedReason.StateUnreachable });
    }
    const result = resultOf(out);
    expect(result.reconciliation.missing).toEqual([]);
    expect(result.trigger_records ?? []).toEqual([]);
    expect(decodeRunSummary(readJson<unknown>(join(out, SUMMARY))).ok).toBe(true);
  }, 60000);

  test("KTD7: the healthy state is confirmed only after the Worker lays out — the run awaits it instead of reporting state-unreachable from a single early observation", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, out);
    expect(rowFor(out, D2_HEALTHY_ID).unverified_reason).not.toBe(UnverifiedReason.StateUnreachable);
    expect(existsSync(join(out, `screenshot-${STATES.healthy}-mobile.png`))).toBe(true);
  }, 60000);

  test("the run writes no dependencies.json: the served Worker's real hash is bound to the run through the summary's served-asset records and T5's closing evidence, and the summary carries no score/summary/freshness key", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, out);
    for (const gone of ARCHIVE_FILES) expect({ gone, exists: existsSync(join(out, gone)) }).toEqual({ gone, exists: false });
    const summary = resultOf(out);
    const served = (summary.environment?.served_assets ?? []).filter((a) => a.asset_id === "layout-worker");
    expect(served.length).toBeGreaterThan(0);
    expect(served.some((a) => a.status === 200 && a.sha256 === LAYOUT_WORKER_SHA256 && a.worker_started === true)).toBe(true);
    expect(rowFor(out, D2_HEALTHY_ID).evidence.served_asset?.sha256).toBe(LAYOUT_WORKER_SHA256);
    expect(summary.fixtures.flatMap((f) => f.files.map((x) => x.sha256))).toContain(fixtureHash(fixture(FIXTURES.faithful)));
    const keys: string[] = [];
    JSON.parse(JSON.stringify(summary), (k, v) => {
      keys.push(k);
      return v;
    });
    expect(keys.filter((k) => /score|percent|summary|pass_rate|pass_count|^ready$|stale|fresh|decision/i.test(k))).toEqual([]);
  }, 60000);

  test("no report.md: the matrix rows carry their Class / Tag in `outcome` and the healthy row names the served asset (R11 / AC2)", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, out);
    expect(existsSync(join(out, "report.md"))).toBe(false);
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(JSON.stringify(t5.evidence.served_asset)).toContain("layout-worker");
    expect(t5.evidence.served_asset?.sha256).toBe(LAYOUT_WORKER_SHA256);
    for (const id of [D2_HEALTHY_ID, D2_FAULT_ID, D2_TIMEOUT_ID, D2_INVALID_ID]) expect({ id, has_class: rowFor(out, id).outcome?.outcome_class !== undefined }).toEqual({ id, has_class: true });
    expect(readdirSync(out).sort()).toEqual([SUMMARY, `screenshot-${STATES.healthy}-mobile.png`]);
  }, 60000);
});

describe("cli — fault runs: trigger records, the recorded mechanism, and the fault row's refs (AC2 / R9 / R11 / T4 / T13)", () => {
  test("--state induced-layout-rejection: trigger record applied with ≥1 route invocation; T6 passes citing `<run>/<state>/reject` and its healthy control; T5 is state-unreachable, never pass", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.faithful, STATES.rejection, out);
    expect([2, 3, 5, 6]).not.toContain(r.code);
    const result = resultOf(out);
    expect(result.trigger_records).toHaveLength(1);
    expect(result.trigger_records?.[0]).toMatchObject({ state_id: STATES.rejection, trigger_id: "reject", applied: true });
    expect(result.trigger_records?.[0]?.route_invocations).toBeGreaterThanOrEqual(1);
    const t6 = rowFor(out, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Pass);
    expect(t6.outcome?.outcome_class).toBe(OutcomeClass.InducedFault);
    expect(t6.outcome?.trigger_record_ref).toBe(`${result.run_id}/${STATES.rejection}/reject`);
    expect(t6.outcome?.healthy_control_ref).toBe(D2_HEALTHY_ID);
    expect(JSON.stringify(t6.evidence.observed)).toContain(INDUCED_MESSAGE);
    expect(rowFor(out, D2_HEALTHY_ID).status).not.toBe(RowStatus.Pass);
    expect(rowFor(out, D2_HEALTHY_ID).unverified_reason).toBe(UnverifiedReason.StateUnreachable);
    expect(result.trigger_records?.[0]).toMatchObject({ fault_kind: "layout-rejection", mechanism: "route-fulfill-stub" });
    expect(existsSync(join(out, "report.md"))).toBe(false);
  }, 60000);

  test("--state induced-layout-timeout: the route-abort trigger is recorded applied; S7 passes with the page's own `layout timeout` diagnostic", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.timeout, out);
    const result = resultOf(out);
    expect(result.trigger_records?.[0]).toMatchObject({ state_id: STATES.timeout, trigger_id: "stall", applied: true });
    const s7 = rowFor(out, D2_TIMEOUT_ID);
    expect(s7.status).toBe(RowStatus.Pass);
    expect(JSON.stringify(s7.evidence.observed)).toContain(LAYOUT_TIMEOUT_MESSAGE);
    expect(result.trigger_records?.[0]).toMatchObject({ fault_kind: "layout-timeout", mechanism: "route-abort" });
  }, 60000);

  test("--state invalid-source on the invalid fixture: AC7 passes (widget declared absent resolves 0, lint marker present); no trigger record", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.invalidSource, STATES.invalid, out);
    const ac7 = rowFor(out, D2_INVALID_ID);
    expect(ac7.status).toBe(RowStatus.Pass);
    expect(ac7.outcome?.outcome_class).toBe(OutcomeClass.InvalidInput);
    expect(resultOf(out).trigger_records ?? []).toEqual([]);
  }, 60000);

  test("AC8 (fixture half): the broken-error-face fixture under the declared trigger → T6 fails rule-violation with the trigger recorded applied", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.brokenErrorFace, STATES.rejection, out);
    expect(resultOf(out).trigger_records?.[0]?.applied).toBe(true);
    const t6 = rowFor(out, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Fail);
    expect(t6.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
  }, 60000);
});

describe("cli — the ambient failure (AC3 / IT1 / IT14 / R12 / R13)", () => {
  test("missing-asset --state healthy: T5 fails tagged ambient with the page's `layout timeout` diagnostic captured; no trigger records; exit 1", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.missingAsset, STATES.healthy, out);
    expect(r.code).toBe(1);
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Fail);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(JSON.stringify(t5)).toContain(LAYOUT_TIMEOUT_MESSAGE);
    // Diagnostic pixels must never stand in for a confirmed healthy state in a review packet.
    expect(resultOf(out).captures[0]?.confirmed).toBe(false);
    expect(resultOf(out).trigger_records ?? []).toEqual([]);
    expect(JSON.stringify(rowsOf(out).map((row) => row.outcome))).toContain(FailureTag.Ambient);
  }, 60000);

  test("missing-asset --state induced-layout-rejection: the stub route is never invoked (the page requests another path) → record applied: false → T6 unverified: trigger-unrecorded", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.missingAsset, STATES.rejection, out);
    const record = resultOf(out).trigger_records?.[0];
    expect(record).toMatchObject({ state_id: STATES.rejection, trigger_id: "reject", applied: false });
    expect(record?.route_invocations).toBe(0);
    const t6 = rowFor(out, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Unverified);
    expect(t6.unverified_reason).toBe(UnverifiedReason.TriggerUnrecorded);
    expect(rowFor(out, D2_HEALTHY_ID).status).not.toBe(RowStatus.Pass);
  }, 60000);
});

describe("cli — authoring errors are blocked or typed, never passed (AC5 / AC7 / AC10 / R15 / R19 / R22)", () => {
  test("AC5 (CLI half): a binding whose healthy state carries a fault step is blocked at prepare (exit 2, obligations-invalid naming the healthy entry)", async () => {
    const b = workerOutcomesBinding();
    const files = writeInputs("contaminated", { binding: { ...b, states: b.states.map((s) => (s.state_id === STATES.healthy ? { ...s, setup: [...s.setup, faultStep("reject")] } : s)) } });
    const out = tmp();
    const r = await run(files, FIXTURES.faithful, STATES.healthy, out);
    expect(r.code).toBe(2);
    const result = resultOf(out);
    expect(result.rows).toEqual([]);
    expect(result.run_diagnostics).toContainEqual(expect.objectContaining({ severity: DiagnosticSeverity.Blocking, code: "obligations-invalid", message: expect.stringContaining(STATES.healthy) }));
  }, 60000);

  test("AC7: a healthy entry whose closing_asset.expected_sha256 is wrong → T5 unverified: closing-evidence-missing naming both hashes, five supporting items can_close: false", async () => {
    const wrong = "ab".repeat(32);
    const list = workerOutcomesObligations(IDS(), [outcomeObligation("healthy", { outcome: { closing_asset: { asset_id: "layout-worker", expected_sha256: wrong } } }, IDS()), outcomeObligation("induced-fault", {}, IDS()), outcomeObligation("induced-timeout", {}, IDS()), outcomeObligation("invalid-input", {}, IDS())]);
    const files = writeInputs("wrong-hash", { obligations: list });
    const out = tmp();
    await run(files, FIXTURES.faithful, STATES.healthy, out);
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Unverified);
    expect(t5.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(JSON.stringify(t5)).toContain(wrong);
    expect(JSON.stringify(t5)).toContain(LAYOUT_WORKER_SHA256);
    expect(t5.evidence.supporting?.length).toBe(SUPPORTING_FAMILIES.length);
    for (const s of t5.evidence.supporting ?? []) expect(s.can_close).toBe(false);
    expect(t5.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  test("AC10 / R22 (run-time half): a trigger pattern that matches the DOCUMENT is refused at setup → T6 unverified: contract-invalid, no route installed", async () => {
    const files = writeInputs("document-pattern", { binding: workerOutcomesBinding({ fault_triggers: [faultTrigger({ url_pattern: "**/?case=*" }), stallTrigger()] }) });
    const out = tmp();
    const r = await run(files, FIXTURES.faithful, STATES.rejection, out);
    expect([2, 3, 5, 6]).not.toContain(r.code);
    const t6 = rowFor(out, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Unverified);
    expect(t6.unverified_reason).toBe(UnverifiedReason.ContractInvalid);
    expect(JSON.stringify(resultOf(out).run_diagnostics)).toMatch(/\?case=/);
  }, 60000);

  test("a trigger whose pattern the faithful page never requests (the missing path) is recorded applied: false and T6 stays typed-unverified — never a pass and never a healthy pass", async () => {
    const files = writeInputs("never-invoked", { binding: workerOutcomesBinding({ fault_triggers: [faultTrigger({ url_pattern: "**/layout-worker-missing.js" }), stallTrigger()] }) });
    const out = tmp();
    await run(files, FIXTURES.faithful, STATES.rejection, out);
    expect(resultOf(out).trigger_records?.[0]).toMatchObject({ trigger_id: "reject", applied: false });
    const t6 = rowFor(out, D2_FAULT_ID);
    expect(t6.status).toBe(RowStatus.Unverified);
    expect([UnverifiedReason.TriggerUnrecorded, UnverifiedReason.StateUnreachable]).toContain(t6.unverified_reason);
    expect(rowFor(out, D2_HEALTHY_ID).status).not.toBe(RowStatus.Pass);
  }, 60000);
});

describe("cli — reruns are re-derivations: distinct run ids, identical dispositions; the out dir is overwritten (AC11 / R35 / KTD4 / KTD7)", () => {
  test("two healthy runs into two dirs: distinct run ids and instance ids, identical dispositions/classes/tags; a third run into the first dir overwrites it (exit 1 again, one summary, no exit 4)", async () => {
    const a = tmp();
    const b = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, a);
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, b);
    expect(resultOf(a).run_id).toBeDefined();
    expect(resultOf(a).run_id).not.toBe(resultOf(b).run_id);
    const key = (r: LedgerRow) => [r.contract.source_obligation_id, r.status, r.outcome?.outcome_class, r.outcome?.failure_tag ?? null, r.unverified_reason ?? null];
    expect(rowsOf(a).map(key).sort()).toEqual(rowsOf(b).map(key).sort());
    expect(rowsOf(a).map((r) => r.engine.instance_id).sort()).not.toEqual(rowsOf(b).map((r) => r.engine.instance_id).sort());
    const firstRunId = resultOf(a).run_id;
    expect((await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, a)).code).toBe(1);
    expect(resultOf(a).run_id).not.toBe(firstRunId);
    expect(rowsOf(a).map(key).sort()).toEqual(rowsOf(b).map(key).sort());
    expect(readdirSync(a).filter((f) => f === SUMMARY)).toHaveLength(1);
  }, 150000);

  test("the state-unreachable fixture still terminates state-unreachable, within the timeout plus the binding's readiness bound (the added wait is bounded by --timeout-ms)", async () => {
    const out = tmp();
    const started = Date.now();
    const r = await cli(["run", "--contract", CONTROLS.contract, "--profile", PROFILE, "--obligations", CONTROLS.obligations, "--fixture", "state-unreachable", "--viewport", "375x812", "--state", "advanced", "--timeout-ms", "3000", "--out", out]);
    const elapsed = Date.now() - started;
    expect([2, 3, 5, 6]).not.toContain(r.code);
    for (const row of rowsOf(out)) expect(row.unverified_reason).toBe(UnverifiedReason.StateUnreachable);
    expect(elapsed).toBeLessThan(25000);
  }, 60000);
});

// ---------------------------------------------------------------------------------------------
// SIS-1367 — cross-model adversarial review of PR #591, real-browser regressions. FAILED on master.
describe("SIS-1367 #3 — a page that fetch()es the genuine Worker script and renders canned geometry (CRH-0035)", () => {
  test("fake-worker --state healthy: the session records the declared URL delivered 200 with the DECLARED hash and worker_started: false → T5 unverified: closing-evidence-missing naming the Worker; never a closing pass", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.fakeWorker, STATES.healthy, out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Unverified);
    expect(t5.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(t5.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
    expect(JSON.stringify(t5)).toMatch(/Worker/);
    // The attack really did deliver the genuine bytes: the served record is 200 with the declared hash, only worker_started distinguishes it.
    const served = (resultOf(out).environment?.served_assets ?? []).filter((a) => a.asset_id === "layout-worker");
    expect(served.length).toBeGreaterThan(0);
    expect(served.some((a) => a.status === 200 && a.sha256 === LAYOUT_WORKER_SHA256)).toBe(true);
    expect(served.every((a) => a.worker_started === false)).toBe(true);
  }, 60000);
});

describe("SIS-1367 #5 — a perceptual kind on a matrix entry survives the packet replacement with its class", () => {
  test("healthy entry with [measure, perceptual] + --approved-reference: the summary holds a perceptual row (reviewer-unavailable) that carries outcome.outcome_class healthy", async () => {
    const list = workerOutcomesObligations(IDS(), [outcomeObligation("healthy", { verifier_kinds: [VerifierKind.Measure, VerifierKind.Perceptual] }, IDS()), outcomeObligation("induced-fault", {}, IDS()), outcomeObligation("induced-timeout", {}, IDS()), outcomeObligation("invalid-input", {}, IDS())]);
    const files = writeInputs("perceptual-matrix", { obligations: list });
    const out = tmp();
    const r = await run(files, FIXTURES.faithful, STATES.healthy, out, ["--approved-reference", files.contract]);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const rows = rowsOf(out).filter((row) => row.contract.source_obligation_id === D2_HEALTHY_ID);
    expect(rows.map((row) => row.verifier.kind).sort()).toEqual([VerifierKind.Measure, VerifierKind.Perceptual]);
    const perceptual = rows.find((row) => row.verifier.kind === VerifierKind.Perceptual)!;
    expect(perceptual.status).toBe(RowStatus.Unverified);
    expect(perceptual.unverified_reason).toBe(UnverifiedReason.ReviewerUnavailable);
    expect(perceptual.evidence.packet_ref).toBeDefined();
    expect(perceptual.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(rows.find((row) => row.verifier.kind === VerifierKind.Measure)?.status).toBe(RowStatus.Pass);
  }, 60000);
});

describe("SIS-1367 #8 — the healthy contract observes node labels and edge endpoints, not only counts and ids", () => {
  // KTD17: a declared `one` subject resolving 0 is subject-missing (no vacuous verdict either way), the
  // same disposition the R18 five-edges case gets — what matters is that the row can no longer CLOSE.
  test("unlabeled-nodes --state healthy: the real Worker lays out and every count/id rule passes, but the label subjects resolve 0 → T5 unverified: subject-missing naming a label, never a closing pass", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.unlabeledNodes, STATES.healthy, out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Unverified);
    expect(t5.unverified_reason).toBe(UnverifiedReason.SubjectMissing);
    expect(t5.rationale).toMatch(/node-(browser|backend|sync)-label/);
    expect(t5.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  test("disconnected-edges --state healthy: six edge paths with the right data-ids, all drawn as one segment touching no node → T5 fail tagged rule-violation naming a connects rule", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.disconnectedEdges, STATES.healthy, out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Fail);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
    expect(t5.limitations).toMatch(/-connects/);
    expect(t5.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  // gpt-6-astra review of SIS-1367: two stubs per edge share the connecting segment's bounding box exactly;
  // only the recorded subpath count (2) tells the collector they draw no connection.
  test("stub-edges --state healthy: every edge path touches both nodes and has the segment's bounding box but is two stubs → T5 fail tagged rule-violation naming a connects rule (subpaths)", async () => {
    const out = tmp();
    const r = await run(FAITHFUL, FIXTURES.stubEdges, STATES.healthy, out);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 1, stderr: r.stderr });
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect(t5.status).toBe(RowStatus.Fail);
    expect(t5.outcome?.failure_tag).toBe(FailureTag.RuleViolation);
    expect(t5.limitations).toMatch(/-connects/);
    expect(JSON.stringify(t5.evidence.observed)).toMatch(/"subpaths":2/);
    expect(t5.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  test("negative control: the faithful fixture still passes T5 with the label and connects rules in force", async () => {
    const out = tmp();
    await run(FAITHFUL, FIXTURES.faithful, STATES.healthy, out);
    const t5 = rowFor(out, D2_HEALTHY_ID);
    expect({ status: t5.status, limitations: t5.limitations }).toEqual({ status: RowStatus.Pass, limitations: t5.limitations });
    expect(t5.evidence.evidence_class).toBe(EvidenceClass.Closing);
  }, 60000);
});

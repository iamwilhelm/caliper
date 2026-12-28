import { withBinding } from "../core/test-binding";
// proves ADR-0094:D12 (the five module-script controls, end to end: faithful closes; empty figure, stub at another
//        hash, stub on its error face, and a figure no rule names stay open) / ADR-0094:D14 (the fetched-bytes
//        control stays open naming the resource type although its figure draws and its rules pass)
//        ADR-0094:D19 / ADR-0095:D43 (on the faithful page an unset custom property fails as missing and the
//        paint-server fill is capability-unsupported) / ADR-0094:D9 (an out-of-set boundary blocks the run)
//        ADR-0094:D7 (one real browser session per run) / ADR-0095:D73 (a dynamic import() of a served module, credited)
//        ADR-0092:D2 (custom-property reads add no navigation) / ADR-0094:D5 (one malformed rule never blocks)
//        plan-0624 U7 / KTD12
// Each test runs the real CLI `main` (in process, src/cli/test-cli.ts) against the module-script fixture family
// (served by the CLI's own `--fixture` path) and reads `design-verify.json`. The faithful run is shared by the tests that read it.
// Plausible violators: any of the classifier's (closing on the delivered hash alone; requiring worker_started;
// ignoring the resource type; "every rule passes" with no rule on the figure), reached through the real observer
// and collector — e.g. an observer that labels every module request `script`, which only the fetched-bytes run
// exposes, or a collector whose drawn-mark count never reaches the snapshot (the faithful run stays open).
// The Worker CLI suites (outcome-cli.test.ts) are the unedited D12 "existing worker binding and its rows are
// unchanged" control.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fixtureHash } from "../../fixtures/index";
import { FIGURE_MODULE_SHA256, STUB_MODULE_SHA256 } from "../../fixtures/module-script-outcomes";
import { LAYOUT_WORKER_SHA256 } from "../../fixtures/worker-outcomes";
import { DiagnosticSeverity, EvidenceClass, FailureTag, OutcomeClass, UnverifiedReason } from "../core/enums";
import { ActionKind, SetupStepKind } from "../core/schema/binding-schema";
import { RowStatus } from "../core/schema/ledger-row-schema";
import { decodeRunSummary } from "../core/schema/run-summary-schema";
import type { RunSummary } from "../core/schema/run-summary-schema";
import type { ServedAssetRecord } from "../core/schema/snapshot-schema";
import {
  MODULE_REV,
  ENVELOPE_V1,
  MODULE_ASSET_ID,
  MODULE_HEALTHY_ID,
  MODULE_MALFORMED_ID,
  MODULE_PAINT_ID,
  MODULE_PAINT_SERVER_ID,
  MODULE_SCRIPT_FIXTURES as FIXTURES,
  MODULE_SCRIPT_STATES as STATES,
  MODULE_UNSET_ID,
  moduleHealthyObligation,
  moduleOrdinaryObligation,
  moduleScriptBinding,
  moduleScriptObligations,
  confirmRendered,
  moduleScriptSubjects,
  one,
  profileV1,
  WORKER_OUTCOMES_FIXTURES,
  workerOutcomesBinding,
  workerOutcomesObligations,
} from "../core/test-support";
import { bounded } from "../browser/test-deadlines";
import { cli, closeCliBrowser, dvlHeader, workerOutcomesDvl } from "./test-cli";

afterAll(bounded(closeCliBrowser));

const tmp = () => mkdtempSync(join(tmpdir(), "dv-module-script-cli-"));
const readJson = <T,>(p: string) => JSON.parse(readFileSync(p, "utf8")) as T;

const INPUTS = tmp();
const PROFILE = join(INPUTS, "profile.json");
const ORDINARY = [MODULE_PAINT_ID, MODULE_UNSET_ID, MODULE_PAINT_SERVER_ID, MODULE_MALFORMED_ID];

function moduleDvl({ state = STATES.healthy, figure = true, paint = false }: { state?: string; figure?: boolean; paint?: boolean } = {}) {
  function count(id: string, role: string, value: string) {
    return `  @rule ${id} ${MODULE_HEALTHY_ID} [presence] { @range ${role} { count: ${value}; } }`;
  }
  function style(id: string, clause: string, subject: string, properties: string) {
    return `  @rule ${id} ${clause} { @appearance ${subject} { ${properties} } }`;
  }
  const healthy = [
    ...(figure ? [count("ms-rendered-face", "rendered-face", "1")] : []),
    count("ms-error-face-absent", "absent error-face", "<= 0"),
    count("ms-figure-svg", "figure-svg", "1"),
  ];
  const paintChecks = paint ? [
    style("ms-tokens", MODULE_PAINT_ID, "block-host", "--dv-accent: #356233; --dv-surface: one-of(#ffffff, rgb(255, 248, 221));"),
    style("ms-accent-fill", MODULE_PAINT_ID, "mark-accent", "fill: #356233;"),
    style("ms-dashed-stroke", MODULE_PAINT_ID, "mark-dashed", "stroke: #402900; stroke-width: 2px; stroke-dasharray-kind: dashed;"),
    style("ms-solid-stroke", MODULE_PAINT_ID, "mark-solid", "stroke: #402900; stroke-width: 1px; stroke-dasharray-kind: none;"),
    style("ms-unset-token", MODULE_UNSET_ID, "block-host", "--dv-unset: #402900;"),
    style("ms-gradient-fill", MODULE_PAINT_SERVER_ID, "mark-gradient", "fill: #356233;"),
    style("ms-malformed", MODULE_MALFORMED_ID, "block-host", 'value: {"custom_property":{}};'),
  ] : [];
  return `${dvlHeader("module-script-outcomes", "MODULE", MODULE_REV)}
@state ${state} {
  fixture: ${FIXTURES.faithful};
  viewport: mobile;
  verify: measure;
${[...healthy, ...paintChecks].join("\n")}
}`;
}

type Files = { contract: string; obligations: string };
function writeInputs(name: string, overrides: { contract?: string; binding?: unknown; obligations?: unknown } = {}): Files {
  const dir = join(INPUTS, name);
  mkdirSync(dir, { recursive: true });
  const files = { contract: join(dir, "contract.dvl"), obligations: join(dir, "obligations.json") };
  writeFileSync(files.contract, withBinding(overrides.contract ?? moduleDvl(), overrides.binding ?? moduleScriptBinding()));
  writeFileSync(files.obligations, JSON.stringify(overrides.obligations ?? moduleScriptObligations({ module_sha256: FIGURE_MODULE_SHA256 }), null, 2));
  return files;
}

async function run(files: Files, fixtureId: string, out: string) {
  return cli(["run", "--contract", files.contract, "--profile", PROFILE, "--obligations", files.obligations, "--fixture", fixtureId, "--viewport", "375x812", "--state", STATES.healthy, "--out", out]);
}
const SUMMARY = "design-verify.json";
const resultOf = (out: string) => readJson<RunSummary>(join(out, SUMMARY));
const rowFor = (out: string, id: string) => resultOf(out).rows.find((r) => r.contract.source_obligation_id === id)!;
const moduleRecords = (out: string): ServedAssetRecord[] => (resultOf(out).environment?.served_assets ?? []).filter((a) => a.asset_id === MODULE_ASSET_ID);
const resourceTypeOf = (r: unknown) => (r as { resource_type?: string }).resource_type;
const DRAWN = /drawn[ _-]?marks?/i;
const RESOURCE_TYPE = /resource[ _-]?type/i;
/** Every BLOCKED or harness-failure exit; a run that terminates its rows exits 0 or 1. */
const NOT_TERMINATED = [2, 3, 5, 6];

let HEALTHY_ONLY: Files;
let FULL: Files;
beforeAll(() => {
  writeFileSync(PROFILE, JSON.stringify(profileV1(), null, 2));
  HEALTHY_ONLY = writeInputs("healthy-only");
  FULL = writeInputs("full", {
    contract: moduleDvl({ paint: true }),
    obligations: moduleScriptObligations({}, [moduleHealthyObligation({}, FIGURE_MODULE_SHA256), ...ORDINARY.map(moduleOrdinaryObligation)]),
  });
});
// NOTE the faithful runs are run once, on first use, and shared by the tests that read them (bun's beforeAll
// takes no timeout; each reading test carries the CLI budget instead).
let faithfulRun: { out: string; code: number | null } | undefined;
const faithful = async () => {
  if (faithfulRun === undefined) {
    const out = tmp();
    faithfulRun = { out, code: (await run(FULL, FIXTURES.faithful, out)).code };
  }
  return faithfulRun;
};
let plainOut: string | undefined;
const plain = async () => {
  if (plainOut === undefined) {
    const out = tmp();
    await run(HEALTHY_ONLY, FIXTURES.faithful, out);
    plainOut = out;
  }
  return plainOut;
};
const CLI_MS = 90000;

describe("module-script cli — the faithful page closes its healthy row (ADR-0094:D12 faithful control / ADR-0095:D73)", () => {
  test("the run terminates (not blocked) and its summary decodes, stamped with collector 4 (SIS-1815, plan-0648 KTD3) and the unchanged capability list", async () => {
    expect(NOT_TERMINATED).not.toContain((await faithful()).code);
    const summary = resultOf((await faithful()).out);
    expect(decodeRunSummary(readJson<unknown>(join((await faithful()).out, SUMMARY))).ok).toBe(true);
    expect(summary.collector_version).toBe("8");
    expect(summary.capability_envelope).toEqual(ENVELOPE_V1);
  }, CLI_MS);

  test("the healthy row passes with closing evidence: a `script` record delivered 200 with the served module's hash, worker_started false, and a positive drawn-mark count for the figure", async () => {
    const row = rowFor((await faithful()).out, MODULE_HEALTHY_ID);
    expect({ status: row.status, rationale: row.rationale }).toEqual({ status: RowStatus.Pass, rationale: row.rationale });
    expect(row.outcome?.outcome_class).toBe(OutcomeClass.Healthy);
    expect(row.evidence.evidence_class).toBe(EvidenceClass.Closing);
    expect(row.evidence.served_asset).toMatchObject({ asset_id: MODULE_ASSET_ID, status: 200, sha256: FIGURE_MODULE_SHA256, worker_started: false });
    expect(resourceTypeOf(row.evidence.served_asset)).toBe("script");
    const marks = (row.evidence as { drawn_marks?: number[] }).drawn_marks ?? [];
    expect(marks).toHaveLength(1);
    expect(marks[0]).toBeGreaterThanOrEqual(4);
    expect(resultOf((await faithful()).out).matrix.healthy_not_passing).not.toContain(MODULE_HEALTHY_ID);
  }, CLI_MS);

  test("the session's own record of the module load is in the summary: one `script` record of the declared hash", async () => {
    const records = moduleRecords((await faithful()).out);
    expect(records.length).toBeGreaterThan(0);
    expect(records.some((r) => r.status === 200 && r.sha256 === FIGURE_MODULE_SHA256 && resourceTypeOf(r) === "script")).toBe(true);
  }, CLI_MS);

  test("the paint row passes: token custom properties, the accent fill, and the dashed and solid strokes", async () => {
    const row = rowFor((await faithful()).out, MODULE_PAINT_ID);
    expect({ status: row.status, reason: row.unverified_reason, rationale: row.rationale }).toEqual({ status: RowStatus.Pass, reason: undefined, rationale: row.rationale });
  }, CLI_MS);

  test("ADR-0094:D19 / ADR-0095:D43: a rule expecting an UNSET custom property fails, and its observation says missing", async () => {
    const row = rowFor((await faithful()).out, MODULE_UNSET_ID);
    expect(row.status).toBe(RowStatus.Fail);
    expect(JSON.stringify(row.evidence.observed)).toContain('"missing"');
    expect(row.rationale).toMatch(/missing/i);
  }, CLI_MS);

  test("ADR-0094:D19: the url() paint-server fill with a fallback is unverified: capability-unsupported, not its fallback color", async () => {
    const row = rowFor((await faithful()).out, MODULE_PAINT_SERVER_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.CapabilityUnsupported);
  }, CLI_MS);

  test("a malformed custom_property rule terminates its own row as contract-invalid; the run is not blocked and the other rows are judged", async () => {
    const row = rowFor((await faithful()).out, MODULE_MALFORMED_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ContractInvalid);
    expect(resultOf((await faithful()).out).run_diagnostics.filter((d) => d.severity === DiagnosticSeverity.Blocking)).toEqual([]);
  }, CLI_MS);

  test("ADR-0092:D2: the custom-property reads add no page load — the full contract's run loads exactly what the healthy-only run loads", async () => {
    expect(resultOf((await faithful()).out).costs.page_loads).toEqual(resultOf(await plain()).costs.page_loads);
    expect(resultOf((await faithful()).out).costs.captures).toBe(resultOf(await plain()).costs.captures);
    expect(rowFor(await plain(), MODULE_HEALTHY_ID).status).toBe(RowStatus.Pass);
  }, CLI_MS);
});

describe("module-script cli — the defective controls stay open for their own named part (ADR-0094:D12 / D14)", () => {
  test("empty-figure: the genuine module is delivered with the declared hash, but the figure holds no drawn mark → unverified: closing-evidence-missing naming the drawn marks — never a pass, never a fail", async () => {
    const out = tmp();
    expect(NOT_TERMINATED).not.toContain((await run(HEALTHY_ONLY, FIXTURES.emptyFigure, out)).code);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(row.rationale).toMatch(DRAWN);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
    expect(moduleRecords(out).some((r) => r.status === 200 && r.sha256 === FIGURE_MODULE_SHA256 && resourceTypeOf(r) === "script")).toBe(true);
    expect(resultOf(out).matrix.healthy_not_passing).toContain(MODULE_HEALTHY_ID);
  }, 60000);

  test("stub at another hash: a script load of the stub, a canned figure that draws and passes its rules → unverified: closing-evidence-missing naming the declared and observed hashes", async () => {
    const out = tmp();
    await run(HEALTHY_ONLY, FIXTURES.stubOtherHash, out);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(JSON.stringify(row)).toContain(FIGURE_MODULE_SHA256);
    expect(JSON.stringify(row)).toContain(STUB_MODULE_SHA256);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  test("stub on its error face: the stub exports no renderer and the page shows the error face on the healthy path → fail tagged ambient", async () => {
    const out = tmp();
    await run(HEALTHY_ONLY, FIXTURES.stubErrorFace, out);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Fail);
    expect(row.outcome?.failure_tag).toBe(FailureTag.Ambient);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
  }, 60000);

  test("D14: fetched bytes — the genuine module fetch()ed (200, declared hash) beside a canned figure that draws and passes → unverified: closing-evidence-missing naming the resource type", async () => {
    const out = tmp();
    await run(HEALTHY_ONLY, FIXTURES.fetchedBytes, out);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(row.rationale).toMatch(RESOURCE_TYPE);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
    // The attack really delivered the genuine bytes: only the resource type distinguishes it from the faithful run.
    const records = moduleRecords(out);
    expect(records.some((r) => r.status === 200 && r.sha256 === FIGURE_MODULE_SHA256 && resourceTypeOf(r) === "fetch")).toBe(true);
    expect(records.some((r) => resourceTypeOf(r) === "script")).toBe(false);
  }, 60000);

  test("a figure no rule of its obligation names: the faithful page under a contract without the figure rule → unverified: closing-evidence-missing naming the missing rule", async () => {
    const files = writeInputs("no-figure-rule", { contract: moduleDvl({ figure: false }) });
    const out = tmp();
    await run(files, FIXTURES.faithful, out);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(row.rationale).toMatch(/rule/i);
    expect(row.rationale).toContain("rendered-face");
  }, 60000);
});

describe("module-script cli — an out-of-set boundary is a blocked run, never a Worker asset (ADR-0094:D9)", () => {
  test("boundary: \"module\" → exit 2, a summary with no rows and a blocking diagnostic that names the boundary", async () => {
    const files = writeInputs("bad-boundary", { binding: { ...moduleScriptBinding(), observed_assets: [{ asset_id: MODULE_ASSET_ID, url_pattern: "**/figure-module.js", boundary: "module" }] } });
    const out = tmp();
    const r = await run(files, FIXTURES.faithful, out);
    expect(r.code).toBe(2);
    const summary = resultOf(out);
    expect(summary.rows).toEqual([]);
    const blocking = summary.run_diagnostics.filter((d) => d.severity === DiagnosticSeverity.Blocking);
    expect(blocking.length).toBeGreaterThan(0);
    expect(JSON.stringify(blocking)).toMatch(/boundary/);
  }, 60000);
});

// ------------------------------------------------------------------ SIS-1769 review cycle 1 (finding i-qc77)
// proves ADR-0094:D21 / D22 end to end: a modulepreload of the genuine module (a `script` request, 200, the declared
//        hash) beside a canned figure that draws and passes stays open naming the missing evaluation; the faithful
//        run still closes on an evaluated record; a Worker binding's run carries no evaluation field (no coverage).
// Plausible violator: an observer or classifier that reads `script` as evaluated — only the preload-only run exposes it.
const EVALUATION = /evaluat/i;
describe("module-script cli — the module must have been evaluated (ADR-0094:D21 / D22)", () => {
  test("the faithful run's closing record says module_evaluated: true", async () => {
    const row = rowFor((await faithful()).out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Pass);
    expect((row.evidence.served_asset as { module_evaluated?: boolean } | undefined)?.module_evaluated).toBe(true);
  }, CLI_MS);

  test("D22 preload-only: the genuine bytes preloaded (script, 200, declared hash) and never evaluated, beside a figure that draws → unverified: closing-evidence-missing naming the evaluation", async () => {
    const out = tmp();
    expect(NOT_TERMINATED).not.toContain((await run(HEALTHY_ONLY, FIXTURES.preloadOnly, out)).code);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect(row.status).toBe(RowStatus.Unverified);
    expect(row.unverified_reason).toBe(UnverifiedReason.ClosingEvidenceMissing);
    expect(row.rationale).toMatch(EVALUATION);
    expect(row.evidence.evidence_class).not.toBe(EvidenceClass.Closing);
    // The attack really delivered the genuine bytes as a script request: only evaluation tells it from the faithful run.
    const records = moduleRecords(out);
    expect(records.some((r) => r.status === 200 && r.sha256 === FIGURE_MODULE_SHA256 && resourceTypeOf(r) === "script")).toBe(true);
    expect(records.some((r) => (r as { module_evaluated?: boolean }).module_evaluated === true)).toBe(false);
    expect(resultOf(out).matrix.healthy_not_passing).toContain(MODULE_HEALTHY_ID);
  }, 60000);

  test("negative control: a Worker binding's run is unchanged — its healthy row closes and no served-asset record carries module_evaluated", async () => {
    const files = writeInputs("worker-unchanged", {
      contract: workerOutcomesDvl(),
      binding: workerOutcomesBinding(),
      obligations: workerOutcomesObligations({ worker_sha256: LAYOUT_WORKER_SHA256, invalid_fixture_hash: fixtureHash(fixture(WORKER_OUTCOMES_FIXTURES.invalidSource)) }),
    });
    const out = tmp();
    await run(files, WORKER_OUTCOMES_FIXTURES.faithful, out);
    const t5 = resultOf(out).rows.find((r) => r.contract.source_obligation_id === "WORKER:T5")!;
    expect(t5.status).toBe(RowStatus.Pass);
    const served = resultOf(out).environment?.served_assets ?? [];
    expect(served.length).toBeGreaterThan(0);
    for (const r of served) expect({ asset: r.asset_id, has_field: "module_evaluated" in r }).toEqual({ asset: r.asset_id, has_field: false });
    expect("module_evaluated" in (t5.evidence.served_asset ?? {})).toBe(false);
  }, 60000);
});

// ------------------------------------------------------------------ SIS-1769 review cycle 2 (finding i-nvaw)
// proves ADR-0094:D21 / D22 end to end: when the healthy state is reached only through a transition action (the click
// is what imports the module), the run settles the served-asset records before the capture, so the evaluated module
// closes the row. Plausible violator: a capture path that never harvests coverage after the action.
describe("module-script cli — a healthy state reached through a click still closes (ADR-0094:D21 / i-nvaw)", () => {
  test("on-click page, --state rendered (reached from `rest` by the Draw click) → the healthy row passes on a script record with module_evaluated: true", async () => {
    const BLOCK = 'section[data-component-block-id="component-fixture-0"]';
    const RENDERED = "rendered";
    const binding = moduleScriptBinding({
      subjects: [...moduleScriptSubjects(), { semantic_id: "draw-button", locator: `${BLOCK} button[data-action="draw"]`, expected_cardinality: one }],
      states: [
        { state_id: "rest", setup: [{ kind: SetupStepKind.Navigate, fixture_id: FIXTURES.onClick }], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 }, confirmation: { subject: "block-host", attribute: "data-diagram-face", equals: "pending" } },
        { state_id: RENDERED, setup: [], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 8000 }, confirmation: confirmRendered },
      ],
      actions: [{ action_id: "draw", action: { kind: ActionKind.Click, subject: "draw-button" }, expected_after_state: RENDERED }],
    });
    const healthy = moduleHealthyObligation({ applicability: { ...moduleHealthyObligation().applicability, state: RENDERED }, outcome: { expected_outcome: { state: RENDERED, faces: { rendered: "rendered-face", error: "error-face", diagnostic: "error-p" } } } }, FIGURE_MODULE_SHA256);
    const files = writeInputs("on-click", { binding, contract: moduleDvl({ state: RENDERED }), obligations: moduleScriptObligations({}, [healthy]) });
    const out = tmp();
    const r = await cli(["run", "--contract", files.contract, "--profile", PROFILE, "--obligations", files.obligations, "--fixture", FIXTURES.onClick, "--viewport", "375x812", "--state", RENDERED, "--out", out]);
    expect(NOT_TERMINATED).not.toContain(r.code);
    const row = rowFor(out, MODULE_HEALTHY_ID);
    expect({ status: row.status, reason: row.unverified_reason, rationale: row.rationale }).toEqual({ status: RowStatus.Pass, reason: undefined, rationale: row.rationale });
    expect(row.evidence.served_asset).toMatchObject({ sha256: FIGURE_MODULE_SHA256, status: 200 });
    expect((row.evidence.served_asset as { module_evaluated?: boolean } | undefined)?.module_evaluated).toBe(true);
  }, 60000);
});

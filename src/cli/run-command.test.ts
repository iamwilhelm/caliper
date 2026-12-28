// proves ADR-0092:D1 / ADR-0092:D2 / ADR-0092:D6 (amended 2026-09-19) / ADR-0092:SL-1 · R1 / R2 / R4 / R5 / R6 / R24 · C4 / C7 / C8 · AC5 / AC9 / AC11 · 5.1
//        KTD4 (one session, one matrix) / KTD7 (tool-enforced budgets) / KTD9 (transition resets counted apart)
// The matrix loop is STATE-BEARING: the page holds (document, state) between cells and the loop must reach the
// next cell from what the page already holds — never by reloading. It is exercised through an injected driver
// double that records every call in order; Playwright is never launched here (the CLI tests do that).
// Plausible violators: (a) a loop that opens a fresh context or reloads per state — the double's load counter reads
// N, the tests assert the number of distinct documents; a loop that awaits a state's confirmation before driving
// its arrival action — the double records an await on a state the page does not hold (the SIS-1381 61 s defect);
// (b) a budget check that logs and returns Ok — the tests assert the Err and exit 6, never stdout; a writer that
// still emits `rows.json` / `report.md` "for compatibility" — the exact-listing assertion fails.
//
// NOTE test_writer (CRPS-0423): these tests were derived from spec-0423 §3 / §5.1 / §6 and plan-0423 TP1 / TP3 /
// TP4 BEFORE the redesigned module existed. The exported names and shapes used here are the contract the
// implementation must satisfy (see the test_writer return's chosen signatures): `runMatrix(plan, driver)`,
// `checkBudget(report, budget)`, `writeSummary(outDir, summary)`, `ExitCode.BudgetExceeded = 6`.
import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SetupStepKind, UnverifiedReason, ViewportClass } from "../core/enums";
import { ActionKind, type Binding } from "../core/schema/binding-schema";
import type { TransitionRef } from "../core/dvl/operands";
import { decodeRunSummary, type RunSummary } from "../core/schema/run-summary-schema";
import { evaluate } from "../core/evaluate/evaluate";
import { applicabilityMobile, controlHeightRule, controlsBinding, controlsObligations, element, obligationsFor, programFor, rowsStableRule, stableCapture, subject } from "../core/test-support";
import { devManifest } from "./dev-manifest";
import { main } from "./main";
import { perceptualEvidence, slowPageLoad, BudgetKind, checkBudget, ExitCode, writeSummary } from "./run-report";
import { browserLimits, browserQueue, fixtureJobs, matrixGroups, collectMatrixGroups, withDriverDeadlines } from "./browser-scheduler";
import { EditReachKind, ReconfirmAfter, reconfirmSteps, matrixPlanOf, runMatrix, stateSnapshots, uniformMatrixPlan, type MatrixCell, type MatrixDriver, type MatrixPlan, type MatrixReport, type MatrixTransition } from "./matrix";
import { fixtureTablesOfPayload, screenshotName } from "./collect-page";
import { plannedTransitions } from "./run-command";

// ---------------------------------------------------------------- the driver double

type Viewport = { readonly w: number; readonly h: number };
type Target = { readonly fixture_id: string; readonly harness_id: string | null };

type DriverCall =
  | { readonly op: "newContext" }
  | { readonly op: "goto"; readonly target: Target }
  | { readonly op: "setViewportSize"; readonly viewport: Viewport }
  | { readonly op: "setTextSize"; readonly text_size_px: number }
  | { readonly op: "detectStates"; readonly held: string }
  | { readonly op: "driveAction"; readonly action_id: string }
  // `held` is the state the page was in when the await was issued — R2 says it must already be `state_id`.
  | { readonly op: "awaitRequestedState"; readonly state_id: string; readonly held: string }
  | { readonly op: "capture"; readonly state_id: string; readonly viewport: Viewport }
  | { readonly op: "captureTransition"; readonly transition: TransitionRef; readonly held: string };

/**
 * A page that remembers what it holds. `goto` puts the page into the fixture's landing state (the binding's
 * first state whose setup navigates to that fixture); an action moves it to the action's declared after-state;
 * a viewport change moves nothing. Every call is recorded so a test can assert ORDER, not just counts.
 */
function driverDouble(binding: Binding, opts: { readonly wall_ms?: (cell: { state_id: string; viewport: Viewport }) => number; readonly landing_state?: string } = {}): { driver: MatrixDriver; calls: DriverCall[]; loads: () => number; contexts: () => number } {
  const calls: DriverCall[] = [];
  let held: { fixture_id: string | null; harness_id: string | null; state_id: string } = { fixture_id: null, harness_id: null, state_id: "" };
  const landingState = (fixture_id: string): string => {
    const s = binding.states.find((st) => st.setup.some((step) => step.kind === SetupStepKind.Navigate && step.fixture_id === fixture_id));
    if (s !== undefined) return s.state_id;
    if (opts.landing_state !== undefined) return opts.landing_state;
    throw new Error(`driver double: no state navigates to ${fixture_id}`);
  };
  // NOTE SIS-1818 (plan-0651 U2 / KTD3): MatrixDriver gains runStep, loadIdentity and holdScroll. This double holds no
  // step, so its members answer as a page with none would: identity is the load count, a hold always holds. They are
  // attached with Object.assign so the literal compiles both before and after the members join the type.
  let loadCount = 0;
  const stepMembers = {
    async runStep(): Promise<never> {
      throw new Error("driver double: this binding declares no data-change or scroll step");
    },
    async loadIdentity(): Promise<number> {
      return loadCount;
    },
    async holdScroll(): Promise<{ readonly ok: true; readonly value: undefined }> {
      return { ok: true, value: undefined };
    },
  };
  const driver: MatrixDriver = Object.assign(stepMembers, {
    async newContext() {
      calls.push({ op: "newContext" });
    },
    async goto(target: Target) {
      calls.push({ op: "goto", target });
      loadCount += 1;
      held = { fixture_id: target.fixture_id, harness_id: target.harness_id, state_id: landingState(target.fixture_id) };
    },
    async setViewportSize(viewport: Viewport) {
      calls.push({ op: "setViewportSize", viewport });
    },
    async setTextSize(text_size_px: number) {
      calls.push({ op: "setTextSize", text_size_px });
    },
    async detectStates() {
      calls.push({ op: "detectStates", held: held.state_id });
      return held.state_id === "" ? [] : [held.state_id];
    },
    async driveAction(action_id: string) {
      calls.push({ op: "driveAction", action_id });
      const a = binding.actions.find((x) => x.action_id === action_id);
      if (a === undefined) throw new Error(`driver double: unknown action ${action_id}`);
      held = { ...held, state_id: a.expected_after_state };
    },
    async awaitRequestedState(state_id: string) {
      calls.push({ op: "awaitRequestedState", state_id, held: held.state_id });
    },
    async capture(cell: MatrixCell) {
      calls.push({ op: "capture", state_id: cell.state_id, viewport: cell.viewport });
      if (held.state_id !== cell.state_id)
        return {
          wall_ms: opts.wall_ms?.(cell) ?? 10,
          failure: {
            state_id: cell.state_id,
            reason: UnverifiedReason.StateUnreachable,
            detail: `requested state ${cell.state_id} is not held`,
          },
        };
      return { wall_ms: opts.wall_ms?.(cell) ?? 10 };
    },
    async captureTransition(transition: TransitionRef) {
      calls.push({ op: "captureTransition", transition, held: held.state_id });
      held = { ...held, state_id: transition.to };
    },
  });
  return { driver, calls, loads: () => calls.filter((c) => c.op === "goto").length, contexts: () => calls.filter((c) => c.op === "newContext").length };
}

const MOBILE: Viewport = { w: 375, h: 812 };
const DESKTOP: Viewport = { w: 1280, h: 720 };
const ADVANCE: TransitionRef = { from: "default", action_id: "advance", to: "advanced" };
const at = (transition: TransitionRef, viewport: Viewport = MOBILE): MatrixTransition => ({ transition, viewport, text_size_px: 16 });

/** controlsBinding plus a third state that navigates to a SECOND document (the AC11 "one additional load" case). */
function twoDocumentBinding(): Binding {
  const b = controlsBinding();
  return {
    ...b,
    states: [...b.states, { state_id: "other", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "other-doc" }], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "control", count: 1 } }],
  };
}

function plan(binding: Binding, overrides: Partial<Parameters<typeof uniformMatrixPlan>[0]> = {}): MatrixPlan {
  return uniformMatrixPlan({ binding, states: ["default", "advanced"], viewports: [MOBILE, DESKTOP], transitions: [], ...overrides });
}

const unwrap = (r: Awaited<ReturnType<typeof runMatrix>>): MatrixReport => {
  if (!r.ok) throw new Error(`runMatrix expected Ok, got ${JSON.stringify(r.error)}`);
  return r.value;
};

// ---------------------------------------------------------------- R1 / R24 / AC11: one session, loads = documents

describe("runMatrix — one browser context, one page load per distinct document (R1 / R24 / AC11 / KTD4)", () => {
  test("2 states × 2 viewports on one document: exactly one context, exactly one goto, four captures — one per cell", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding()), d.driver));
    expect(d.contexts()).toBe(1);
    expect(d.loads()).toBe(1);
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
    const cells = d.calls.filter((c) => c.op === "capture").map((c) => (c.op === "capture" ? `${c.state_id}|${c.viewport.w}` : ""));
    expect([...cells].sort()).toEqual(["advanced|1280", "advanced|375", "default|1280", "default|375"]);
    expect(report.captures).toHaveLength(4);
  });

  test("each state captures the wider desktop viewport before its narrower mobile viewport, without adding a context or page load", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding()), d.driver));
    expect(d.contexts()).toBe(1);
    expect(d.loads()).toBe(1);
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
    expect(d.calls.filter((call) => call.op === "capture").map((call) => {
      if (call.op !== "capture") throw new Error("capture filter returned a non-capture");
      return `${call.state_id}|${call.viewport.w}`;
    })).toEqual(["default|1280", "default|375", "advanced|1280", "advanced|375"]);
  });

  test("a hover-reached state is re-arrived at every later viewport (a pointer position does not survive a resize); a click arrival is driven once", async () => {
    const b = controlsBinding();
    const hoverBinding: Binding = {
      ...b,
      states: [...b.states, { state_id: "hovered", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "faithful" }], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "control", count: 1 } }],
      actions: [...b.actions, { action_id: "hover-control", action: { kind: ActionKind.Hover, subject: "control" }, expected_after_state: "hovered" }],
    };
    const d = driverDouble(hoverBinding);
    unwrap(await runMatrix(plan(hoverBinding, { states: ["default", "advanced", "hovered"], viewports: [MOBILE, DESKTOP, { w: 1024, h: 768 }] }), d.driver));
    const driven = d.calls.filter((c): c is Extract<DriverCall, { op: "driveAction" }> => c.op === "driveAction").map((c) => c.action_id);
    expect(driven.filter((id) => id === "hover-control")).toHaveLength(3);
    expect(driven.filter((id) => id === "advance")).toHaveLength(1);
    expect(d.loads()).toBe(1);
  });

  test("adding a viewport adds no page load (AC11): 2 states × 3 viewports still loads once", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding(), { viewports: [MOBILE, DESKTOP, { w: 1024, h: 768 }] }), d.driver));
    expect(d.loads()).toBe(1);
    expect(report.page_loads.state_matrix).toBe(1);
    expect(report.captures).toHaveLength(6);
  });

  test("a state whose setup names a second document adds exactly one load (AC11 negative control against a loop that never navigates after the first state)", async () => {
    const d = driverDouble(twoDocumentBinding());
    const report = unwrap(await runMatrix(plan(twoDocumentBinding(), { states: ["default", "advanced", "other"] }), d.driver));
    expect(d.loads()).toBe(2);
    expect(report.page_loads.state_matrix).toBe(2);
    const targets = d.calls.filter((c) => c.op === "goto").map((c) => (c.op === "goto" ? c.target.fixture_id : ""));
    expect(targets).toEqual(["faithful", "other-doc"]);
    expect(report.captures).toHaveLength(6);
  });

  test("a viewport change never reloads: after the initial document load, viewport changes add captures but no goto on a one-document matrix (R24)", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding()), d.driver));
    const firstCapture = d.calls.findIndex((call) => call.op === "capture");
    expect(firstCapture).toBeGreaterThanOrEqual(0);
    expect(d.calls.slice(firstCapture + 1).filter((call) => call.op === "goto")).toEqual([]);
    expect(d.calls.slice(firstCapture + 1).filter((call) => call.op === "setViewportSize")).not.toEqual([]);
  });

  test("a one-cell matrix (the calibration pack's singleton invocation, KTD10) is a one-element loop: one load, one capture", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"], viewports: [MOBILE] }), d.driver));
    expect(d.loads()).toBe(1);
    expect(report.captures).toEqual([expect.objectContaining({ state_id: "default", viewport: MOBILE })]);
  });

  test("a singleton requested state and viewport emits only that cell, while the same requested state over both classes emits both (KTD4 / KTD10 / AC12)", async () => {
    // `advanced` remains declared in this binding: a caller's singleton selection must not expand
    // merely because the binding (and therefore an obligation it serves) names another state.
    const singleton = driverDouble(controlsBinding());
    const oneCell = unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"], viewports: [MOBILE] }), singleton.driver));
    expect(oneCell.captures.map((capture) => `${capture.state_id}|${capture.viewport.w}`)).toEqual(["default|375"]);

    const bothClasses = driverDouble(controlsBinding());
    const twoCells = unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"], viewports: [MOBILE, DESKTOP] }), bothClasses.driver));
    expect(twoCells.captures.map((capture) => `${capture.state_id}|${capture.viewport.w}`)).toEqual(["default|1280", "default|375"]);
  });

  test("a CLI document loads an empty-setup rest state once, so a fixture's default state is observable", async () => {
    const base = controlsBinding();
    const binding: Binding = { ...base, states: base.states.map((state) => state.state_id === "default" ? { ...state, setup: [] } : state) };
    const d = driverDouble(binding, { landing_state: "default" });
    const report = unwrap(await runMatrix(plan(binding, { states: ["default"], viewports: [MOBILE], document: { fixture_id: "calibration-map" } }), d.driver));
    expect(d.loads()).toBe(1);
    expect(d.calls.find((call) => call.op === "goto")).toEqual({ op: "goto", target: { fixture_id: "calibration-map", harness_id: null } });
    expect(report.collection_failures).toEqual([]);
    expect(report.captures).toEqual([expect.objectContaining({ state_id: "default", viewport: MOBILE })]);
  });

  test("a CLI document is still loaded and retains its fixture identity when the requested binding state is absent (KTD10 / AC12)", async () => {
    const d = driverDouble(controlsBinding(), { landing_state: "default" });
    const report = unwrap(await runMatrix(plan(controlsBinding(), {
      states: ["missing-requested-state"],
      viewports: [MOBILE],
      document: { fixture_id: "calibration-map" },
    }), d.driver));

    expect(d.calls.find((call) => call.op === "goto")).toEqual({
      op: "goto",
      target: { fixture_id: "calibration-map", harness_id: null },
    });
    expect(report.collection_failures.map((failure) => ({ state_id: failure.state_id, reason: failure.reason }))).toEqual([
      { state_id: "missing-requested-state", reason: UnverifiedReason.StateUnreachable },
    ]);
    expect(report.captures).toEqual([]);
  });
});

// ---------------------------------------------------------------- R2: reach, then confirm

describe("runMatrix — an action-reachable state is reached before its confirmation is awaited (R2)", () => {
  test("when the requested state names the current document but is not that document's landing state, a load still performs goto → detectStates → driveAction → confirm", async () => {
    const base = controlsBinding();
    const binding: Binding = {
      ...base,
      states: base.states.map((state) => state.state_id === "advanced"
        ? { ...state, setup: [{ kind: SetupStepKind.Navigate, fixture_id: "faithful" }] }
        : state),
    };
    const d = driverDouble(binding);
    unwrap(await runMatrix(plan(binding, { states: ["advanced"], viewports: [DESKTOP, MOBILE] }), d.driver));
    const desktop = d.calls.findIndex((call) => call.op === "setViewportSize" && call.viewport.w === DESKTOP.w);
    const goto = d.calls.findIndex((call) => call.op === "goto");
    const detect = d.calls.findIndex((call) => call.op === "detectStates");
    const drive = d.calls.findIndex((call) => call.op === "driveAction" && call.action_id === "advance");
    const confirm = d.calls.findIndex((call) => call.op === "awaitRequestedState" && call.state_id === "advanced");
    expect(desktop).toBeGreaterThanOrEqual(0);
    expect(goto).toBeGreaterThan(desktop);
    expect(detect).toBeGreaterThan(goto);
    expect(drive).toBeGreaterThan(detect);
    expect(confirm).toBeGreaterThan(drive);
    expect(d.calls[detect]).toEqual({ op: "detectStates", held: "default" });
    expect(d.calls[confirm]).toEqual({ op: "awaitRequestedState", state_id: "advanced", held: "advanced" });
  });

  test("`advanced` is driven by `advance` from `default` BEFORE awaitRequestedState('advanced'); the await is issued while the page already holds it", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding()), d.driver));
    const drive = d.calls.findIndex((c) => c.op === "driveAction" && c.action_id === "advance");
    const awaitAdvanced = d.calls.findIndex((c) => c.op === "awaitRequestedState" && c.state_id === "advanced");
    expect(drive).toBeGreaterThanOrEqual(0);
    expect(awaitAdvanced).toBeGreaterThan(drive);
    const awaited = d.calls.filter((c) => c.op === "awaitRequestedState");
    for (const a of awaited) if (a.op === "awaitRequestedState") expect({ state_id: a.state_id, held: a.held }).toEqual({ state_id: a.state_id, held: a.state_id });
  });

  test("the arrival action is driven from the state the page holds: detectStates precedes the drive, and the drive is issued while the page holds `default`", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding()), d.driver));
    const detect = d.calls.findIndex((c) => c.op === "detectStates");
    const drive = d.calls.findIndex((c) => c.op === "driveAction");
    expect(detect).toBeGreaterThanOrEqual(0);
    expect(drive).toBeGreaterThan(detect);
    const lastDetectBeforeDrive = d.calls.slice(0, drive).reverse().find((c) => c.op === "detectStates");
    expect(lastDetectBeforeDrive).toEqual({ op: "detectStates", held: "default" });
  });

  test("a state with no arrival action from what the page holds and no navigate step is a typed collection failure of that cell (state-unreachable), never a search and never a crash of the run (R2 / ADR-0094:D4)", async () => {
    const b = controlsBinding({ actions: [] });
    const d = driverDouble(b);
    const report = unwrap(await runMatrix(plan(b), d.driver));
    expect(report.collection_failures.map((f) => ({ state_id: f.state_id, reason: f.reason }))).toEqual([{ state_id: "advanced", reason: UnverifiedReason.StateUnreachable }]);
    // the other cells still complete in the same run
    expect(report.captures.map((c) => c.state_id)).toEqual(["default", "default"]);
    expect(d.calls.filter((c) => c.op === "driveAction")).toEqual([]);
  });
});

// ---------------------------------------------------------------- KTD9: transitions

describe("runMatrix — transition captures are independently reset and the reloads are counted apart (KTD9)", () => {
  test("one declared transition from `default` gets an independent clean source load", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE)] }), d.driver));
    expect(d.loads()).toBe(2);
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 1, step_resets: 0 });
    const t = d.calls.find((c) => c.op === "captureTransition");
    expect(t).toEqual({ op: "captureTransition", transition: ADVANCE, held: "default" });
  });

  test("a load-held `from` state (no arrival action) is awaited after the reset BEFORE the page is read for it — a clean load settles asynchronously (SIS-1322)", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE)] }), d.driver));
    const reset = d.calls.findIndex((c, i) => c.op === "goto" && i > d.calls.findIndex((x) => x.op === "capture"));
    expect(reset).toBeGreaterThan(-1);
    const after = d.calls.slice(reset + 1);
    const awaitFrom = after.findIndex((c) => c.op === "awaitRequestedState" && c.state_id === "default");
    const detect = after.findIndex((c) => c.op === "detectStates");
    expect({ awaited_before_detect: awaitFrom > -1 && awaitFrom < detect }).toEqual({ awaited_before_detect: true });
  });

  test("two declared transitions from the same `from` state each re-establish `from` independently", async () => {
    const b = controlsBinding({ actions: [...controlsBinding().actions, { action_id: "advance-2", action: { kind: ActionKind.Keys, keys: "Enter", subject: "control" }, expected_after_state: "advanced" }] });
    const second: TransitionRef = { from: "default", action_id: "advance-2", to: "advanced" };
    const d = driverDouble(b);
    const report = unwrap(await runMatrix(plan(b, { transitions: [at(ADVANCE), at(second)] }), d.driver));
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 2, step_resets: 0 });
    expect(d.loads()).toBe(3);
    const resets = d.calls.filter((c) => c.op === "goto").map((c) => (c.op === "goto" ? c.target.fixture_id : ""));
    expect(resets).toEqual(["faithful", "faithful", "faithful"]);
    const transitions = d.calls.filter((c) => c.op === "captureTransition");
    expect(transitions.map((c) => (c.op === "captureTransition" ? c.held : ""))).toEqual(["default", "default"]);
  });

  test("a transition required for both viewport classes is captured once at each concrete viewport", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE, MOBILE), at(ADVANCE, DESKTOP)] }), d.driver));
    expect(report.page_loads.transition_resets).toBe(2);
    const calls = d.calls;
    const captures = calls.flatMap((call, index) => call.op === "captureTransition"
      ? [{ held: call.held, viewport: [...calls.slice(0, index)].reverse().find((x) => x.op === "setViewportSize") }]
      : []);
    expect(captures).toEqual([
      { held: "default", viewport: { op: "setViewportSize", viewport: MOBILE } },
      { held: "default", viewport: { op: "setViewportSize", viewport: DESKTOP } },
    ]);
  });
});

// ---------------------------------------------------------------- R4: per-capture wall time

describe("runMatrix — the report carries wall time per capture (R4 / D6)", () => {
  test("every capture's wall_ms is the driver's measured value for that cell", async () => {
    const d = driverDouble(controlsBinding(), { wall_ms: (cell) => (cell.state_id === "advanced" ? 700 : 300) });
    const report = unwrap(await runMatrix(plan(controlsBinding(), { viewports: [MOBILE] }), d.driver));
    expect(report.captures.map((c) => ({ state_id: c.state_id, wall_ms: c.wall_ms }))).toEqual([
      { state_id: "default", wall_ms: 300 },
      { state_id: "advanced", wall_ms: 700 },
    ]);
  });
});

// ---------------------------------------------------------------- SIS-1816 KTD10: text sizes in the loop

// NOTE SIS-1816 (implementer wiring tests, plan-0649 U7): the loop's order over text sizes, through the recording
// double. A size holds across reloads, so where the loop returns to 16 is the contract, not a detail.
describe("runMatrix — text sizes are applied in the loop, without a reload, and returned to 16 (ADR-0094:D54 / KTD10)", () => {
  const key = (viewport: Viewport, text_size_px = 16) => ({ viewport, text_size_px });
  const sizeCalls = (calls: readonly DriverCall[]) => calls.flatMap((c) => (c.op === "setTextSize" ? [c.text_size_px] : []));
  const cells = (report: MatrixReport) => report.captures.map((c) => `${c.state_id}|${c.viewport.w}@${c.text_size_px}`);

  test("a plan holding only 16 never calls setTextSize", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE)] }), d.driver));
    expect(sizeCalls(d.calls)).toEqual([]);
  });

  test("16 is captured first, wide → narrow, then each other size; the size is back at 16 before the next state is reached; no capture reloads", async () => {
    const b = controlsBinding();
    const d = driverDouble(b);
    const matrix = matrixPlanOf(b, { states: [{ state_id: "default", captures: [key(MOBILE), key(DESKTOP), key(MOBILE, 20), key(DESKTOP, 20)] }, { state_id: "advanced", captures: [key(MOBILE), key(DESKTOP)] }], transitions: [] });
    const report = unwrap(await runMatrix(matrix, d.driver));
    expect(cells(report)).toEqual(["default|1280@16", "default|375@16", "default|1280@20", "default|375@20", "advanced|1280@16", "advanced|375@16"]);
    expect(sizeCalls(d.calls)).toEqual([20, 16]);
    const back = d.calls.findIndex((c) => c.op === "setTextSize" && c.text_size_px === 16);
    const arrive = d.calls.findIndex((c) => c.op === "driveAction" && c.action_id === "advance");
    expect(back).toBeGreaterThan(-1);
    expect(arrive).toBeGreaterThan(back);
    expect(d.loads()).toBe(1);
  });

  test("a hover state is re-arrived after a size change at the same viewport", async () => {
    const b = controlsBinding();
    const hoverBinding: Binding = {
      ...b,
      states: [...b.states, { state_id: "hovered", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "faithful" }], readiness: { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 }, confirmation: { subject: "control", count: 1 } }],
      actions: [...b.actions, { action_id: "hover-control", action: { kind: ActionKind.Hover, subject: "control" }, expected_after_state: "hovered" }],
    };
    const d = driverDouble(hoverBinding);
    unwrap(await runMatrix(matrixPlanOf(hoverBinding, { states: [{ state_id: "hovered", captures: [key(DESKTOP), key(DESKTOP, 20)] }], transitions: [] }), d.driver));
    const hovers = d.calls.flatMap((c, i) => (c.op === "driveAction" && c.action_id === "hover-control" ? [i] : []));
    expect(hovers).toHaveLength(2);
    expect(hovers[1]!).toBeGreaterThan(d.calls.findIndex((c) => c.op === "setTextSize" && c.text_size_px === 20));
  });

  test("a transition planned at 20 is reset at 16, and 20 is applied after its source state is re-established", async () => {
    const b = controlsBinding();
    const d = driverDouble(b);
    const matrix = matrixPlanOf(b, { states: [{ state_id: "default", captures: [key(MOBILE), key(MOBILE, 20)] }], transitions: [{ transition: ADVANCE, captures: [key(MOBILE, 20)] }] });
    const report = unwrap(await runMatrix(matrix, d.driver));
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 1, step_resets: 0 });
    expect(sizeCalls(d.calls)).toEqual([20, 16, 20]);
    const sizes = d.calls.flatMap((c, i) => (c.op === "setTextSize" ? [i] : []));
    const reset = d.calls.findIndex((c, i) => c.op === "goto" && i > sizes[0]!);
    const captured = d.calls.findIndex((c) => c.op === "captureTransition");
    expect({ back_to_16_before_reset: sizes[1]! < reset, size_after_reset: sizes[2]! > reset && sizes[2]! < captured }).toEqual({ back_to_16_before_reset: true, size_after_reset: true });
  });

  test("a capture at another size has its own screenshot name and is checked against the per-capture budget like any other (ADR-0092:D6)", () => {
    expect(screenshotName("default", DESKTOP, [MOBILE, DESKTOP])).toBe("screenshot-default-desktop.png");
    expect(screenshotName("default", DESKTOP, [MOBILE, DESKTOP], 20)).toBe("screenshot-default-desktop-text20.png");
    const slow = checkBudget({ captures: [{ state_id: "default", viewport: DESKTOP, text_size_px: 16, wall_ms: 100 }, { state_id: "default", viewport: DESKTOP, text_size_px: 20, wall_ms: 3001 }], wall_ms: 3101 }, { capture_ms: 3000, run_ms: null });
    expect(slow.ok ? undefined : slow.error).toEqual({ kind: BudgetKind.Capture, state_id: "default", viewport: DESKTOP, text_size_px: 20, wall_ms: 3001, budget_ms: 3000 });
  });

  test("a failure is recorded per (state, size): the failure at 20 is kept beside the one at 16", async () => {
    const b = controlsBinding({ actions: [] });
    const d = driverDouble(b);
    const report = unwrap(await runMatrix(matrixPlanOf(b, { states: [{ state_id: "advanced", captures: [key(MOBILE), key(DESKTOP), key(MOBILE, 20)] }], transitions: [] }), d.driver));
    expect(report.collection_failures.map((f) => `${f.state_id}@${f.text_size_px ?? 16}`)).toEqual(["advanced@16", "advanced@20"]);
  });
});

// ---------------------------------------------------------------- TP3: budgets

describe("checkBudget — a capture or a run over budget is a typed failure, never a slow success (R4 / C7 / C8 / AC9 / KTD7)", () => {
  const report = (wall: readonly number[], total: number) => ({ captures: wall.map((wall_ms, i) => ({ state_id: `s${i}`, viewport: MOBILE, wall_ms })), wall_ms: total });

  test("a 3 001 ms capture under a 3 000 ms per-capture budget → Err(kind capture) naming the capture; the exit code for it is 6", () => {
    const res = checkBudget(report([100, 3001], 4000), { capture_ms: 3000, run_ms: null });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toEqual({ kind: BudgetKind.Capture, state_id: "s1", viewport: MOBILE, wall_ms: 3001, budget_ms: 3000 });
    expect(ExitCode.BudgetExceeded).toBe(6);
  });

  test("a 15 001 ms run under a 15 000 ms run budget → Err(kind run) even when every capture is within its own budget", () => {
    const res = checkBudget(report([2000, 2000, 2000], 15001), { capture_ms: 3000, run_ms: 15000 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toEqual({ kind: BudgetKind.Run, wall_ms: 15001, budget_ms: 15000 });
  });

  test("a run exactly at the limit is within budget (just-inside boundary): capture 3 000 / run 15 000 → Ok", () => {
    expect(checkBudget(report([3000, 3000], 15000), { capture_ms: 3000, run_ms: 15000 }).ok).toBe(true);
  });

  test("only loads strictly over the page limit fail, including a slow edit reload", () => {
    const load = { state_id: "default", fixture_id: "controls", viewport: MOBILE, wall_ms: 500, explicit: true };
    expect(slowPageLoad([load], 500)).toBeUndefined();
    expect(slowPageLoad([{ ...load, wall_ms: 501, phases_ms: { "dvl:mounted": 480, load_event: 77 } }], 500))
      .toContain("load_event=77ms, dvl:mounted=480ms");
    expect(slowPageLoad([load, { ...load, wall_ms: 501, edit_id: "border" }], 500)).toMatch(/during edit border took 501 ms.*1 of 2/);
  });

  test("absent budgets → no check: the calibration pack's 4 000 ms deliberate timeouts pass through (KTD7 / KTD10 negative control)", () => {
    expect(checkBudget(report([4000, 61000], 120000), { capture_ms: null, run_ms: null }).ok).toBe(true);
  });

  test("the per-capture budget alone catches a slow capture inside a fast run; the run budget alone catches a slow run of fast captures", () => {
    expect(checkBudget(report([3001], 3001), { capture_ms: 3000, run_ms: null }).ok).toBe(false);
    expect(checkBudget(report([100, 100], 15001), { capture_ms: null, run_ms: 15000 }).ok).toBe(false);
    expect(checkBudget(report([100, 100], 15001), { capture_ms: 3000, run_ms: null }).ok).toBe(true);
  });

  test("the exit-code vocabulary: 0 pass · 1 not all pass · 2 blocked · 3 producer unavailable · 5 usage · 6 budget-exceeded; 4 (refused overwrite) is retired (KTD4)", () => {
    expect({ Ok: ExitCode.Ok, RowsNotAllPassing: ExitCode.RowsNotAllPassing, Blocked: ExitCode.Blocked, ProducerUnavailable: ExitCode.ProducerUnavailable, Usage: ExitCode.Usage, BudgetExceeded: ExitCode.BudgetExceeded }).toEqual({ Ok: 0, RowsNotAllPassing: 1, Blocked: 2, ProducerUnavailable: 3, Usage: 5, BudgetExceeded: 6 });
    expect(Object.values(ExitCode)).not.toContain(4);
    expect("RefusedOverwrite" in ExitCode).toBe(false);
  });
});

// ---------------------------------------------------------------- TP4: the summary writer

const SHA = (c: string) => c.repeat(64);

function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    head: { commit: "e".repeat(40), dirty: false },
    inputs: { contract_version: "1", binding_version: "b".repeat(64), profile_version: "1", obligation_list_ref: "obligations.json" },
    served: { asset_identity: { js: "main-1a2b3c4d.js", css: "main-5e6f7a8b.css", source_commit: "e".repeat(40), source_diff_sha256: SHA("0") } },
    fixtures: [{ id: "faithful", files: [{ path: "faithful.html", sha256: SHA("1") }] }],
    captures: [{ state_id: "default", viewport: MOBILE, wall_ms: 120, screenshot: "screenshot-default-mobile.png", screenshot_sha256: SHA("2") }],
    rows: [],
    matrix: { entries: [], healthy_not_passing: [], build_identities: [], fixture_hashes_by_class: { healthy: [], "induced-fault": [], unverified: [] }, inconsistent: [] },
    run_diagnostics: [],
    reconciliation: { obligations_in: 0, rows_out: 0, missing: [], unlisted: [] },
    costs: { captures: 1, wall_ms: 120, files: 2, bytes: 4096, page_loads: { state_matrix: 1, transition_resets: 0 } },
    budget: { capture_ms: 3000, run_ms: 15000, ok: true },
    ...overrides,
  } as RunSummary;
}

describe("writeSummary — one summary file, decodable, nothing else (R5 / R6 / C4 / 5.1)", () => {
  test("writes exactly `design-verify.json` into the out dir (no rows.json, report.md, dependencies.json, packets/, or temp residue) and the file decodes to the 5.1 shape", () => {
    const out = mkdtempSync(join(tmpdir(), "dv-summary-"));
    writeSummary(out, summary());
    expect(readdirSync(out)).toEqual(["design-verify.json"]);
    const decoded = decodeRunSummary(JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.served.asset_identity.js).toBe("main-1a2b3c4d.js");
    expect(decoded.value.fixtures[0]?.files[0]?.sha256).toBe(SHA("1"));
    expect(decoded.value.captures[0]?.screenshot_sha256).toBe(SHA("2"));
    expect(decoded.value.costs.page_loads).toEqual({ state_matrix: 1, transition_resets: 0 });
  });

  test("a second write into the same out dir replaces the first — last run wins, there is no archive (ADR-0092:D1 / KTD4)", () => {
    const out = mkdtempSync(join(tmpdir(), "dv-summary-"));
    writeSummary(out, summary({ costs: { captures: 1, wall_ms: 120, files: 2, bytes: 1, page_loads: { state_matrix: 1, transition_resets: 0 } } }));
    writeSummary(out, summary({ costs: { captures: 1, wall_ms: 999, files: 2, bytes: 1, page_loads: { state_matrix: 1, transition_resets: 0 } } }));
    expect(readdirSync(out)).toEqual(["design-verify.json"]);
    expect((JSON.parse(readFileSync(join(out, "design-verify.json"), "utf8")) as RunSummary).costs.wall_ms).toBe(999);
    expect(existsSync(join(out, "design-verify.json.tmp"))).toBe(false);
  });
});

// SIS-1318 landing — a shared product contract carries every consumer's transitions; a run drives only the
// ones a LISTED obligation can consume (each other one costs a document reload per class and feeds no row).
describe("plannedTransitions — only transitions a listed obligation cites, from a requested state", () => {
  test("a C19 transition rule is planned when C19 is listed and its from-state requested; dropped when unlisted or not requested", async () => {
    const { rowsStableRule, obligationsFor } = await import("../core/test-support");
    const rule = rowsStableRule();
    const listed = obligationsFor(["DSB-9200:C19"]);
    const unlisted = obligationsFor(["DSB-9200:C7"]);
    const viewports = [{ w: 375, h: 812 }, { w: 1280, h: 720 }];
    expect([...plannedTransitions([rule], listed, ["default"], viewports).keys()]).toEqual(["default|advance|advanced|mobile"]);
    expect(plannedTransitions([rule], unlisted, ["default"], viewports).size).toBe(0);
    expect(plannedTransitions([rule], listed, ["advanced"], viewports).size).toBe(0);
  });

  // 2026-11-24 — keyed by the class, the last requested width of a class replaced the others' capture.
  test("two requested widths of one class are two transitions", async () => {
    const { rowsStableRule, obligationsFor } = await import("../core/test-support");
    const planned = plannedTransitions([rowsStableRule()], obligationsFor(["DSB-9200:C19"]), ["default"], [{ w: 375, h: 812 }, { w: 767, h: 812 }, { w: 1280, h: 720 }]);
    expect([...planned.values()].map((t) => t.viewport.w)).toEqual([375, 767]);
  });
});

describe("screenshotName — one file per capture", () => {
  test("the class alone while the run has one width of it; the size too when it has several", () => {
    const desktop = { w: 1280, h: 720 };
    const narrow = { w: 768, h: 1024 };
    const mobile = { w: 375, h: 812 };
    expect(screenshotName("default", desktop, [mobile, desktop])).toBe("screenshot-default-desktop.png");
    const requested = [mobile, desktop, narrow];
    expect(requested.map((v) => screenshotName("default", v, requested))).toEqual(["screenshot-default-mobile.png", "screenshot-default-desktop-1280x720.png", "screenshot-default-desktop-768x1024.png"]);
  });
});


test("a stalled state detector aborts the matrix before any capture; a healthy matrix still completes", async () => {
  const binding = controlsBinding();
  const stuck = driverDouble(binding);
  stuck.driver.detectStates = () => new Promise(() => {});
  const result = await runMatrix(plan(binding), withDriverDeadlines(stuck.driver, 25));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.message).toContain("state detection");
  expect(stuck.calls.some((call) => call.op === "capture")).toBe(false);
  const healthy = driverDouble(binding);
  const normal = await runMatrix(plan(binding), withDriverDeadlines(healthy.driver, 25));
  expect(normal.ok).toBe(true);
  if (normal.ok) expect(normal.value.captures.length).toBe(4);
}, 5000);


describe("bounded viewport workers", () => {
  test("isolated pages overlap stability waits without expanding the page pool", () => {
    const policy = { cpu: 18, usesLocators: true, mounts: false, independent: true };
    expect(browserLimits(policy)).toEqual({ pages: 12, measure: 12 });
    expect(browserLimits({ ...policy, independent: false })).toEqual({ pages: 12, measure: 6 });
    expect(browserLimits({ ...policy, mounts: true })).toEqual({ pages: 8, measure: 6 });
    expect(browserLimits({ ...policy, mounts: true, independent: false })).toEqual({ pages: 7, measure: 6 });
    expect(browserLimits({ ...policy, usesLocators: false })).toEqual({ pages: 24, measure: 24 });
    expect(browserLimits({ ...policy, cpu: 2 })).toEqual({ pages: 2, measure: 2 });
  });
  test("independent fixture jobs preserve every key, with a fresh load per transition", () => {
    const binding = controlsBinding();
    const viewport = { w: 375, h: 812 };
    const plan = uniformMatrixPlan({ binding, states: ["default", "advanced"], viewports: [viewport, { w: 767, h: 812 }],
      transitions: [{ transition: { from: "default", to: "advanced", action_id: "advance" }, viewport }] });
    expect(fixtureJobs(plan)).toBeUndefined();
    const jobs = fixtureJobs({ ...plan, binding: { ...binding, states: binding.states.map(s => ({ ...s, setup: [{ kind: SetupStepKind.Navigate, fixture_id: "controls" }] })) } });
    // Screenshots can reset scroll and resize the page. Drive an action on a fresh load.
    expect(jobs).toHaveLength(3);
    expect(jobs?.map(job => job.states[0]?.captures.length)).toEqual([2, 2, 0]);
    expect(jobs?.filter(job => job.transitions.length).every(job => job.states.every(s => s.captures.length === 0))).toBe(true);
    expect(jobs?.[0]?.arrival_viewport).toEqual({ w: 767, h: 812 });
    expect(jobs?.flatMap(j => j.transitions)).toEqual([...plan.transitions]);
    expect(jobs?.flatMap(j => j.states.flatMap(s => s.captures))).toEqual(plan.states.flatMap(s => s.captures));
  });
  test("all served applications with explicit acknowledgement stagger hydration, even without a harness", async () => {
    const { schedulesHydration } = await import("./run-command");
    const binding = controlsBinding();
    const app = controlsBinding({ states: binding.states.map(state => ({
      ...state, readiness: { policy_id: "app-ack-stable:v1", timeout_ms: 5000 },
    })) });
    const served = { base_url: "https://example.test" };
    expect(schedulesHydration(served, app)).toBe(true);
    expect(schedulesHydration({ harness: "app.ts" }, app)).toBe(true);
    expect(schedulesHydration({}, app)).toBe(false);
    expect(schedulesHydration(served, binding)).toBe(false);
  });

  test("during hydration only one screenshot-free edit tab may start, and measurements continue", async () => {
    const { browserQueues } = await import("./browser-scheduler");
    const queues = browserQueues({ cpu: 18, mounts: true, independent: false, usesLocators: true });
    const { navigate, measure } = queues.forPage("clean");
    const gate = Promise.withResolvers<void>();
    const calls: string[] = [];
    const loading = navigate(() => gate.promise);
    const tab = queues.forPage("clean").provision(async () => { calls.push("tab"); });
    const edit = queues.forPage("ordered-edit").provision(async () => { calls.push("first"); await gate.promise; });
    const second = queues.forPage("ordered-edit").provision(async () => { calls.push("second"); });
    await measure(async () => { calls.push("measure"); });
    const during = [...calls];
    gate.resolve();
    await Promise.all([loading, tab, edit, second]);
    expect(during).toEqual(["first", "measure"]);
    expect(calls.slice(2).sort()).toEqual(["second", "tab"]);
  });

  test("navigation deadlines start only after admission to the load queue", async () => {
    const queue = browserQueue(1);
    const gate = Promise.withResolvers<void>();
    const busy = queue(() => gate.promise);
    const { driver, calls } = driverDouble(controlsBinding(), { landing_state: "default" });
    const bounded = withDriverDeadlines(driver, 10, 0, { navigate: queue });
    const waiting = bounded.goto({ fixture_id: "controls", harness_id: null }, "default");
    await Bun.sleep(0);
    const startedEarly = calls.some(call => call.op === "goto");
    gate.resolve();
    await Promise.all([busy, waiting]);
    expect(startedEarly).toBe(false);
    expect(calls.filter(call => call.op === "goto")).toHaveLength(1);
  });

  test("a busy measurement can overlap preparation but queues the next capture before its deadline starts", async () => {
    const measure = browserQueue(1);
    const gate = Promise.withResolvers<void>();
    const occupied = measure(() => gate.promise);
    const { driver } = driverDouble(controlsBinding(), { landing_state: "default" });
    const calls: string[] = [];
    const bounded = withDriverDeadlines({
      ...driver,
      prepare: async () => { calls.push("setup"); return { ok: true, value: undefined }; },
      capture: async () => { calls.push("capture"); return { wall_ms: 0 }; },
    }, 20, 0, { measure, interact: browserQueue(1) });
    const cell = { state_id: "default", viewport: MOBILE, text_size_px: 16, load_identity: 1, scroll_holds: [] };
    // Check when the timer is armed without sleeping through six full phases.
    const timers = spyOn(globalThis, "setTimeout");
    const capture = bounded.capture(cell);
    try {
      await bounded.prepare!([]);
      expect(calls).toEqual(["setup"]);
      expect(timers.mock.calls.map(call => call[1])).toEqual([1020]);
      gate.resolve();
      await Promise.all([occupied, capture]);
      expect(calls).toEqual(["setup", "capture"]);
      expect(timers.mock.calls.map(call => call[1])).toEqual([1020, 6 * 1020]);
    } finally {
      gate.resolve();
      timers.mockRestore();
    }
  });

  test("the browser queue bounds concurrent work and starts multi-width jobs first", async () => {
    const schedule = browserQueue(2);
    const started: number[] = [];
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const jobs = [0, 1, 2, 3, 4].map(id => schedule(async () => {
      started.push(id);
      peak = Math.max(peak, ++active);
      await gate;
      active--;
    }, id === 2 || id === 4));
    await Bun.sleep(0);
    const first = [...started];
    release();
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(first).toEqual([2, 4]);
    expect(started).toEqual([2, 4, 0, 1, 3]);
  });
  test("state checks prefer dedicated captures while transition checks keep both action samples", () => {
    const transition = stableCapture();
    const dedicated = {
      ...transition.after, snapshot_id: "dedicated",
      subjects: [subject("control", [element({ rect: { x: 0, y: 0, width: 64, height: 20 } })])],
    };
    const binding = controlsBinding();
    const obligations = obligationsFor(["DSB-9200:C5", "DSB-9200:C19"]);
    const program = programFor([controlHeightRule({ applicability: applicabilityMobile("stable", "advanced") }), rowsStableRule()], { binding, obligations });
    const verdicts = (parts: Parameters<typeof stateSnapshots>[0]) => {
      const result = evaluate({
        run_id: "test", engine_version: "1", binding, program, obligations, pinned_document: "stable",
        snapshots: stateSnapshots(parts), transitions: parts.flatMap(p => p.transitions),
        requested_states: ["default", "advanced"], requested_viewports: [MOBILE],
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.value.instances.map(i => [i.source_obligation_id, i.state]);
    };
    // A transition reached a healthy control, but the subsequent state setup shrank it.
    const action = { snapshots: [], transitions: [transition] };
    const state = { snapshots: [dedicated], transitions: [] };
    const expected = [["DSB-9200:C5", "fail"], ["DSB-9200:C19", "pass"]];
    expect(verdicts([{ snapshots: [dedicated], transitions: [transition] }])).toEqual(expected);
    expect(verdicts([action, state])).toEqual(expected);
    expect(verdicts([state, action])).toEqual(expected);
    expect(verdicts([action])).toEqual([["DSB-9200:C5", "pass"], ["DSB-9200:C19", "pass"]]);
  });

  test.each([{ canHold: true }, { canHold: false }])("an isolated action restores its setup scroll after confirmation (can hold = $canHold)", async ({ canHold }) => {
    const binding = controlsBinding();
    const work = plan(binding, {
      states: ["default"], viewports: [MOBILE], transitions: [at(ADVANCE)],
      setup: [{ name: "open", state_id: "default", mode: "isolated", steps: [{ kind: "scroll", position: "end", target: { locator: "#list", first: false }, guards: [], line: 2 }] }],
    });
    const job = fixtureJobs(work)!.find(job => job.transitions.length)!;
    let offset = 0;
    const captures: number[] = [];
    const report = unwrap(await runMatrix(job, {
      ...driverDouble(binding).driver,
      async prepare() { offset = 80; return { ok: true, value: undefined }; },
      async awaitRequestedState() { offset = 0; },
      async holdScroll() {
        if (!canHold) return { ok: false, error: "lost endpoint" };
        offset = 80;
        return { ok: true, value: undefined };
      },
      async captureTransition() { captures.push(offset); },
    }, undefined, true));
    expect(captures).toEqual(canHold ? [80] : []);
    if (canHold) expect(report.collection_failures).toEqual([]);
    else expect(report.collection_failures).toMatchObject([{ state_id: "default|advance", text_size_px: 16, reason: UnverifiedReason.StateUnreachable, detail: expect.stringContaining("lost endpoint") }]);
  });

  test.each(["check", "run"])("%s rejects duplicate state IDs before scheduling jobs with the same screenshot path", async command => {
    let diagnostic = "";
    const status = await main([
      command, "--contract", "missing.dvl", "--profile", "profile.json", "--obligations", "obligations.json",
      "--viewport", "375x812", "--state", "default, default", ...(command === "run" ? ["--fixture", "faithful"] : []),
    ], { cwd: process.cwd(), stdout: () => {}, stderr: text => { diagnostic += text; } });
    expect(status).toBe(ExitCode.Usage);
    expect(diagnostic).toContain("duplicate state");
  });

  test("an isolated action edits its confirmed source exactly once and supplies no fingerprint vote", async () => {
    const binding = controlsBinding();
    const plan = uniformMatrixPlan({ binding, states: ["default"], viewports: [MOBILE], transitions: [at(ADVANCE)] });
    const job = fixtureJobs(plan)!.find(job => job.transitions.length)!;
    const d = driverDouble(binding);
    const report = unwrap(await runMatrix(job, d.driver, editHooksOn(d, "default"), true));
    expect(opsOf(logOf(d))).toEqual(["goto", "apply", "captureTransition"]);
    expect(report.edit).toBeUndefined();
    expect(report.page_loads).toEqual({ state_matrix: 0, transition_resets: 1, step_resets: 0 });

    const missing = driverDouble(binding);
    const failure = unwrap(await runMatrix(job, missing.driver, editHooksOn(missing, "default", { confirmed: false }), true));
    expect(failure.edit?.kind).toBe(EditReachKind.Unreached);
    expect(opsOf(logOf(missing))).toEqual(["goto"]);
  });
  test("a single state job pairs the same widths in the same order on clean and edited pages", async () => {
    const binding = controlsBinding();
    const middle = { w: 768, h: 1024 };
    const plan = uniformMatrixPlan({ binding, states: ["default"], viewports: [MOBILE, middle, DESKTOP], transitions: [] });
    const [job] = fixtureJobs(plan)!;
    const clean = unwrap(await runMatrix(job!, driverDouble(binding).driver, undefined, true));
    const d = driverDouble(binding);
    const edited = unwrap(await runMatrix(job!, d.driver, editHooksOn(d, "default"), true));
    const ordered = [DESKTOP, middle, MOBILE];
    expect(clean.captures.map(c => c.viewport)).toEqual(ordered);
    expect(edited.captures.map(c => c.viewport)).toEqual(ordered);
    expect(edited.edit).toEqual({ kind: EditReachKind.Applied, fingerprints: ordered.map(viewport => ({
      viewport, text_size_px: 16, before: "fp", after: "fp",
    })) });
  });
  test("a comparison job never votes on whether a different job reached its edit", async () => {
    const binding = controlsBinding();
    const plan = uniformMatrixPlan({ binding, states: ["default"], viewports: [{ w: 375, h: 812 }], transitions: [] });
    const result = await runMatrix(plan, driverDouble(binding).driver, {
      state_id: "advanced", confirmed: async () => true, fingerprint: async () => ({ ok: true, value: "clean" }),
      apply: async () => { throw Error("comparison must stay clean"); }, reconfirm: async () => {},
    }, true);
    if (!result.ok) throw Error(result.error.message);
    expect(result.value.captures).toHaveLength(1);
    expect(result.value.edit).toBeUndefined();
  });
  test("two lanes partition the whole matrix, keep state order, and keep same-class screenshot writers together", () => {
    const binding = controlsBinding();
    const plan: MatrixPlan = uniformMatrixPlan({ binding, states: ["default", "advanced"], viewports: [{ w: 375, h: 812 }, { w: 1280, h: 720 }, { w: 400, h: 800 }], transitions: [{ transition: { from: "default", to: "advanced", action_id: "advance" }, viewport: { w: 375, h: 812 } }] });
    expect(matrixGroups(plan, 1)).toEqual([plan]);
    const groups = matrixGroups(plan, 2);
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.viewports.map((v) => v.w))).toEqual([[1280], [375, 400]]);
    expect(groups.every((group) => group.states === plan.states)).toBe(true);
    expect(groups.flatMap((group) => group.transitions)).toEqual([...plan.transitions]);
  });
  test("each lane reaches action-dependent states and runs only its transitions", async () => {
    const binding = controlsBinding();
    const plan: MatrixPlan = uniformMatrixPlan({ binding, states: ["default", "advanced"], viewports: [{ w: 1280, h: 720 }, { w: 375, h: 812 }], transitions: [] });
    const outcomes = await Promise.all(matrixGroups(plan, 2).map(async (group) => {
      const double = driverDouble(binding);
      const result = await runMatrix(group, double.driver);
      expect(double.contexts()).toBe(1);
      expect(double.loads()).toBe(1);
      expect(double.calls.filter((call) => call.op === "awaitRequestedState").every((call) => call.op === "awaitRequestedState" && call.state_id === call.held)).toBe(true);
      return result;
    }));
    expect(outcomes.every((result) => result.ok && result.value.collection_failures.length === 0)).toBe(true);
  });
});


test("worker failure waits for peer cleanup and never exceeds two active lanes", async () => {
  const plan: MatrixPlan = uniformMatrixPlan({ binding: controlsBinding(), states: ["default"], viewports: [{ w: 1280, h: 720 }, { w: 375, h: 812 }], transitions: [] });
  let releasePeer!: () => void;
  const held = new Promise<void>((resolve) => { releasePeer = resolve; });
  let active = 0;
  let peak = 0;
  let settled = false;
  let closed = 0;
  const failure = new Error("stalled desktop");
  const pending = collectMatrixGroups(plan, 2, async (group) => {
    peak = Math.max(peak, ++active);
    try {
      if (group.viewports[0]!.w === 1280) throw failure;
      await held;
      return "mobile evidence";
    } finally { active--; closed++; }
  }).catch((error) => { settled = true; return error; });
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(active).toBe(1);
  expect(peak).toBeLessThanOrEqual(2);
  releasePeer();
  expect(await pending).toBe(failure);
  expect(closed).toBe(2);
  expect(active).toBe(0);
});


test("fault-injected matrices retain one witness lane with two requested workers", () => {
  const binding = controlsBinding();
  binding.states[0] = { ...binding.states[0]!, setup: [...binding.states[0]!.setup, { kind: SetupStepKind.Fault, trigger_id: "worker-abort" }] };
  const plan: MatrixPlan = uniformMatrixPlan({ binding, states: ["default"], viewports: [{ w: 1280, h: 720 }, { w: 375, h: 812 }], transitions: [] });
  expect(matrixGroups(plan, 2)).toEqual([plan]);
});

// proves ADR-0094:D81 (the records are the fixture's tables, which the engine receives as input) / ADR-0092:D4 (read from
//        the fixture-mount payload the run already fetches) · plan-0650 U8 / KTD8
// Plausible violator: a payload with no `tables` read as `{}`, so every key reports `key:no-record` instead of the
// one `key:records-unavailable` (KTD8 / U8 pitfall).
describe("fixture tables — taken from the fixture payload's rows.tables (ADR-0094:D81 / ADR-0092:D4 / plan-0650 KTD8)", () => {
  const messages = [{ call_id: "k1", body: "{}" }];
  test("the endpoint payload's rows.tables are the fixture's tables, verbatim", () => {
    expect(fixtureTablesOfPayload({ id: "code-conversation", rows: { tables: { messages } }, bodies: {}, manifest: {} })).toEqual({ messages });
  });
  test("an empty tables object is tables with no rows, not unavailable", () => {
    expect(fixtureTablesOfPayload({ rows: { tables: {} } })).toEqual({});
  });
  for (const [what, payload] of [
    ["no rows", { id: "f", manifest: {} }],
    ["rows with no tables", { rows: {} }],
    ["tables that is an array", { rows: { tables: [messages] } }],
    ["tables that is a string", { rows: { tables: "messages" } }],
    ["tables null", { rows: { tables: null } }],
    ["a payload that is not an object", "not json"],
  ] as const) {
    test(`${what}: records unavailable (undefined), never an empty table set`, () => {
      expect(fixtureTablesOfPayload(payload)).toBeUndefined();
    });
  }
});

// ================================================================ SIS-1818: data-change and scroll steps in the loop
// proves ADR-0094:D70 (a state's steps run after its arrival, in written order, before its confirmation; a transition
//        re-establishes a stepped `from` state by its arrival and then its steps) / ADR-0094:D67 (a failed step makes
//        every capture of its state `state-unreachable`, naming the step, the change and the page's error, and no
//        capture is taken under that label) / ADR-0094:D69 (the load identity is read when the arrival completes,
//        before the first step, and travels with each capture) / ADR-0094:D72 (a scroll is held before every capture
//        of its state, after that key's viewport and size change; a capture that cannot hold fails alone) /
//        ADR-0092:D17, ADR-0092:D18, ADR-0092:D19 (the three load kinds, the residue rule, and the order) /
//        ADR-0094:D27 (a plan with no step runs as today) · plan-0651 U2, U3 / KTD3, KTD5, KTD17
//
// NOTE test_writer (SIS-1818): the driver members these tests fix as the contract (the plan names them, not their
// shapes; these are the shapes the implementation must satisfy):
//   runStep(step: SetupStep): Promise<Result<StepReached, string>>
//     StepReached = { kind: "data-change" } | { kind: "scroll"; subject: string; offset: { x: number; y: number } }
//     Err carries the page's error text, which the failure's detail must contain.
//   loadIdentity(): Promise<number>                      — the document's performance.timeOrigin
//   holdScroll(holds: readonly ScrollHold[]): Promise<Result<void, string>>
//     ScrollHold = { subject: string; offset: { x: number; y: number } }
//   MatrixCell gains `load_identity: number` and `scroll_holds: readonly ScrollHold[]`.
//   PageLoads gains `step_resets: number`.
// The double models a page: a data-change step may move it into the state its change reveals (`reveals`), a step
// may fail (`fails`), and a step may reload the page itself (`reloads`), which renews the identity. Everything the
// loop asks is recorded in one ordered log so a test asserts ORDER, not counts alone.
type Offset = { readonly x: number; readonly y: number };
type ScrollHold = { readonly subject: string; readonly offset: Offset };
type StepJson = { readonly kind: string; readonly change_id?: string; readonly subject?: string; readonly dy?: number; readonly dx?: number };
type StepCell = MatrixCell & { readonly load_identity?: number; readonly scroll_holds?: readonly ScrollHold[] };
type StepCall =
  | DriverCall
  | { readonly op: "runStep"; readonly step: StepJson; readonly held: string }
  | { readonly op: "loadIdentity"; readonly value: number }
  | { readonly op: "holdScroll"; readonly holds: readonly ScrollHold[]; readonly viewport: Viewport }
  | { readonly op: "captureCell"; readonly cell: StepCell };

type StepDoubleOptions = {
  /** change_id → the state the page holds once that change has landed */
  readonly reveals?: Readonly<Record<string, string>>;
  /** step key (change id or subject) → the page's error; `nth` fails only that call of the step (1-based) */
  readonly fails?: Readonly<Record<string, { readonly error: string; readonly nth?: number }>>;
  /** change ids whose stand-in reloads the page while it applies (a new identity) */
  readonly reloads?: readonly string[];
  /** viewports at which a scroll cannot be held */
  readonly holdFailsAt?: readonly number[];
  readonly landing_state?: string;
  /** fixture id → the state a fresh load of it holds, when that is not the first state navigating to it */
  readonly lands_on?: Readonly<Record<string, string>>;
};

const stepKey = (step: StepJson): string => step.change_id ?? step.subject ?? step.kind;

function stepDouble(binding: Binding, opts: StepDoubleOptions = {}) {
  const base = driverDouble(binding, opts.landing_state === undefined ? {} : { landing_state: opts.landing_state });
  const log: StepCall[] = [];
  let identity = 1_000;
  let viewport: Viewport = { w: 0, h: 0 };
  let held = "";
  const stepRuns = new Map<string, number>();
  // NOTE The base double tracks the state the page holds; this wrapper mirrors it so a data-change can move it.
  const mirror = async <T>(call: () => Promise<T>): Promise<T> => {
    const before = base.calls.length;
    const out = await call();
    for (const c of base.calls.slice(before)) log.push(c);
    return out;
  };
  const b = base.driver;
  const driver = {
    newContext: () => mirror(() => b.newContext()),
    goto: async (target: Target, state: string) => {
      identity += 1;
      await mirror(() => b.goto(target as never, state));
      held = opts.lands_on?.[target.fixture_id] ?? binding.states.find((s) => s.setup.some((st) => st.kind === SetupStepKind.Navigate && st.fixture_id === target.fixture_id))?.state_id ?? opts.landing_state ?? "";
    },
    setViewportSize: async (v: Viewport) => {
      viewport = v;
      await mirror(() => b.setViewportSize(v));
    },
    setTextSize: (n: number) => mirror(() => b.setTextSize(n)),
    detectStates: async () => (held === "" ? [] : [held]),
    driveAction: async (action_id: string) => {
      await mirror(() => b.driveAction(action_id));
      held = binding.actions.find((a) => a.action_id === action_id)?.expected_after_state ?? held;
    },
    awaitRequestedState: async (state_id: string) => {
      log.push({ op: "awaitRequestedState", state_id, held });
    },
    capture: async (cell: MatrixCell) => {
      log.push({ op: "captureCell", cell: cell as StepCell });
      log.push({ op: "capture", state_id: cell.state_id, viewport: cell.viewport });
      if (held !== cell.state_id) return { wall_ms: 10, failure: { state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail: `requested state ${cell.state_id} is not held` } };
      return { wall_ms: 10 };
    },
    captureTransition: async (transition: TransitionRef) => {
      log.push({ op: "captureTransition", transition, held });
      held = transition.to;
    },
    runStep: async (step: StepJson) => {
      log.push({ op: "runStep", step, held });
      const key = stepKey(step);
      const n = (stepRuns.get(key) ?? 0) + 1;
      stepRuns.set(key, n);
      const failure = opts.fails?.[key];
      if (failure !== undefined && (failure.nth === undefined || failure.nth === n)) return { ok: false as const, error: failure.error };
      if (step.kind === "scroll") return { ok: true as const, value: { kind: "scroll" as const, subject: step.subject!, offset: { x: step.dx ?? 0, y: step.dy ?? 0 } } };
      if (opts.reloads?.includes(key)) identity += 1;
      const revealed = opts.reveals?.[key];
      if (revealed !== undefined) held = revealed;
      return { ok: true as const, value: { kind: "data-change" as const } };
    },
    loadIdentity: async () => {
      log.push({ op: "loadIdentity", value: identity });
      return identity;
    },
    holdScroll: async (holds: readonly ScrollHold[]) => {
      log.push({ op: "holdScroll", holds, viewport });
      if (opts.holdFailsAt?.includes(viewport.w)) return { ok: false as const, error: `offset could not be held at ${viewport.w}` };
      return { ok: true as const, value: undefined };
    },
  };
  return {
    driver: driver as unknown as MatrixDriver,
    log,
    loads: () => log.filter((c) => c.op === "goto").length,
    ops: (op: StepCall["op"]) => log.flatMap((c, i) => (c.op === op ? [i] : [])),
  };
}

const READY = { policy_id: "fonts-raf2-stable:v1", timeout_ms: 5000 } as const;
const navFaithful = { kind: SetupStepKind.Navigate, fixture_id: "faithful" } as const;
const dataChange = (change_id: string) => ({ kind: "data-change", change_id });
const scrollStep = (subject: string, dy: number, dx?: number) => (dx === undefined ? { kind: "scroll", subject, dy } : { kind: "scroll", subject, dy, dx });

/**
 * controlsBinding plus stepped states on the `faithful` document:
 * - `landed`: loads `faithful`, then applies change `c1` (no arrival action: the change reveals it);
 * - `landed-2`: loads `faithful`, then applies change `c2`;
 * - `scrolled`: reached from `default` by the `to-scrolled` click, then scrolls `scroller` by 240 and applies `c3`;
 * plus `other` on a second document and `scroller` as a `one` subject.
 */
function stepsMatrixBinding(extraStates: readonly unknown[] = []): Binding {
  const b = controlsBinding();
  return {
    ...b,
    subjects: [...b.subjects, { semantic_id: "scroller", locator: '[data-subject="scroller"]', expected_cardinality: { kind: "one" } }],
    states: [
      ...b.states,
      { state_id: "landed", setup: [navFaithful, dataChange("c1")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
      { state_id: "landed-2", setup: [navFaithful, dataChange("c2")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
      { state_id: "scrolled", setup: [scrollStep("scroller", 240), dataChange("c3")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
      { state_id: "other", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "other-doc" }], readiness: READY, confirmation: { subject: "control", count: 1 } },
      ...extraStates,
    ],
    actions: [...b.actions, { action_id: "to-scrolled", action: { kind: ActionKind.Click, subject: "control" }, expected_after_state: "scrolled" }],
  } as unknown as Binding;
}

const REVEALS = { c1: "landed", c2: "landed-2" } as const;
const stepsPlan = (binding: Binding, states: readonly string[], extra: Partial<Parameters<typeof uniformMatrixPlan>[0]> = {}): MatrixPlan =>
  uniformMatrixPlan({ binding, states, viewports: [MOBILE], transitions: [], ...extra });
const capturedStates = (report: MatrixReport) => report.captures.map((c) => c.state_id);
const runSteps = (log: readonly StepCall[]) => log.flatMap((c) => (c.op === "runStep" ? [stepKey(c.step)] : []));
const pageLoads = (report: MatrixReport) => report.page_loads as MatrixReport["page_loads"] & { readonly step_resets?: number };

describe("runMatrix — ADR-0094:D70: a state's steps run after its arrival, in written order, before its confirmation", () => {
  test("ADR-0094:D70: with an arrival action the order is load → drive the action → each step in written order → confirm → capture", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b);
    unwrap(await runMatrix(stepsPlan(b, ["default", "scrolled"]), d.driver));
    const drive = d.log.findIndex((c) => c.op === "driveAction" && c.action_id === "to-scrolled");
    const steps = d.ops("runStep");
    const confirm = d.log.findIndex((c) => c.op === "awaitRequestedState" && c.state_id === "scrolled");
    const capture = d.log.findIndex((c) => c.op === "capture" && c.state_id === "scrolled");
    expect(runSteps(d.log)).toEqual(["scroller", "c3"]);
    expect({ drive_before_steps: drive > -1 && drive < steps[0]!, steps_before_confirm: steps[1]! < confirm, confirm_before_capture: confirm < capture }).toEqual({ drive_before_steps: true, steps_before_confirm: true, confirm_before_capture: true });
  });

  test("ADR-0094:D70: without an arrival action, the loaded page takes the steps and then is confirmed — the state is captured, not refused for lacking an action", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed"]), d.driver));
    const step = d.ops("runStep")[0]!;
    const confirm = d.log.findIndex((c) => c.op === "awaitRequestedState" && c.state_id === "landed");
    expect(step).toBeGreaterThan(d.ops("goto")[0]!);
    expect(confirm).toBeGreaterThan(step);
    expect(capturedStates(report)).toEqual(["default", "landed"]);
    expect(report.collection_failures).toEqual([]);
  });

  test("ADR-0094:D70: navigate steps keep their meaning — they choose the document and are never sent to runStep", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    unwrap(await runMatrix(stepsPlan(b, ["default", "landed"]), d.driver));
    expect(d.log.filter((c) => c.op === "runStep").map((c) => (c.op === "runStep" ? c.step.kind : ""))).toEqual(["data-change"]);
  });

  test("ADR-0094:D27: a plan with no stepped state never calls runStep or holdScroll, and its other calls are today's", async () => {
    const b = stepsMatrixBinding();
    const stepped = stepDouble(b);
    const plain = driverDouble(b);
    const r1 = unwrap(await runMatrix(stepsPlan(b, ["default", "advanced"], { viewports: [MOBILE, DESKTOP] }), stepped.driver));
    const r2 = unwrap(await runMatrix(stepsPlan(b, ["default", "advanced"], { viewports: [MOBILE, DESKTOP] }), plain.driver));
    expect(stepped.ops("runStep")).toEqual([]);
    expect(stepped.ops("holdScroll")).toEqual([]);
    const oldOps = (log: readonly StepCall[]) => log.filter((c) => ["newContext", "goto", "setViewportSize", "setTextSize", "driveAction", "capture", "captureTransition"].includes(c.op));
    expect(oldOps(stepped.log)).toEqual(oldOps(plain.calls));
    expect(pageLoads(r1)).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
    expect(r1.captures).toEqual(r2.captures);
  });
});

describe("runMatrix — ADR-0094:D67: a failed step fails its whole state, and no capture is taken under its label", () => {
  const key = (viewport: Viewport, text_size_px = 16) => ({ viewport, text_size_px });

  test("ADR-0094:D67, ADR-0094:D5: a data-change the page refuses → one state-unreachable failure per planned text size, naming the step kind, the change and the page's error; no capture call for that state", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS, fails: { c1: { error: "update touched no row: messages/m-10" } } });
    const matrix = matrixPlanOf(b, { states: [{ state_id: "default", captures: [key(MOBILE)] }, { state_id: "landed", captures: [key(MOBILE), key(DESKTOP), key(MOBILE, 20)] }], transitions: [] });
    const report = unwrap(await runMatrix(matrix, d.driver));
    const failures = report.collection_failures.filter((f) => f.state_id === "landed");
    expect(failures.map((f) => ({ reason: f.reason, size: f.text_size_px ?? 16 }))).toEqual([
      { reason: UnverifiedReason.StateUnreachable, size: 16 },
      { reason: UnverifiedReason.StateUnreachable, size: 20 },
    ]);
    for (const f of failures) {
      expect(f.detail).toContain("data-change");
      expect(f.detail).toContain("c1");
      expect(f.detail).toContain("update touched no row: messages/m-10");
    }
    expect(d.log.filter((c) => c.op === "capture" && c.state_id === "landed")).toEqual([]);
    expect(capturedStates(report)).toEqual(["default"]);
  });

  test("ADR-0094:D67: a failed step stops its state — the steps written after it do not run", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { fails: { scroller: { error: "subject cannot scroll on the y axis" } } });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "scrolled"]), d.driver));
    expect(runSteps(d.log)).toEqual(["scroller"]);
    const f = report.collection_failures.find((x) => x.state_id === "scrolled");
    expect(f?.reason).toBe(UnverifiedReason.StateUnreachable);
    expect(f?.detail).toContain("scroll");
    expect(f?.detail).toContain("scroller");
    expect(f?.detail).toContain("subject cannot scroll on the y axis");
  });

  test("ADR-0094:D67: a failed step is not confirmed or captured — the run moves to the next state (negative control: a step that succeeds is captured)", async () => {
    const b = stepsMatrixBinding();
    const failing = stepDouble(b, { reveals: REVEALS, fails: { c1: { error: "no such change" } } });
    const fine = stepDouble(b, { reveals: REVEALS });
    const r1 = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "other"]), failing.driver));
    const r2 = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "other"]), fine.driver));
    expect(failing.log.filter((c) => c.op === "awaitRequestedState" && c.state_id === "landed")).toEqual([]);
    expect(capturedStates(r1)).toEqual(["default", "other"]);
    expect(capturedStates(r2)).toEqual(["default", "landed", "other"]);
  });
});

describe("runMatrix — ADR-0094:D69: the arrival's load identity travels with every capture of the state", () => {
  test("ADR-0094:D69: identity is read after the arrival action and before the first step, and each of the state's cells carries that value", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b);
    unwrap(await runMatrix(stepsPlan(b, ["default", "scrolled"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    const drive = d.log.findIndex((c) => c.op === "driveAction" && c.action_id === "to-scrolled");
    const firstStep = d.ops("runStep")[0]!;
    const read = d.log.slice(drive, firstStep).find((c) => c.op === "loadIdentity");
    expect(read).toBeDefined();
    const cells = d.log.flatMap((c) => (c.op === "captureCell" && c.cell.state_id === "scrolled" ? [c.cell] : []));
    expect(cells).toHaveLength(2);
    for (const cell of cells) expect(cell.load_identity).toBe(read?.op === "loadIdentity" ? read.value : Number.NaN);
  });

  test("ADR-0094:D69: a state with no step still carries its identity on every cell", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b);
    unwrap(await runMatrix(stepsPlan(b, ["default"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    const cells = d.log.flatMap((c) => (c.op === "captureCell" ? [c.cell] : []));
    expect(cells.map((c) => typeof c.load_identity)).toEqual(["number", "number"]);
  });

  test("ADR-0094:D69: a change whose stand-in reloads the page leaves the cell holding the ARRIVAL identity, not the reloaded one (the driver can then see the reload)", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS, reloads: ["c1"] });
    unwrap(await runMatrix(stepsPlan(b, ["default", "landed"]), d.driver));
    const firstStep = d.ops("runStep")[0]!;
    const before = d.log.slice(0, firstStep).filter((c) => c.op === "loadIdentity").at(-1);
    const cell = d.log.flatMap((c) => (c.op === "captureCell" && c.cell.state_id === "landed" ? [c.cell] : []))[0];
    expect(before?.op === "loadIdentity" ? before.value : undefined).toBeDefined();
    expect(cell?.load_identity).toBe(before?.op === "loadIdentity" ? before.value : -1);
  });
});

describe("runMatrix — ADR-0094:D72: a scroll is held before every capture of its state", () => {
  test("ADR-0094:D72: holdScroll runs before each capture of the scrolled state, the first included, after that key's viewport change, with the offset the step reached", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b);
    unwrap(await runMatrix(stepsPlan(b, ["default", "scrolled"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    const captures = d.log.flatMap((c, i) => (c.op === "capture" && c.state_id === "scrolled" ? [i] : []));
    expect(captures).toHaveLength(2);
    for (const at of captures) {
      const priorViewport = d.log.slice(0, at).filter((c) => c.op === "setViewportSize").at(-1);
      const hold = d.log.slice(0, at).filter((c) => c.op === "holdScroll").at(-1);
      const holdIndex = d.log.slice(0, at).lastIndexOf(hold!);
      const viewportIndex = d.log.slice(0, at).lastIndexOf(priorViewport!);
      expect(hold?.op === "holdScroll" ? hold.holds : undefined).toEqual([{ subject: "scroller", offset: { x: 0, y: 240 } }]);
      expect(holdIndex).toBeGreaterThan(viewportIndex);
      // the hold belongs to THIS capture: no other capture between it and this one
      expect(d.log.slice(holdIndex, at).filter((c) => c.op === "capture")).toEqual([]);
    }
    const cells = d.log.flatMap((c) => (c.op === "captureCell" && c.cell.state_id === "scrolled" ? [c.cell] : []));
    for (const cell of cells) expect(cell.scroll_holds).toEqual([{ subject: "scroller", offset: { x: 0, y: 240 } }]);
  });

  test("ADR-0094:D72: a capture whose offset cannot be held fails at that width alone; the other width is still captured", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { holdFailsAt: [MOBILE.w] });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "scrolled"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    expect(report.captures.filter((c) => c.state_id === "scrolled").map((c) => c.viewport.w)).toEqual([DESKTOP.w]);
    expect(d.log.filter((c) => c.op === "capture" && c.state_id === "scrolled" && c.viewport.w === MOBILE.w)).toEqual([]);
    const f = report.collection_failures.filter((x) => x.state_id === "scrolled");
    expect(f.map((x) => x.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    expect(f[0]!.detail).toContain("scroller");
  });

  test("ADR-0094:D72: a hover-reached scrolled state is re-hovered at a later key BEFORE its hold (the hover's reflow cannot undo the scroll)", async () => {
    const b = stepsMatrixBinding([{ state_id: "hover-scrolled", setup: [navFaithful, scrollStep("scroller", 120)], readiness: READY, confirmation: { subject: "control", count: 1 } }]);
    const hb = { ...b, actions: [...b.actions, { action_id: "hover-control", action: { kind: ActionKind.Hover, subject: "control" }, expected_after_state: "hover-scrolled" }] } as Binding;
    const d = stepDouble(hb);
    unwrap(await runMatrix(stepsPlan(hb, ["default", "hover-scrolled"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    const captures = d.log.flatMap((c, i) => (c.op === "capture" && c.state_id === "hover-scrolled" ? [i] : []));
    expect(captures).toHaveLength(2);
    const second = captures[1]!;
    const lastHover = d.log.slice(0, second).map((c, i) => (c.op === "driveAction" && c.action_id === "hover-control" ? i : -1)).filter((i) => i >= 0).at(-1)!;
    const lastHold = d.log.slice(0, second).map((c, i) => (c.op === "holdScroll" ? i : -1)).filter((i) => i >= 0).at(-1)!;
    expect({ hover_then_hold: lastHover < lastHold, hold_after_first_capture: lastHold > captures[0]! }).toEqual({ hover_then_hold: true, hold_after_first_capture: true });
  });

  test("ADR-0094:D72: a state with no scroll step makes no hold call (negative control)", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    unwrap(await runMatrix(stepsPlan(b, ["default", "landed"], { viewports: [MOBILE, DESKTOP] }), d.driver));
    expect(d.ops("holdScroll")).toEqual([]);
  });
});

describe("runMatrix — ADR-0092:D17, ADR-0092:D18, ADR-0092:D19: the step reset and the three load counts", () => {
  test("ADR-0092:D19: two states with steps on one document cost one step reset, and no reload follows the last state", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "landed-2"]), d.driver));
    expect(pageLoads(report)).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 1 });
    expect(d.loads()).toBe(2);
    const reset = d.ops("goto")[1]!;
    const c1 = d.log.findIndex((c) => c.op === "runStep" && c.step.change_id === "c1");
    const c2 = d.log.findIndex((c) => c.op === "runStep" && c.step.change_id === "c2");
    expect({ reset_between: c1 < reset && reset < c2 }).toEqual({ reset_between: true });
    expect(d.log.slice(d.ops("capture").at(-1)!).filter((c) => c.op === "goto")).toEqual([]);
    expect(capturedStates(report)).toEqual(["default", "landed", "landed-2"]);
  });

  test("ADR-0092:D19: a contract with no steps runs in the plan's order with zero step resets", async () => {
    const b = twoDocumentBinding();
    const d = stepDouble(b);
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "advanced", "other"]), d.driver));
    expect(capturedStates(report)).toEqual(["default", "advanced", "other"]);
    expect(pageLoads(report)).toEqual({ state_matrix: 2, transition_resets: 0, step_resets: 0 });
  });

  test("ADR-0092:D18, ADR-0092:D19: a state whose step failed still causes the next state's step reset (the page is dirty once a step is asked)", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS, fails: { c1: { error: "write failed" } } });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "landed-2"]), d.driver));
    expect(pageLoads(report)).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 1 });
    expect(capturedStates(report)).toEqual(["default", "landed-2"]);
  });

  test("ADR-0092:D18, ADR-0092:D19: a state with steps followed by a state of another document costs no step reset (the other document's load clears it)", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "other"]), d.driver));
    expect(pageLoads(report)).toEqual({ state_matrix: 2, transition_resets: 0, step_resets: 0 });
    expect(d.log.filter((c) => c.op === "goto").map((c) => (c.op === "goto" ? c.target.fixture_id : ""))).toEqual(["faithful", "other-doc"]);
  });

  test("ADR-0092:D19, ADR-0094:D70: a transition from a state with steps re-runs that state's steps after its reset, and captures from the stepped page", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS });
    const fromLanded: TransitionRef = { from: "landed", action_id: "advance", to: "advanced" };
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed"], { transitions: [at(fromLanded)] }), d.driver));
    expect(pageLoads(report).transition_resets).toBe(1);
    const t = d.log.findIndex((c) => c.op === "captureTransition");
    const resetGoto = d.ops("goto").filter((i) => i < t).at(-1)!;
    const reRun = d.log.slice(resetGoto, t).filter((c) => c.op === "runStep").map((c) => (c.op === "runStep" ? stepKey(c.step) : ""));
    expect(reRun).toEqual(["c1"]);
    expect(d.log[t]).toEqual({ op: "captureTransition", transition: fromLanded, held: "landed" });
  });

  test("ADR-0094:D70: a transition reset that skips the from-state's steps is the violator — a re-establishing step that fails means no transition capture", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b, { reveals: REVEALS, fails: { c1: { error: "write failed on re-establish", nth: 2 } } });
    const fromLanded: TransitionRef = { from: "landed", action_id: "advance", to: "advanced" };
    unwrap(await runMatrix(stepsPlan(b, ["default", "landed"], { transitions: [at(fromLanded)] }), d.driver));
    expect(runSteps(d.log)).toEqual(["c1", "c1"]);
    expect(d.ops("captureTransition")).toEqual([]);
  });

  test("ADR-0094:D70: a step-free from-state's transition reset is today's — no runStep (negative control)", async () => {
    const b = stepsMatrixBinding();
    const d = stepDouble(b);
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "advanced"], { transitions: [at(ADVANCE)] }), d.driver));
    expect(d.ops("runStep")).toEqual([]);
    expect(pageLoads(report)).toEqual({ state_matrix: 1, transition_resets: 1, step_resets: 0 });
  });

  test("ADR-0092:D18, ADR-0092:D19: a state that needs an earlier state's change and does not declare it is unverified: state-unreachable, never captured on the stepped page", async () => {
    // `echo` is confirmed by what change c1 reveals, but declares no step and no navigate (it is on the page it is
    // reached on). The order moves `landed` after `echo`, so `echo` is reached first, on a page without the change.
    const b = stepsMatrixBinding([{ state_id: "echo", setup: [], readiness: READY, confirmation: { subject: "answer", count: 1 } }]);
    const d = stepDouble(b, { reveals: { c1: "landed" } });
    const report = unwrap(await runMatrix(stepsPlan(b, ["default", "landed", "echo"]), d.driver));
    expect(report.collection_failures.filter((f) => f.state_id === "echo").map((f) => f.reason)).toEqual([UnverifiedReason.StateUnreachable]);
    expect(capturedStates(report)).not.toContain("echo");
    // never captured while the page held c1's change
    const c1 = d.log.findIndex((c) => c.op === "runStep" && c.step.change_id === "c1");
    expect(d.log.slice(c1).filter((c) => c.op === "capture" && c.state_id === "echo")).toEqual([]);
  });
});

// NOTE test_writer (SIS-1818 review i-hkbd): a `--base-url` run with no `--document` keeps each navigate step as the
// state's target. Here the only state naming document A is the stepped one; the rest state has no setup, so it is on
// A by the page it is reached on. ADR-0092:D19 moves `changed-a` after `rest-a`, so the run reaches `rest-a` first and
// must load A for it (ADR-0092:D17 `state_matrix`), then reach `changed-a` on that same clean page: no second load.
// Violator: `rest-a` run with no target and no loaded document — read as state-unreachable, never captured.
describe("runMatrix — ADR-0092:D17, ADR-0092:D19: a rest state ordered before the stepped state that names its document (i-hkbd)", () => {
  const restBinding = (): Binding => {
    const b = controlsBinding();
    return {
      ...b,
      states: [
        { state_id: "changed-a", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "doc-a" }, dataChange("ca")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
        { state_id: "rest-a", setup: [], readiness: READY, confirmation: { subject: "answer", count: 1 } },
      ],
      actions: [],
    } as unknown as Binding;
  };

  test("ADR-0092:D17, ADR-0092:D19: `rest-a` is captured after a state_matrix load of A, then `changed-a` runs its step on that page — one load in all", async () => {
    const b = restBinding();
    const d = stepDouble(b, { lands_on: { "doc-a": "rest-a" }, reveals: { ca: "changed-a" } });
    const report = unwrap(await runMatrix(stepsPlan(b, ["changed-a", "rest-a"]), d.driver));
    expect(report.collection_failures).toEqual([]);
    expect(capturedStates(report)).toEqual(["rest-a", "changed-a"]);
    expect(d.log.filter((c) => c.op === "goto").map((c) => (c.op === "goto" ? c.target.fixture_id : ""))).toEqual(["doc-a"]);
    const load = d.ops("goto")[0]!;
    const restCapture = d.log.findIndex((c) => c.op === "capture" && c.state_id === "rest-a");
    const step = d.log.findIndex((c) => c.op === "runStep" && c.step.change_id === "ca");
    expect({ load_before_rest: load < restCapture, rest_before_step: restCapture < step }).toEqual({ load_before_rest: true, rest_before_step: true });
    expect(pageLoads(report)).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 0 });
  });
});

describe("matrixPlanOf — ADR-0092:D19: only stepped states move, each just after the last step-free state on its document", () => {
  const order = (binding: Binding, states: readonly string[]) =>
    matrixPlanOf(binding, { states: states.map((state_id) => ({ state_id, captures: [{ viewport: MOBILE, text_size_px: 16 }] })), transitions: [] }).states.map((s) => s.state_id);

  test("ADR-0092:D19: a step-free plan is returned element for element (negative control for grouping by document)", () => {
    expect(order(twoDocumentBinding(), ["advanced", "other", "default"])).toEqual(["advanced", "other", "default"]);
  });

  test("ADR-0092:D19: a stepped state moves after the last step-free state on its document", () => {
    expect(order(stepsMatrixBinding(), ["default", "landed", "advanced"])).toEqual(["default", "advanced", "landed"]);
  });

  test("ADR-0092:D19: moved states keep their order among themselves", () => {
    expect(order(stepsMatrixBinding(), ["landed-2", "landed", "default"])).toEqual(["default", "landed-2", "landed"]);
  });

  test("ADR-0092:D19: on a document with no step-free state, the stepped states keep the plan's order", () => {
    const b = stepsMatrixBinding([
      { state_id: "d2-a", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "doc-2" }, dataChange("x1")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
      { state_id: "d2-b", setup: [{ kind: SetupStepKind.Navigate, fixture_id: "doc-2" }, dataChange("x2")], readiness: READY, confirmation: { subject: "answer", count: 1 } },
    ]);
    expect(order(b, ["d2-b", "default", "d2-a"])).toEqual(["d2-b", "default", "d2-a"]);
  });

  test("ADR-0092:D19 (plan-0651 KTD5): a state with no document belongs to the document of the nearest earlier state that names one", () => {
    // `advanced` names no document and follows `other`, so it is on other-doc: `landed`'s last step-free state on
    // `faithful` is `default`, and `landed` keeps its place. A violator that reads `advanced` as on `faithful`
    // moves `landed` after it.
    expect(order(stepsMatrixBinding(), ["default", "landed", "other", "advanced"])).toEqual(["default", "landed", "other", "advanced"]);
  });

  test("ADR-0092:D19 (plan-0651 KTD5): a stepped state with no document moves after the step-free states of the document it is reached on", () => {
    // `scrolled` names no document; the nearest earlier state that names one is `default` (faithful), and
    // `advanced` is step-free on that same page. A violator that treats `scrolled` as its own document keeps it first.
    expect(order(stepsMatrixBinding(), ["default", "scrolled", "advanced"])).toEqual(["default", "advanced", "scrolled"]);
  });
});

// ---------------------------------------------------------------- SIS-1820 U4: the edit hooks

// proves ADR-0094:D105 (the edit is applied after S's confirmation and before every capture of S, again after each
//        re-establishment of S for a transition from S, never for another state) / ADR-0094:D108 (every before
//        fingerprint precedes the apply, every after fingerprint follows it, at each planned key) / ADR-0094:D113 +
//        ADR-0092:D17 (the edit run's loads in the same three counters; a same-document state after an applied edit is
//        reloaded as a step reset) / ADR-0094:D27 (no hooks argument → today's call log) · plan-0654 U4
// Plausible violators: applying once at arrival (a hover re-arrival at a later key would then capture an unedited
// page); a fingerprint taken after the apply on the first key; a later state captured on the edited page.
type EditCall = { readonly op: "confirmed" | "fingerprint" | "reconfirm" | "apply"; readonly after?: ReconfirmAfter };
type AnyCall = DriverCall | EditCall;
/** Hooks that record into the double's own call log, so one log shows the loop's order across driver and hooks. */
function editHooksOn(d: ReturnType<typeof driverDouble>, state_id: string, opts: { readonly confirmed?: boolean; readonly apply?: () => { ok: true; value: undefined } | { ok: false; error: string } } = {}) {
  const log = d.calls as AnyCall[];
  return {
    state_id,
    async confirmed() {
      log.push({ op: "confirmed" });
      return opts.confirmed ?? true;
    },
    async fingerprint() {
      log.push({ op: "fingerprint" });
      return { ok: true as const, value: "fp" };
    },
    async reconfirm(after: ReconfirmAfter) {
      log.push({ op: "reconfirm", after });
    },
    async apply() {
      log.push({ op: "apply" });
      return opts.apply?.() ?? { ok: true as const, value: undefined };
    },
  };
}
const logOf = (d: ReturnType<typeof driverDouble>): readonly AnyCall[] => d.calls as readonly AnyCall[];
const captureGuard = {} as Parameters<NonNullable<MatrixCell["on_ready"]>>[0];
test("a lost confirmation keeps the first valid edit fingerprint but a reload never contributes one", async () => {
  const d = driverDouble(controlsBinding());
  const hooks = { ...editHooksOn(d, "default"), fingerprint_on_ready: async () => ({ ok: true as const, value: "edited" }) };
  const driver: MatrixDriver = { ...d.driver, async capture(cell) {
    const publish = await cell.on_ready?.(captureGuard);
    const reloaded = cell.viewport.w === DESKTOP.w;
    publish?.(cell.load_identity + (reloaded ? 1 : 0));
    // A valid observation can lose its state confirmation because of the edit.
    // A later failed retry cannot erase the first valid pair or admit a reload.
    return { wall_ms: 10, failure: {
      state_id: cell.state_id, reason: UnverifiedReason.StateUnreachable, detail: reloaded ? "reloaded" : "confirmation lost",
    } };
  } };
  const report = unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"] }), driver, hooks));
  // Failures are reported once per state and text size, across both widths.
  expect(report.collection_failures.map(failure => failure.detail)).toEqual(["reloaded"]);
  expect(report.edit).toEqual({ kind: EditReachKind.Applied, fingerprints: [{ viewport: MOBILE, text_size_px: 16, before: "fp", after: "edited" }] });
});

test("a cell that fails before readiness leaves later edited cells eligible for observation", async () => {
  const d = driverDouble(controlsBinding());
  const hooks = { ...editHooksOn(d, "default"), fingerprint_on_ready: async () => ({ ok: true as const, value: "edited" }) };
  const driver: MatrixDriver = { ...d.driver, async capture(cell) {
    if (cell.viewport.w === DESKTOP.w) return { wall_ms: 10, failure: {
      state_id: "default", reason: UnverifiedReason.ReadinessTimeout, detail: "unstable",
    } };
    const publish = await cell.on_ready?.(captureGuard);
    publish?.(cell.load_identity);
    return d.driver.capture(cell);
  } };
  const report = unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"] }), driver, hooks));
  expect(report.collection_failures).toHaveLength(1);
  expect(report.edit).toEqual({ kind: EditReachKind.Applied, fingerprints: [{ viewport: MOBILE, text_size_px: 16, before: "fp", after: "edited" }] });
});

const opsOf = (calls: readonly AnyCall[]) => calls.map((c) => c.op).filter((op) => op === "capture" || op === "captureTransition" || op === "fingerprint" || op === "apply" || op === "goto");

describe("runMatrix — SIS-1820 U4: the edit hooks (ADR-0094:D105 / ADR-0094:D108 / ADR-0094:D113 / ADR-0094:D27)", () => {
  test("ADR-0094:D27 control: with no hooks argument the call log and page loads are today's, and the report has no edit", async () => {
    const a = driverDouble(controlsBinding());
    const b = driverDouble(controlsBinding());
    const withNone = unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE)] }), a.driver));
    const withUndefined = unwrap(await runMatrix(plan(controlsBinding(), { transitions: [at(ADVANCE)] }), b.driver, undefined));
    expect(b.calls).toEqual(a.calls);
    expect(withUndefined).toEqual(withNone);
    expect(Object.keys(withNone)).not.toContain("edit");
  });

  test("ADR-0094:D108 / ADR-0094:D105: S is fingerprinted at every key, then the edit applied, then each key fingerprinted again just before its capture; another state gets no apply", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding()), d.driver, editHooksOn(d, "default")));
    expect(opsOf(logOf(d))).toEqual(["goto", "fingerprint", "fingerprint", "apply", "fingerprint", "capture", "fingerprint", "capture", "goto", "capture", "capture"]);
    expect(report.edit).toEqual({ kind: EditReachKind.Applied, fingerprints: [{ viewport: DESKTOP, text_size_px: 16, before: "fp", after: "fp" }, { viewport: MOBILE, text_size_px: 16, before: "fp", after: "fp" }] });
    // KTD4 — `advanced` is on the same document as the edited `default`: it is reached on a reload counted as a step reset.
    expect(report.page_loads).toEqual({ state_matrix: 1, transition_resets: 0, step_resets: 1 });
  });

  // proves ADR-0094:D124 (S is re-confirmed after each before-fingerprint and, after the return to the arrival layout,
  //        before the edit is applied; never between the apply and a capture) · review follow-up of release 2026.11.27.2
  // Plausible violators: re-confirming only before the apply (the 375 key is left mid-rebuild, so the next key's
  // before-fingerprint starts from another page than its after); re-confirming before the apply but before the return
  // to the arrival layout (the resize back is what may rebuild the page).
  test("ADR-0094:D124: each before-fingerprint is followed by a re-confirmation, and the return to the arrival layout by a re-confirmation and then the apply", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"] }), d.driver, editHooksOn(d, "default")));
    const ops = logOf(d).flatMap((c) => {
      if (c.op === "setViewportSize") return [`viewport:${c.viewport.w}`];
      if (c.op === "reconfirm") return [`reconfirm:${(c as EditCall).after}`];
      return c.op === "fingerprint" || c.op === "apply" || c.op === "capture" ? [c.op] : [];
    });
    const first = ops.indexOf("fingerprint");
    // ADR-0094:D126 — the before loop's re-confirmations follow a fingerprint; the one before the apply follows a resize.
    expect(ops.slice(first)).toEqual([
      "fingerprint", "reconfirm:fingerprint", `viewport:${MOBILE.w}`, "fingerprint", "reconfirm:fingerprint",
      `viewport:${DESKTOP.w}`, "reconfirm:resize", "apply",
      `viewport:${DESKTOP.w}`, "fingerprint", "capture", `viewport:${MOBILE.w}`, "fingerprint", "capture",
    ]);
  });

  test("ADR-0094:D105: a transition from S re-establishes S after its reset and applies the edit again before the transition is captured", async () => {
    const d = driverDouble(controlsBinding());
    unwrap(await runMatrix(plan(controlsBinding(), { states: ["default"], transitions: [at(ADVANCE)] }), d.driver, editHooksOn(d, "default")));
    const ops = opsOf(logOf(d));
    const t = ops.indexOf("captureTransition");
    expect(ops.slice(t - 2, t + 1)).toEqual(["goto", "apply", "captureTransition"]);
    expect(ops.filter((op) => op === "apply")).toHaveLength(2);
  });

  test("ADR-0094:D105 negative control: a hover state captured at two keys gets the edit applied at its arrival AND again after the re-arrival at the second key", async () => {
    const b = controlsBinding({ actions: [{ action_id: "point", action: { kind: ActionKind.Hover, subject: "control" }, expected_after_state: "advanced" }] });
    const d = driverDouble(b);
    unwrap(await runMatrix(plan(b), d.driver, editHooksOn(d, "advanced")));
    const ops = logOf(d).map((c) => c.op);
    const advancedCaptures = logOf(d).flatMap((c, i) => (c.op === "capture" && c.state_id === "advanced" ? [i] : []));
    expect(advancedCaptures).toHaveLength(2);
    // Before each capture of `advanced`, the last apply is later than the last hover re-drive.
    for (const i of advancedCaptures) {
      const lastApply = ops.lastIndexOf("apply", i);
      const lastDrive = ops.lastIndexOf("driveAction", i);
      expect(lastApply).toBeGreaterThan(lastDrive);
    }
  });

  test("ADR-0094:D105 interruption: S not confirmed on its own load ends the edit unreached, with no fingerprint and no apply", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding()), d.driver, editHooksOn(d, "default", { confirmed: false })));
    expect(report.edit?.kind).toBe(EditReachKind.Unreached);
    expect(logOf(d).some((c) => c.op === "fingerprint" || c.op === "apply" || c.op === "capture")).toBe(false);
  });

  test("ADR-0094:D107: an apply error ends the edit failed with the edit's own error, and nothing is captured after it", async () => {
    const d = driverDouble(controlsBinding());
    const report = unwrap(await runMatrix(plan(controlsBinding()), d.driver, editHooksOn(d, "default", { apply: () => ({ ok: false, error: "boom" }) })));
    expect(report.edit).toEqual({ kind: EditReachKind.Failed, error: "boom" });
    expect(d.calls.some((c) => c.op === "capture")).toBe(false);
  });
});

// proves ADR-0094:D126 (after a before-fingerprint, S's confirmation is read on the page and no snapshot is collected
//        when it holds; when it does not, the run waits and collects as D124 says; after a resize the first read is
//        a collection). The collection step is injected here; D125 (it observes only the confirmation's subject) is
//        proven in the collector suite.
// Plausible violators: still collecting after a fingerprint whose live read holds (the cost D126 removes); trusting a
// live read straight after a resize (D101's lingering element); giving up when the live read fails instead of waiting.
describe("reconfirmSteps — what a re-confirmation reads first (ADR-0094:D124, D126)", () => {
  const steps = (live: boolean, snapshot: readonly boolean[], waited: boolean) => {
    const calls: string[] = [];
    const snaps = [...snapshot];
    return {
      calls,
      steps: {
        readLive: async () => (calls.push("live"), live),
        holdsInSnapshot: async () => (calls.push("collect"), snaps.shift() ?? false),
        awaitHolds: async () => (calls.push("wait"), waited),
      },
    };
  };

  test("after a fingerprint, a confirmation that holds on the page collects nothing", async () => {
    const s = steps(true, [], true);
    await reconfirmSteps(ReconfirmAfter.Fingerprint, s.steps);
    expect(s.calls).toEqual(["live"]);
  });

  test("after a fingerprint, a confirmation that does not hold is waited for, then collected once", async () => {
    const s = steps(false, [true], true);
    await reconfirmSteps(ReconfirmAfter.Fingerprint, s.steps);
    expect(s.calls).toEqual(["live", "wait", "collect"]);
  });

  test("after a resize, the first read is a collection, never the live page", async () => {
    const held = steps(true, [true], true);
    await reconfirmSteps(ReconfirmAfter.Resize, held.steps);
    expect(held.calls).toEqual(["collect"]);
    const lost = steps(true, [false, true], true);
    await reconfirmSteps(ReconfirmAfter.Resize, lost.steps);
    expect(lost.calls).toEqual(["collect", "wait", "collect"]);
  });

  test("a confirmation that never returns is waited for and not collected again", async () => {
    const s = steps(false, [], false);
    await reconfirmSteps(ReconfirmAfter.Fingerprint, s.steps);
    expect(s.calls).toEqual(["live", "wait"]);
  });
});

test("per-layout entry reaches states in their own layout even with one worker", async () => {
  const binding: Binding = { ...controlsBinding(), state_entry: "per-layout" };
  const matrix = plan(binding);
  for (const workers of [1, 2] as const) {
    const calls = await collectMatrixGroups(matrix, workers, async group => {
      const d = driverDouble(binding);
      unwrap(await runMatrix(group, d.driver));
      return d.calls.flatMap(c => c.op === "setViewportSize" ? [c.viewport.w] : []);
    });
    expect(calls.map(widths => [...new Set(widths)])).toEqual([[1280], [375]]);
  }
});

test("a comparison-only desktop lane does not mark a mobile edit unreached", async () => {
  const binding: Binding = { ...controlsBinding(), state_entry: "per-layout" };
  const full = plan(binding);
  const states = full.states.map(state => state.state_id === "default"
    ? { ...state, captures: state.captures.filter(k => k.viewport.w === MOBILE.w) } : state);
  const attempts = await collectMatrixGroups({ ...full, states }, 1, async group => {
    const d = driverDouble(binding);
    return unwrap(await runMatrix(group, d.driver, editHooksOn(d, "default"))).edit?.kind;
  });
  expect(attempts).toEqual([undefined, EditReachKind.Applied]);
});

test("a perceptual packet binds one screenshot to its own state, layout and fixture", () => {
  const sample = (state: string, viewport: Viewport, fixture: string) => ({
    capture: {
      state_id: state, viewport, wall_ms: 10, screenshot: `${state}-${viewport.w}.png`, screenshot_sha256: "a".repeat(64),
    },
    manifest: devManifest({
      build: { sha: "build", dirty: false }, state, viewport, document_id: fixture,
      fixture_id: fixture, content: `content of ${fixture}`, capture_time: "time", engine_version: "1",
    }),
  });
  const first = sample("closed", MOBILE, "page-a");
  const expected = sample("open", MOBILE, "page-b");
  const last = sample("done", MOBILE, "page-c");
  const samples = [first, sample("open", DESKTOP, "page-b"), expected, last];
  const ob = controlsObligations().obligations[0]!;
  const obligation = { ...ob, applicability: { ...ob.applicability, state: "open", viewport: ViewportClass.Mobile } };
  expect(perceptualEvidence(obligation, samples)).toEqual({
    artifact: { build_sha: expected.manifest.build_sha, artifact_revision: expected.manifest.document_revision },
    packet: {
      state: "open", viewport: { ...MOBILE, class: ViewportClass.Mobile },
      rendered_evidence: [{ artifact_path: expected.capture.screenshot, manifest_ref: expected.manifest.manifest_id }],
      fixture: { id: "page-b", hash: expected.manifest.fixture_hash },
    },
  });
  expect(perceptualEvidence(obligation, [first, last])).toBeUndefined();
  expect(perceptualEvidence(obligation, [samples[1]!])).toBeUndefined();
  expect(perceptualEvidence(obligation, [{ capture: expected.capture, manifest: undefined }])).toBeUndefined();
  expect(perceptualEvidence(obligation, [{ ...expected, capture: { ...expected.capture, screenshot_sha256: "0".repeat(64) } }])).toBeUndefined();

  const route = { obligation_id: ob.source_obligation_id, fixture_id: "page-b", binding_states: ["open", "done"] };
  expect(perceptualEvidence(obligation, samples, route)).toBeUndefined();
  const done = sample("done", MOBILE, "page-b");
  // A scenario can choose a different harness action via an alias of the same fixture.
  const alias = { capture: { ...last.capture, confirmed: true }, manifest: devManifest({
    build: { sha: "build", dirty: false }, state: "done", viewport: MOBILE, document_id: "page-c",
    fixture_id: "page-c", content: "content of page-b", capture_time: "time", engine_version: "1",
  }) };
  const target = (state: string) => state === "done" ? "page-c" : "page-b";
  const packet = (final: typeof last) => perceptualEvidence(obligation, [expected, final], route, target);
  expect(packet(alias)?.packet.rendered_evidence).toEqual([
    { artifact_path: expected.capture.screenshot, manifest_ref: expected.manifest.manifest_id },
    { artifact_path: alias.capture.screenshot, manifest_ref: alias.manifest.manifest_id },
  ]);
  expect(packet({ ...alias, capture: last.capture })).toBeUndefined(); // no confirmation
  expect(packet({ ...alias, manifest: last.manifest })).toBeUndefined(); // distinct contents
  expect(packet({ ...alias, manifest: { ...alias.manifest, build_sha: "other" } })).toBeUndefined();
  expect(packet({ ...alias, manifest: { ...alias.manifest, fixture_id: "unbound" } })).toBeUndefined();
  expect(perceptualEvidence(obligation, [expected, alias], route)).toBeUndefined();
  expect(perceptualEvidence(obligation, [expected, alias], { ...route, fixture_id: "page-c" }, target)).toBeUndefined();
  const both = { ...obligation, applicability: { ...obligation.applicability, viewport: ViewportClass.Both } };
  expect(perceptualEvidence(both, [samples[1]!, done], route)).toBeUndefined();
  expect(perceptualEvidence(both, [...samples, done], route)?.packet.viewport.w).toBe(MOBILE.w);
  expect(perceptualEvidence(obligation, [...samples, done], route)?.packet.rendered_evidence).toEqual([
    { artifact_path: expected.capture.screenshot, manifest_ref: expected.manifest.manifest_id },
    { artifact_path: done.capture.screenshot, manifest_ref: done.manifest.manifest_id },
  ]);
});

describe("declarative preparation", () => {
  const click = { kind: "click", target: { locator: "button", first: false }, guards: [], line: 2 } as const;
  const type = { kind: "type", value: "abc", guards: [], line: 3 } as const;
  const first = { state_id: "default", name: "open", mode: "shared", steps: [click] } as const;
  const next = { state_id: "advanced", name: "search", mode: "shared", steps: [{ ...click, line: 12 }, type] } as const;
  const run = (overrides: Partial<MatrixPlan> = {}, mutate: Partial<MatrixDriver> = {}) => {
    const binding = controlsBinding();
    const d = driverDouble(binding);
    const steps: string[][] = [];
    const driver: MatrixDriver = {
      ...d.driver,
      async prepare(route) {
        steps.push(route.map(step => step.kind));
        return { ok: true, value: undefined };
      },
      async canResume() { return true; },
      ...mutate,
    };
    const work = plan(binding, { viewports: [DESKTOP], setup: [first, next], ...overrides, states: ["default", "advanced"] });
    return runMatrix(work, withDriverDeadlines(driver, 500)).then(r => ({ report: unwrap(r), steps, loads: d.loads(), calls: d.calls }));
  };
  test("only the suffix of an explicitly shared clean prefix runs, with fresh evidence for both states", async () => {
    const { report, steps, loads } = await run();
    expect(steps).toEqual([["click"], ["type"]]);
    expect(loads).toBe(1);
    expect(report.captures.map(c => c.state_id)).toEqual(["default", "advanced"]);
  });
  test("never inherit a divergent, private, resized, reloaded or unconfirmed page", async () => {
    const sibling = await run({ setup: [first, { ...next, steps: [type] }] });
    expect(sibling.steps).toEqual([["click"], ["type"]]);
    expect(sibling.loads).toBe(2);
    let load = 0;
    for (const { steps, loads } of [
      await run({ setup: [{ ...first, mode: "fresh" }, next] }),
      await run({ viewports: [MOBILE, DESKTOP] }),
      await run({}, { loadIdentity: async () => ++load }),
      await run({}, { canResume: async () => false }),
    ]) {
      expect(loads).toBe(2);
      expect(steps).toEqual([["click"], ["click", "type"]]);
    }
  });
  test("a failed capture never donates its setup", async () => {
    const { report, steps, loads } = await run({}, {
      capture: async cell => cell.state_id === "default"
        ? { wall_ms: 0, failure: { state_id: "default", reason: UnverifiedReason.StateUnreachable, detail: "not confirmed" } }
        : { wall_ms: 1 },
    });
    expect(loads).toBe(2);
    expect(steps).toEqual([["click"], ["click", "type"]]);
    expect(report.captures.map(c => c.state_id)).toEqual(["advanced"]);
  });
  test("only self-contained prepared harnesses can enter the independent queue", () => {
    const b = controlsBinding();
    const binding: Binding = { ...b, states: b.states.map(s => ({ ...s, setup: [
      { kind: SetupStepKind.Navigate, fixture_id: "controls" },
      { kind: SetupStepKind.Harness, harness_id: "api" },
    ] })) };
    const work = plan(binding, { setup: [first, next], transitions: [at(ADVANCE)] });
    expect(fixtureJobs(work)).toBeUndefined();
    const setup = [first, next].map(s => ({ ...s, mode: "isolated" as const }));
    const jobs = fixtureJobs({ ...work, setup })!;
    expect(jobs).toHaveLength(3);
    expect(jobs.every(j => j.setup === setup)).toBe(true);
    expect(jobs[2]!.arrival_viewport).toEqual(MOBILE);
    expect(fixtureJobs({ ...work, setup: [setup[0]!, next] })).toBeUndefined();
  });
  test("transition sources start fresh and cannot donate their results", async () => {
    const { steps, report } = await run({ transitions: [at(ADVANCE, DESKTOP)] });
    expect(steps).toEqual([["click"], ["click"], ["click", "type"]]);
    expect(report.page_loads.transition_resets).toBe(1);
  });
  test("failed setup blocks its captures, identifies the transition and forces fresh setup next time", async () => {
    const { report, loads } = await run({ transitions: [at(ADVANCE, DESKTOP)] }, {
      prepare: async () => ({ ok: false, error: "line 2: click failed" }),
    });
    expect(loads).toBe(3);
    expect(report.captures).toHaveLength(0);
    expect(report.collection_failures.map(f => [f.state_id, f.detail])).toEqual(
      ["default", "default|advance", "advanced"].map(id => [id, "line 2: click failed"]),
    );
  });
});

test("on-load setup belongs to an ordered document session and replays on every transition reset", async () => {
  const binding = controlsBinding();
  const d = driverDouble(binding);
  const setup = ["default", "advanced"].map(state_id => ({
    state_id, mode: "on-load", name: "thread", steps: [{ kind: "press", key: "Enter", guards: [], line: 4 }],
  } as const));
  const entered: number[] = [];
  const driver: MatrixDriver = { ...d.driver, async prepare() {
    entered.push(d.loads());
    return { ok: true, value: undefined };
  } };
  const report = unwrap(await runMatrix(plan(binding, { setup, transitions: [at(ADVANCE)] }), driver));
  expect(entered).toEqual([1, 2]);
  expect(d.loads()).toBe(2);
  expect(report.captures).toHaveLength(4);
});

test("post-load harness interactions run after acknowledgement, outside the navigation slot and before capture", async () => {
  const { driver } = driverDouble(controlsBinding());
  const events: string[] = [];
  const tracked = (phase: string) => async <T>(run: () => Promise<T>) => {
    events.push(phase);
    try { return await run(); } finally { events.push("end-" + phase); }
  };
  const wrapped = withDriverDeadlines({
    ...driver,
    async goto() { events.push("ack"); },
    async afterLoad() { events.push("setup"); },
  }, 500, 0, { navigate: tracked("navigation"), interact: tracked("interaction") });
  await wrapped.goto({ fixture_id: "test", harness_id: "fixture" }, "loaded");
  expect(events).toEqual(["navigation", "ack", "end-navigation", "interaction", "setup", "end-interaction"]);
  events.length = 0;
  await wrapped.goto({ fixture_id: "test", harness_id: null }, "loaded");
  expect(events).toEqual(["navigation", "ack", "end-navigation"]);
});

test("the setup deadline preserves a second stage for harness steps and failure evidence", async () => {
  const { driver } = driverDouble(controlsBinding(), { landing_state: "default" });
  const wrapped = withDriverDeadlines({
    ...driver,
    async afterLoad() { throw new Error("could not reach expected dialog"); },
  }, 20);
  const timers = spyOn(globalThis, "setTimeout");
  try {
    await expect(wrapped.goto({ fixture_id: "test", harness_id: "fixture" }, "loaded")).rejects.toThrow("could not reach expected dialog");
    expect(timers.mock.calls.map(call => call[1])).toEqual([3 * 1020, 2 * 1020]);
  } finally {
    timers.mockRestore();
  }
});

test("cold document starts serialize while acknowledgement overlaps the next navigation", async () => {
  const { browserQueues } = await import("./browser-scheduler");
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  for (let n = 0; n < 3; n++) queues.forPage("clean").observeLoad(240);
  const first = Promise.withResolvers<void>();
  const rendered = Promise.withResolvers<void>();
  const calls: string[] = [];
  const launch = (id: string) => {
    const { driver } = driverDouble(controlsBinding());
    const scheduled = withDriverDeadlines({
      ...driver,
      async goto() {
        calls.push("load-" + id);
        if (id === "a") await first.promise;
      },
      async acknowledgeLoad() {
        calls.push("ack-" + id);
        await rendered.promise;
      },
    }, 1000, 0, queues.forPage("clean"));
    return scheduled.goto({ fixture_id: id, harness_id: null }, "default");
  };
  const jobs = [launch("a"), launch("b")];
  await Bun.sleep(0);
  const starting = [...calls];
  first.resolve();
  await Bun.sleep(0);
  const pending = [...calls];
  rendered.resolve();
  await Promise.all(jobs);
  expect(starting).toEqual(["load-a"]);
  expect(pending.sort()).toEqual(["ack-a", "ack-b", "load-a", "load-b"]);
});

test("a slow acknowledgement holds document starts still waiting for a transfer slot", async () => {
  const { browserQueues } = await import("./browser-scheduler");
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  for (let n = 0; n < 9; n++) queues.forPage("clean").observeLoad(100);
  const second = Promise.withResolvers<void>();
  const transferred = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const started: number[] = [];
  const jobs = Array.from({ length: 5 }, (_, i) => {
    const { driver } = driverDouble(controlsBinding());
    const page = queues.forPage("isolated-edit");
    return withDriverDeadlines({
      ...driver,
      async goto() {
        started.push(i);
        if (i === 1) {
          transferred.resolve();
          await second.promise;
        }
      },
      async acknowledgeLoad() {
        if (i === 0) {
          await transferred.promise;
          page.observeLoad(450);
        } else await finish.promise;
      },
    }, 1000, 0, page).goto({ fixture_id: String(i), harness_id: null }, "default");
  });
  await jobs[0];
  second.resolve();
  await Bun.sleep(0);
  const during = [...started];
  finish.resolve();
  await Promise.all(jobs);
  expect(during).toEqual([0, 1]);
  expect(started).toEqual([0, 1, 2, 3, 4]);
});

test("failed transfers and acknowledgement deadlines release admission for the next page", async () => {
  const { browserQueues } = await import("./browser-scheduler");
  const queues = browserQueues({ cpu: 18, mounts: true, independent: true, usesLocators: true, loadLimit: 500 });
  const { driver } = driverDouble(controlsBinding(), { landing_state: "default" });
  const target = { fixture_id: "controls", harness_id: null };
  const navigate = (overrides: Partial<MatrixDriver>) =>
    withDriverDeadlines({ ...driver, ...overrides }, 20, 0, queues.forPage("clean")).goto(target, "default");
  // A lost slot would leave a promise pending forever. Observe the outcome
  // after the microtasks drain so that a stalled queue fails this test too.
  const outcomes: string[] = [];
  const watch = (job: Promise<void>) => job.then(
    () => outcomes.push("complete"), error => outcomes.push(String(error)),
  );
  void watch(navigate({ async goto() { throw new Error("network failed"); } }));
  await Bun.sleep(0);
  expect(outcomes[0]).toContain("network failed");
  const timers = spyOn(globalThis, "setTimeout");
  const pending = Promise.withResolvers<void>();
  try {
    void watch(navigate({ acknowledgeLoad: () => pending.promise }));
    void watch(navigate({}));
    await Bun.sleep(0);
    expect(outcomes).toHaveLength(1);
    const expire = timers.mock.calls.find(call => call[1] === 2 * 1020)![0] as () => void;
    expire();
    await Bun.sleep(0);
    expect(outcomes[1]).toContain("application acknowledgement");
    expect(outcomes[2]).toBe("complete");
  } finally {
    pending.resolve();
    timers.mockRestore();
  }
});

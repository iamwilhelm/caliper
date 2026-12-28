import { type JSHandle } from "playwright";
import { type SetupInstruction, type StateSetup } from "../core/dvl/setup";
import { atWidth, planSetup } from "./setup-plan";
import { type CaptureGuard } from "../browser/application-readiness";
import { type CollectOptions } from "../browser/snapshot";
import { UnverifiedReason } from "../core/enums";
import { type CollectionFailure } from "../core/evaluate/evaluate";
import { err, ok, type Result } from "../core/result";
import { ActionKind, SetupStepKind, type Binding, type DataChangeStep, type ScrollStep, type SetupStep } from "../core/schema/binding-schema";
import { type TransitionRef, type ClaimSpec } from "../core/dvl/operands";
import { type CapturePlan, type PlannedState, type TransitionAtViewport } from "../core/plan/capture-plan";
import { DEFAULT_TEXT_SIZE_PX, viewportName, type CaptureKey } from "../core/scope/scope";
import { type Snapshot, type TransitionCapture } from "../core/schema/snapshot-schema";
import { isSameAsRule, sameAsStateOf } from "../core/operators/same-as";

export type Viewport = { readonly w: number; readonly h: number };

// ---------------------------------------------------------------------------------------------
// The matrix loop — pure orchestration over a driver (ADR-0092 D2 / R1 / R2 / R24 / KTD9)
// ---------------------------------------------------------------------------------------------

/** What a page load reaches: a document (by fixture id) through an optional harness, with the state's declared fault triggers installed first. */
export type Target = { readonly fixture_id: string; readonly harness_id: string | null; readonly fault_trigger_ids?: readonly string[] };

/** SIS-1818 KTD3 / ADR-0094:D72 — a subject a step scrolled and the offset it reached, which every capture holds. */
export type ScrollHold = { readonly subject: string; readonly offset: { readonly x: number; readonly y: number } };

/** SIS-1818 KTD3 — what a step reached: a scroll reports its offset, a data-change only that it landed. */
export type StepReached =
  | { readonly kind: SetupStepKind.DataChange }
  | { readonly kind: SetupStepKind.Scroll; readonly subject: string; readonly offset: { readonly x: number; readonly y: number } };

/**
 * NOTE SIS-1818 KTD3, KTD4 — the page a state was established on: the document's load identity read when its arrival
 * completed (ADR-0094:D69) and the scrolls its steps reached (ADR-0094:D72). The driver refuses a snapshot taken on
 * another document, and holds each scroll before it shoots.
 */
export type StepSource = { readonly load_identity: number; readonly scroll_holds: readonly ScrollHold[] };

/** SIS-1816 KTD10 — a capture is identified by (state, viewport, text size); the size is css px, 16 the browser default. SIS-1818 adds the page it must be taken on. */
export type MatrixCell = { readonly state_id: string; readonly viewport: Viewport; readonly text_size_px: number; readonly on_ready?: CollectOptions["on_ready"] } & StepSource;

/** A capture the loop kept, with its wall time. */
export type CapturedCell = { readonly state_id: string; readonly viewport: Viewport; readonly text_size_px: number; readonly wall_ms: number };

/** A contract transition paired with the concrete viewport and text size at which its rule must be observed. */
export type MatrixTransition = { readonly transition: TransitionRef; readonly viewport: Viewport; readonly text_size_px: number };

export type MatrixDriver = {
  newContext(): Promise<void>;
  goto(target: Target, state: string): Promise<void>;
  acknowledgeLoad?(target: Target, state: string): Promise<void>;
  afterLoad?(target: Target): Promise<void>;
  prepare?(steps: readonly SetupInstruction[]): Promise<Result<void, string>>;
  remember?(state: string): Promise<void>;
  canResume?(state: string): Promise<boolean>;
  setViewportSize(viewport: Viewport): Promise<void>;
  /** SIS-1816 KTD10 / ADR-0094:D54 — the browser's default font size, applied without a reload; the collector confirms it. */
  setTextSize(text_size_px: number): Promise<void>;
  /** Every declared state whose confirmation currently holds, in declaration order — the page's own word. */
  detectStates(): Promise<readonly string[]>;
  driveAction(action_id: string): Promise<void>;
  /** Confirm (never search for) the requested state; the page must already hold it. */
  awaitRequestedState(state_id: string): Promise<void>;
  capture(cell: MatrixCell): Promise<{ readonly wall_ms: number; readonly failure?: CollectionFailure }>;
  captureTransition(transition: TransitionRef, source: StepSource): Promise<void>;
  /** SIS-1818 KTD3 — perform one data-change or scroll step on the page as it is; an Err is the page's own error. */
  runStep(step: PageStep): Promise<Result<StepReached, string>>;
  /** SIS-1818 KTD4 / ADR-0094:D69 — the document's `performance.timeOrigin`, which a reload renews. */
  loadIdentity(): Promise<number>;
  /** SIS-1818 KTD3 / ADR-0094:D72 — set each scrolled subject back to its offset and confirm it within 0.5 px. */
  holdScroll(holds: readonly ScrollHold[]): Promise<Result<void, string>>;
};

/**
 * NOTE SIS-1816 KTD9 — the matrix is the capture plan in the order the loop visits it: each requested state with the
 * captures `planCaptures` derived for it (viewport × text size), and each transition at each of its keys. `viewports`
 * is the lane: every viewport a capture or transition of this plan is taken at. A lane split keeps every state and
 * narrows `viewports`, and the loop captures the keys of a state whose viewport is in the lane.
 */
export type MatrixPlan = {
  /** A graded text value used to confirm an input must not already hold before that input. */
  readonly actionWitnesses?: readonly string[];
  readonly setup?: readonly StateSetup[];
  readonly binding: Binding;
  readonly states: readonly MatrixState[];
  readonly viewports: readonly Viewport[];
  /** The unsplit matrix's layout for initial loads and arrival actions. */
  readonly arrival_viewport?: Viewport;
  /** Declared transitions the contract's rules need (`applicability.transition`), driven from the live page when it holds `from`. */
  readonly transitions: readonly MatrixTransition[];
  /** `--url` / `--fixture ID` pin the document. With `--fixture @binding` each state keeps its own navigation. */
  readonly document?: { readonly fixture_id: string };
};

/**
 * NOTE SIS-1818 review i-hkbd / ADR-0092:D17, D19 — a planned state with the document it is on. A state with no target
 * of its own is on the document of the nearest earlier state that names one, in the order the capture plan wrote. Step
 * ordering can move that naming state AFTER it, so the loop cannot recover the document from the page it happens to
 * hold; it is resolved once, before reordering, and carried here. Absent when no earlier state names a document.
 */
export type MatrixState = PlannedState & { readonly document?: Target };

type MatrixPlanOptions = Pick<MatrixPlan, "actionWitnesses" | "setup" | "arrival_viewport" | "document">;

/** The matrix of a capture plan: its transitions flattened in capture order, its lane every viewport it captures at. */
export function matrixPlanOf(binding: Binding, capture: CapturePlan, options: MatrixPlanOptions = {}): MatrixPlan {
  const transitions = capture.transitions.flatMap((t) => t.captures.map((k) => ({ transition: t.transition, viewport: k.viewport, text_size_px: k.text_size_px })));
  const viewports = new Map<string, Viewport>();
  for (const k of [...capture.states.flatMap((s) => s.captures), ...transitions]) if (!viewports.has(viewportName(k.viewport))) viewports.set(viewportName(k.viewport), k.viewport);
  return { binding, states: stepOrderOf(binding, capture.states, options.document), viewports: [...viewports.values()], transitions, ...options };
}

/**
 * The plan of a contract with no lists (what `planCaptures` gives one): every state at every viewport at 16, and
 * each transition at its viewport at 16.
 */
export function uniformMatrixPlan(p: MatrixPlanOptions & { readonly binding: Binding; readonly states: readonly string[]; readonly viewports: readonly Viewport[]; readonly transitions: readonly TransitionAtViewport[] }): MatrixPlan {
  const { binding, states, viewports, transitions, ...options } = p;
  const atDefault = (viewport: Viewport): CaptureKey => ({ viewport, text_size_px: DEFAULT_TEXT_SIZE_PX });
  return matrixPlanOf(binding, { states: states.map((state_id) => ({ state_id, captures: viewports.map(atDefault) })), transitions: transitions.map((t) => ({ transition: t.transition, captures: [atDefault(t.viewport)] })) }, options);
}

/** A key the correct-page run holds a snapshot at: a state capture, or a transition's before or after snapshot. */
export type CapturedKey = { readonly state_id: string; readonly viewport: Viewport; readonly text_size_px: number };

/**
 * NOTE SIS-1820 KTD3 / ADR-0094:D105 — one edit's plan, derived from what the correct-page run CAPTURED, never re-planned
 * from the contract: a key the correct page never captured would have no correct verdict to pair with (KTD9). It holds
 * S at every key the correct run holds a snapshot of S; every planned transition from or into S that a rule citing
 * the clause judges; each such transition's from-state with no keys of its own (the loop still reaches it and drives
 * the transition from it); and, for a `same-as` rule citing the clause that is judged in S, its other state at the keys
 * the correct run captured it, which the loop captures WITHOUT the edit. The correct plan's state order and each
 * state's document are kept, so ADR-0092:D19's step ordering applies unchanged.
 */
export function editPlanOf(plan: MatrixPlan, captured: readonly CapturedKey[], rules: readonly ClaimSpec[], clause: string, state_id: string): MatrixPlan {
  const keysOf = (state: string): CaptureKey[] => {
    const keys = new Map<string, CaptureKey>();
    for (const k of captured) if (k.state_id === state) keys.set(`${viewportName(k.viewport)}@${k.text_size_px}`, { viewport: k.viewport, text_size_px: k.text_size_px });
    return [...keys.values()];
  };
  const citing = rules.filter((r) => r.source_obligation_id === clause);
  const same = (a: TransitionRef, b: TransitionRef): boolean => a.from === b.from && a.action_id === b.action_id && a.to === b.to;
  const transitions = plan.transitions.filter((t) => (t.transition.from === state_id || t.transition.to === state_id) && citing.some((r) => r.applicability.transition !== undefined && same(r.applicability.transition, t.transition)));
  // A rule with no state words of its own is judged in its obligation's states, which may include S.
  const judgedIn = (r: ClaimSpec, state: string): boolean => {
    const { state: one, states } = r.applicability;
    if (one === undefined && states === undefined) return true;
    return one === state || states === "all" || (states !== undefined && states.includes(state));
  };
  const others = new Set(citing.filter((r) => isSameAsRule(r) && judgedIn(r, state_id)).flatMap((r) => { const other = sameAsStateOf(r); return other === undefined || other === state_id ? [] : [other]; }));
  const reachedOnly = new Set(transitions.filter((t) => t.transition.to === state_id).map((t) => t.transition.from));
  const keyed = (s: MatrixState): MatrixState | undefined => {
    if (s.state_id === state_id || others.has(s.state_id)) return { ...s, captures: keysOf(s.state_id) };
    if (reachedOnly.has(s.state_id) || transitions.some((t) => t.transition.from === s.state_id)) return { ...s, captures: [] };
    return undefined;
  };
  const states = plan.states.flatMap((s) => { const k = keyed(s); return k === undefined ? [] : [k]; });
  // S reached only as a transition's after-state is not a planned state of the correct run; it is still captured.
  if (!states.some((s) => s.state_id === state_id)) states.push({ state_id, captures: keysOf(state_id) });
  const viewports = new Map<string, Viewport>();
  for (const k of [...states.flatMap((s) => s.captures), ...transitions]) if (!viewports.has(viewportName(k.viewport))) viewports.set(viewportName(k.viewport), k.viewport);
  return { ...plan, states, transitions, viewports: [...viewports.values()] };
}

/** SIS-1818 KTD17 / ADR-0092:D17 — every load a run makes is one of three kinds, counted apart. */
export type PageLoads = { readonly state_matrix: number; readonly transition_resets: number; readonly step_resets: number };

/**
 * NOTE SIS-1820 KTD1 / ADR-0094:D105, D108 — the three page operations an edit run adds to the loop, passed as an
 * optional third argument so a run with no edits makes exactly today's calls (ADR-0094:D27) and every existing driver
 * double stays as it is. `state_id` is the edit's state S. The loop decides WHEN each runs; the driver decides how.
 */
export type EditHooks = {
  readonly state_id: string;
  /** Whether the requested state's confirmation held when the driver last awaited it: the page's word, not a label. */
  confirmed(): Promise<boolean>;
  /** ADR-0094:D108's page fingerprint at the page's current viewport and text size, taken once D4's readiness holds (D124); an Err is the page's error. */
  fingerprint(): Promise<Result<string, string>>;
  /** The browser driver can read the second print inside the capture. Standalone drivers settle separately. */
  fingerprint_on_ready?(guard: JSHandle<CaptureGuard>): Promise<Result<string, string>>;
  /**
   * ADR-0094:D124 — when the page was resized since S was last confirmed, D101's re-check without a capture: wait,
   * within the run's timeout, for S's confirmation to hold again. ADR-0094:D126 — `after` names what it follows: after
   * a before-fingerprint it reads S on the live page and collects only when S does not hold; after a resize it collects
   * first (`reconfirmSteps`). It judges nothing and fails nothing: the loop goes on either way, and the capture's own
   * re-check decides each cell.
   */
  reconfirm(after: ReconfirmAfter): Promise<void>;
  /** Apply the edit to the page as it is; an Err is the edit's own error (ADR-0094:D107). */
  apply(): Promise<Result<void, string>>;
};

/** ADR-0094:D124, D126 — what a re-confirmation follows: a before-fingerprint that just settled the page, or a resize. */
export enum ReconfirmAfter {
  Fingerprint = "fingerprint",
  Resize = "resize",
}

/** The three page operations a re-confirmation is made of, injected so the order can be tested without a browser. */
export type ReconfirmSteps = {
  /** S's confirmation read on the live page. */
  readonly readLive: () => Promise<boolean>;
  /** A collection that observes only the confirmation's subject (ADR-0094:D125), and the confirmation read in it. */
  readonly holdsInSnapshot: () => Promise<boolean>;
  /** Wait, within the run's timeout, for the confirmation to hold on the page. */
  readonly awaitHolds: () => Promise<boolean>;
};

/**
 * NOTE ADR-0094:D124, D126 — a re-confirmation reads S's confirmation, and when it does not hold waits for it and
 * collects once more. After a before-fingerprint (D126) the page has just passed D4's readiness at this size with
 * nothing done to it since, so the old element D101 guards against (one that lingers just after a resize) is gone,
 * and a live read stands in for the first collection: on PR #1096 that saves one collection per key after the first,
 * per edit. After a resize with no fingerprint between (the return to the arrival layout) the first read is a
 * collection, as D124 says.
 */
export async function reconfirmSteps(after: ReconfirmAfter, steps: ReconfirmSteps): Promise<void> {
  switch (after) {
    case ReconfirmAfter.Fingerprint:
      if (await steps.readLive()) return;
      break;
    case ReconfirmAfter.Resize:
      if (await steps.holdsInSnapshot()) return;
      break;
  }
  if (await steps.awaitHolds()) await steps.holdsInSnapshot();
}

export enum EditReachKind {
  /** S was not reached on the edit's own load: an arrival, a step or the confirmation failed. */
  Unreached = "unreached",
  /** The edit could not be applied, or the page could not be fingerprinted. */
  Failed = "failed",
  /** The edit was applied at every reach of S, with the fingerprints around its first application. */
  Applied = "applied",
}

/** ADR-0094:D108 — one capture key of S, with the page's fingerprint before and after the edit was applied. */
export type FingerprintPair = { readonly viewport: Viewport; readonly text_size_px: number; readonly before: string; readonly after: string };

export type EditReach =
  | { readonly kind: EditReachKind.Unreached; readonly detail: string }
  | { readonly kind: EditReachKind.Failed; readonly error: string }
  | { readonly kind: EditReachKind.Applied; readonly fingerprints: readonly FingerprintPair[] };

export type MatrixReport = {
  readonly captures: readonly CapturedCell[];
  readonly page_loads: PageLoads;
  readonly collection_failures: readonly CollectionFailure[];
  /** SIS-1820 — present only when the loop was given edit hooks: how the edit's run reached S. */
  readonly edit?: EditReach;
};

export type MatrixError = { readonly code: "page-unreachable" | "driver-failed"; readonly message: string };

/** The target a state's setup names: the CLI document when supplied (including its rest state), otherwise its `navigate` fixture id; plus its harness and fault triggers. `undefined` = the state is reached by an action and no document was supplied. */
export function targetOf(plan: Pick<MatrixPlan, "binding" | "document">, stateId: string): Target | undefined {
  const state = plan.binding.states.find((s) => s.state_id === stateId);
  // The CLI document is still the run's artifact when the requested state is
  // absent from the binding. Load it so the failure retains fixture identity;
  // state confirmation will then terminate as `state-unreachable`.
  if (state === undefined) return plan.document === undefined ? undefined : { fixture_id: plan.document.fixture_id, harness_id: null };
  // `--url` / `--fixture ID` chooses the document for the whole matrix. A rest state
  // rightly has `setup: []`: it still needs that document loaded before its
  // confirmation can be observed (the calibration map is such a state).
  let fixture_id: string | undefined = plan.document?.fixture_id;
  let harness_id: string | null = null;
  const faults: string[] = [];
  for (const step of state.setup) {
    switch (step.kind) {
      case SetupStepKind.Navigate:
        fixture_id ??= step.fixture_id;
        break;
      case SetupStepKind.Harness:
        harness_id = step.harness_id;
        break;
      case SetupStepKind.Fault:
        faults.push(step.trigger_id);
        break;
      case SetupStepKind.Viewport:
        break; // planCaptures handles the layout before the matrix starts (KTD4).
      case SetupStepKind.DataChange:
      case SetupStepKind.Scroll:
        break; // SIS-1818 KTD2 — these steps act on the page after arrival; they never choose the document
    }
  }
  if (fixture_id === undefined) return undefined;
  return { fixture_id, harness_id, ...(faults.length > 0 ? { fault_trigger_ids: faults } : {}) };
}

const sameTarget = (a: Target | undefined, b: Target | undefined): boolean =>
  a !== undefined && b !== undefined && a.fixture_id === b.fixture_id && a.harness_id === b.harness_id && (a.fault_trigger_ids ?? []).join(",") === (b.fault_trigger_ids ?? []).join(",");

/** SIS-1818 — the steps that act on an arrived page (ADR-0094:D70), as opposed to those that choose or set it up. */
export type PageStep = DataChangeStep | ScrollStep;

function isPageStep(step: SetupStep): step is PageStep {
  switch (step.kind) {
    case SetupStepKind.DataChange:
    case SetupStepKind.Scroll:
      return true;
    case SetupStepKind.Navigate:
    case SetupStepKind.Viewport:
    case SetupStepKind.Harness:
    case SetupStepKind.Fault:
      return false;
  }
}

/** A state's page steps in written order; none for a state the binding does not declare. */
function pageStepsOf(binding: Binding, stateId: string): readonly PageStep[] {
  return (binding.states.find((s) => s.state_id === stateId)?.setup ?? []).filter(isPageStep);
}

/** The text a failed step's captures carry: the step, what it named, and the page's own error (ADR-0094:D67). */
function stepFailureDetail(step: PageStep, error: string): string {
  switch (step.kind) {
    case SetupStepKind.DataChange:
      return `data-change step "${step.change_id}" failed: ${error}`;
    case SetupStepKind.Scroll:
      return `scroll step on subject "${step.subject}" failed: ${error}`;
  }
}

/**
 * NOTE SIS-1818 KTD5 / ADR-0092:D19 — the order of a plan's states. A state whose steps change the page moves to just
 * after the last step-free state on its document, so the step-free states are all captured before any step dirties
 * that document, and each later stepped state costs one step reset. Only stepped states move, and they keep their
 * order among themselves, so a plan with no step is returned element for element (ADR-0094:D27). A state with no
 * target is on the page it is reached from: the document of the nearest earlier state that names one. A state with
 * no document at all, or a document with no step-free state, keeps its place.
 */
function stepOrderOf(binding: Binding, planned: readonly PlannedState[], document: MatrixPlan["document"]): readonly MatrixState[] {
  const probe: MatrixPlan = { binding, states: planned, viewports: [], transitions: [], ...(document === undefined ? {} : { document }) };
  const docKey = (t: Target): string => `${t.fixture_id}|${t.harness_id ?? ""}|${(t.fault_trigger_ids ?? []).join(",")}`;
  let lastNamed: Target | undefined;
  const states: readonly MatrixState[] = planned.map((p) => {
    lastNamed = targetOf(probe, p.state_id) ?? lastNamed;
    return lastNamed === undefined ? p : { ...p, document: lastNamed };
  });
  const docOf = states.map((s) => (s.document === undefined ? undefined : docKey(s.document)));
  const stepped = states.map((planned) => pageStepsOf(binding, planned.state_id).length > 0);
  const lastStepFree = new Map<string, number>();
  states.forEach((_, i) => {
    const doc = docOf[i];
    if (doc !== undefined && !stepped[i]) lastStepFree.set(doc, i);
  });
  const moves = (i: number): boolean => stepped[i]! && docOf[i] !== undefined && lastStepFree.has(docOf[i]!);
  if (!states.some((_, i) => moves(i))) return states;
  const ordered: MatrixState[] = [];
  states.forEach((state, i) => {
    if (moves(i)) return;
    ordered.push(state);
    const doc = docOf[i];
    if (doc !== undefined && lastStepFree.get(doc) === i) states.forEach((other, j) => moves(j) && docOf[j] === doc && ordered.push(other));
  });
  return ordered;
}

/**
 * NOTE SIS-1816 KTD10 / ADR-0094:D54 — a state's captures in the loop's order: the size groups 16 first, then
 * ascending, and inside each the viewports wide → narrow, as the one size of a run always was. A state is reached at
 * 16, so its 16 captures come straight from the arrival and each later size is one change of the page's setting.
 */
const sizeRank = (text_size_px: number): number => (text_size_px === DEFAULT_TEXT_SIZE_PX ? 0 : text_size_px);
export const captureOrder = (a: CaptureKey, b: CaptureKey): number =>
  sizeRank(a.text_size_px) - sizeRank(b.text_size_px) || b.viewport.w - a.viewport.w || b.viewport.h - a.viewport.h;

// An action may reach a state before its own setup runs. Use transition sides only
// to fill missing cells, whether the captures shared a lane or ran in separate jobs.
export function stateSnapshots(parts: readonly { snapshots: readonly Snapshot[]; transitions: readonly TransitionCapture[] }[]): Snapshot[] {
  const selected = new Map<string, Snapshot>();
  const add = (snapshot: Snapshot) => {
    const { viewport, text_size_px } = snapshot.environment;
    const key = JSON.stringify([snapshot.state_id, viewport.w, viewport.h, text_size_px ?? DEFAULT_TEXT_SIZE_PX]);
    if (!selected.has(key)) selected.set(key, snapshot);
  };
  for (const part of parts) for (const snapshot of part.snapshots) add(snapshot);
  for (const part of parts) for (const t of part.transitions) {
    add(t.before);
    add(t.after);
  }
  return [...selected.values()];
}

export async function runMatrix(plan: MatrixPlan, driver: MatrixDriver, edit?: EditHooks, isolated = false): Promise<Result<MatrixReport, MatrixError>> {
  const captures: CapturedCell[] = [];
  const failures: CollectionFailure[] = [];
  const page_loads = { state_matrix: 0, transition_resets: 0, step_resets: 0 };
  // State actions are layout-sensitive. Apply them at the widest requested
  // viewport, then capture wide → narrow. This keeps a desktop capture from
  // inheriting a mobile-layout debounce while retaining one page/context and
  // one load per distinct fixture.
  const viewports = [...plan.viewports].sort((left, right) => right.w - left.w || right.h - left.h);
  const arrivalViewport = plan.arrival_viewport ?? viewports[0]!;
  const lane = new Set(plan.viewports.map(viewportName));
  let current: Target | undefined;
  // NOTE SIS-1816 KTD10 — the page's text size. A size holds across reloads (the KTD10 probe), so the loop returns
  // to 16 before every state's arrival and every transition's reset: a size left at 20 would reach, and capture,
  // every later state at the wrong size. A change to the size the page already has is skipped, so a run whose plan
  // holds only 16 never calls the driver.
  let textSize = DEFAULT_TEXT_SIZE_PX;
  const setTextSize = async (text_size_px: number): Promise<void> => {
    if (text_size_px === textSize) return;
    await driver.setTextSize(text_size_px);
    textSize = text_size_px;
  };
  // A failure is recorded once per (state, text size): the first viewport's reason stands for its size, as it did
  // for the one size a run had, and a failure at 20 never hides behind one at 16 (the evaluator reads each size's own).
  const fail = (state_id: string, text_size_px: number, reason: UnverifiedReason, detail: string): void => {
    if (!failures.some((f) => f.state_id === state_id && (f.text_size_px ?? DEFAULT_TEXT_SIZE_PX) === text_size_px)) failures.push({ state_id, text_size_px, reason, detail });
  };
  // NOTE SIS-1818 KTD3 / ADR-0092:D18 — whether the page holds an earlier state's steps. It is set as soon as a step
  // is ASKED to run, before its answer: a failed scroll may still have moved the subject, and a failed change may have
  // written part of itself in the page's own store. Every load clears it.
  const setup = planSetup(plan, arrivalViewport, edit !== undefined);
  const hasSetupScroll = [...setup.values()].some(entry => entry.route.steps.some(s => s.kind === "scroll"));
  const checkpoints = new Set([...setup.values()].map(s => s.resume?.state));
  let checkpoint: { state: string; load: number } | undefined;
  // An on-load sequence establishes a session. Subsequent states explicitly
  // naming that session keep its interactions, including through a resize.
  let session: { name: string; load: number } | undefined;
  let holdsSteps = false;
  const prepare = async (route: StateSetup, steps: readonly SetupInstruction[]): Promise<Result<void, string>> => {
    // Even a failed action can leave a partially changed page.
    holdsSteps = true;
    if (current === undefined) return err("setup has no document");
    const result = !steps.length ? ok(undefined) : driver.prepare ? await driver.prepare(steps) : err("driver cannot perform declarative setup");
    if (result.ok && route.mode === "on-load") {
      session = { name: route.name, load: await driver.loadIdentity() };
      holdsSteps = false;
    }
    return result;
  };
  const goto = async (target: Target, state: string): Promise<void> => {
    await driver.goto(target, state);
    session = undefined;
    holdsSteps = false;
  };
  // NOTE SIS-1818 KTD3, KTD4 / ADR-0094:D69, D70 — establish a state's steps on the arrived page: read the load
  // identity first (the arrival may itself have loaded a document, which is not a step's reload), then run each step
  // in written order. The first failure stops the state; its detail names the step and the page's error.
  const runSteps = async (state_id: string): Promise<Result<StepSource, string>> => {
    const load_identity = await driver.loadIdentity();
    const holds: ScrollHold[] = [];
    for (const step of pageStepsOf(plan.binding, state_id)) {
      holdsSteps = true;
      const reached = await driver.runStep(step);
      if (!reached.ok) return err(stepFailureDetail(step, reached.error));
      if (reached.value.kind === SetupStepKind.Scroll) {
        const { subject, offset } = reached.value;
        const at = holds.findIndex((h) => h.subject === subject);
        if (at >= 0) holds.splice(at, 1);
        holds.push({ subject, offset });
      }
    }
    return ok({ load_identity, scroll_holds: holds });
  };
  // ADR-0094:D72 — a scrolled state's offsets are set back before every capture; a state with no scroll makes no call.
  const holdScroll = async (holds: readonly ScrollHold[]): Promise<Result<void, string>> => {
    if (!hasSetupScroll && holds.length === 0) return ok(undefined);
    const held = await driver.holdScroll(holds);
    return held.ok || holds.length === 0 ? held : err(`scroll of ${holds.map((h) => `"${h.subject}"`).join(", ")} could not be held: ${held.error}`);
  };
  const captureAction = async ({ transition, text_size_px }: MatrixTransition, source: StepSource): Promise<void> => {
    const held = await holdScroll(source.scroll_holds);
    if (!held.ok) {
      fail(`${transition.from}|${transition.action_id}`, text_size_px, UnverifiedReason.StateUnreachable, `transition ${transition.action_id} starts from "${transition.from}": ${held.error}`);
      return;
    }
    await driver.captureTransition(transition, source);
    // NOTE SIS-1820 KTD4 — a transition INTO S is captured with the edit, which the driver applies after the
    // after-state confirmation (ADR-0094:D105). The page then holds the edit, so the next state on this document
    // reloads rather than inheriting it: S itself is fingerprinted on a clean reach.
    // A later independent entry must prove its own input on a clean document.
    if (transition.to === edit?.state_id || plan.actionWitnesses?.includes(transition.to)) holdsSteps = true;
  };
  // NOTE SIS-1820 KTD1, KTD4 / ADR-0094:D105 — the edit run's state. Until S is reached the edit reads unreached. An
  // apply marks the page as holding steps BEFORE it runs, as `runSteps` does for a step: a script that half-ran still
  // leaves residue, so a later state on this document reloads (counted as a step reset) and is never captured edited.
  // Any failure ends the edit's run at once: the edit is broken, and nothing after it can change that.
  let editReach: EditReach | undefined = edit === undefined || !plan.states.some(state => state.state_id === edit.state_id) ? undefined : { kind: EditReachKind.Unreached, detail: `the edit's state "${edit.state_id}" was never reached on its own load` };
  const applyEdit = async (hooks: EditHooks): Promise<boolean> => {
    holdsSteps = true;
    const applied = await hooks.apply();
    if (applied.ok) return true;
    editReach = { kind: EditReachKind.Failed, error: applied.error };
    return false;
  };
  try {
    await driver.newContext();
    states: for (const planned of plan.states) {
      const state = planned.state_id;
      await setTextSize(DEFAULT_TEXT_SIZE_PX);
      await driver.setViewportSize(arrivalViewport);
      // Reach the state — by a load when it names a document the page does not hold, otherwise by the
      // action declared to arrive at it from wherever the page is. Confirmation comes AFTER (R2).
      // A load lands on the document's rest state, which is not necessarily the requested one: a
      // matrix that opens on `pressed` still has to press (SIS-1384 trial: the load-then-confirm path
      // skipped the arrival and timed out on a state the page was never asked to enter).
      // NOTE SIS-1818 review i-hkbd — a state with no target of its own is still on a document: the one resolved for
      // it before step ordering. A rest state moved ahead of the state naming its document would otherwise run on no
      // page at all. Loading it here is a state_matrix load (ADR-0092:D17); a page already holding it loads nothing.
      const target = targetOf(plan, state) ?? planned.document;
      const entry = setup.get(state);
      const inSession = !holdsSteps && entry?.route.mode === "on-load" && session?.name === entry.route.name
        && sameTarget(current, target) && session.load === await driver.loadIdentity();
      const resume = entry?.resume;
      const reuse = resume && checkpoint && resume.state === checkpoint.state && sameTarget(current, target)
        && checkpoint.load === await driver.loadIdentity() && await driver.canResume?.(checkpoint.state);
      checkpoint = undefined;
      if (target !== undefined && !sameTarget(current, target)) {
        await goto(target, state);
        page_loads.state_matrix += 1;
        current = target;
      } else if ((holdsSteps || entry || session) && current !== undefined && !reuse && !inSession) {
        // ADR-0092:D18 — the state is on the document the page holds (or names none), and the page holds an earlier
        // state's steps: reload it so this state never inherits another state's change or scroll.
        await goto(current, state);
        page_loads.step_resets += 1;
      }
      const arrival = plan.binding.actions.find((a) => a.expected_after_state === state);
      const witnessError = (held: readonly string[]) => plan.actionWitnesses?.includes(state) && held.includes(state)
        ? `text confirming "${state}" already held before action "${arrival?.action_id}" and cannot prove it took effect`
        : undefined;
      const prepared = entry && !inSession ? await prepare(entry.route, entry.steps.slice(reuse ? resume.skip : 0)) : ok(undefined);
      const held = !prepared.ok || ((isolated || entry) && !arrival) ? [] : await driver.detectStates();
      if (prepared.ok && !held.includes(state)) {
        // A state that has no arrival action can still have reached its declared
        // error face. Let the collector observe that face before classifying the
        // cell as unreachable: an ambient product failure is evidence, while a
        // bare early return would erase it as `state-unreachable`.
        if (arrival !== undefined && current !== undefined) await driver.driveAction(arrival.action_id);
      }
      const keys = planned.captures.filter((k) => lane.has(viewportName(k.viewport))).sort(captureOrder);
      // ADR-0094:D70 — the state's steps run after its arrival and before its confirmation. ADR-0094:D67 — a failed
      // step fails every capture of the state, once per planned text size, and none is taken under its label.
      const conflict = witnessError(held);
      const source = conflict ? err(conflict) : prepared.ok ? await runSteps(state) : prepared;
      if (!source.ok) {
        for (const { text_size_px } of keys) fail(state, text_size_px, UnverifiedReason.StateUnreachable, source.error);
      } else {
        await driver.awaitRequestedState(state);
        if (checkpoints.has(state)) await driver.remember?.(state);
      }
      // NOTE SIS-1820 U4 / ADR-0094:D105, D108 — S is reached as any state is (its load, arrival, steps and
      // confirmation, above). Then: a fingerprint at every key S will be captured at, taken the way the capture is
      // (same size, viewport and hover re-arrival), a return to the arrival layout at 16 (a size persists across
      // reloads, and the resize lost any hover), and the edit applied. The after fingerprint of each key is taken just
      // before that key's capture, below. Unreached on its own load, the edit ends with no edit applied. ADR-0094:D124
      // — so that each pair is taken by the same sequence on a page that rebuilds on resize, every fingerprint waits for
      // D4's readiness, and S is re-confirmed after each before-fingerprint and before the edit is applied.
      const editHooks = edit !== undefined && state === edit.state_id ? edit : undefined;
      // A transition job already owns an untouched page at the target viewport. Its first
      // navigation IS the reset. captureTransition confirms both sides around the real input.
      if (isolated && plan.transitions.length && !keys.length) {
        const t = plan.transitions[0]!;
        if (!source.ok) {
          fail(`${state}|${t.transition.action_id}`, t.text_size_px, UnverifiedReason.StateUnreachable, source.error);
          if (editHooks) editReach = { kind: EditReachKind.Unreached, detail: source.error };
          continue;
        }
        page_loads.state_matrix--;
        page_loads.transition_resets++;
        if (editHooks && !await editHooks.confirmed()) {
          editReach = { kind: EditReachKind.Unreached, detail: "unconfirmed edit source " + state };
          break states;
        }
        if (editHooks && !await applyEdit(editHooks)) break states;
        editReach = undefined; // Only state jobs supply before/after fingerprint pairs.
        await captureAction(t, source.value);
        continue;
      }
      const before = new Map<string, string>();
      const fingerprints: FingerprintPair[] = [];
      const hoverRedrive = (index: number, viewport: Viewport): boolean =>
        (index > 0 || viewport.w !== arrivalViewport.w || viewport.h !== arrivalViewport.h) && arrival?.action.kind === ActionKind.Hover && current !== undefined;
      const keyOf = (viewport: Viewport, text_size_px: number): string => `${viewportName(viewport)}@${text_size_px}`;
      if (editHooks !== undefined) {
        if (!source.ok || !(await editHooks.confirmed())) {
          editReach = { kind: EditReachKind.Unreached, detail: source.ok ? `the edit's state "${state}" was not confirmed on its own load` : `the edit's state "${state}" was not reached on its own load: ${source.error}` };
          break states;
        }
        for (const [index, { viewport, text_size_px }] of keys.entries()) {
          await setTextSize(text_size_px);
          await driver.setViewportSize(viewport);
          if (hoverRedrive(index, viewport)) {
            await driver.driveAction(arrival!.action_id);
            await driver.awaitRequestedState(state);
          }
          const held = await holdScroll(source.value.scroll_holds);
          if (!held.ok) {
            editReach = { kind: EditReachKind.Failed, error: held.error };
            break states;
          }
          const print = await editHooks.fingerprint();
          if (!print.ok) {
            editReach = { kind: EditReachKind.Failed, error: print.error };
            break states;
          }
          before.set(keyOf(viewport, text_size_px), print.value);
          // NOTE ADR-0094:D124 — leave this key as the capture loop leaves it, after its capture's D101 re-check: with
          // S confirmed again. Otherwise the next key's before-fingerprint starts from a page still rebuilding here
          // while its after-fingerprint starts from a settled one (a no-op edit then reads changed). ADR-0094:D126 — the
          // fingerprint just waited for D4's readiness at this size, so S is read on the live page, and a snapshot is
          // collected only when S does not hold.
          await editHooks.reconfirm(ReconfirmAfter.Fingerprint);
        }
        await setTextSize(DEFAULT_TEXT_SIZE_PX);
        await driver.setViewportSize(arrivalViewport);
        if (keys.length > 0 && arrival?.action.kind === ActionKind.Hover && current !== undefined) {
          await driver.driveAction(arrival.action_id);
          await driver.awaitRequestedState(state);
        }
        // NOTE ADR-0094:D124 (closes D123's named limit) — the round trip may leave the page rebuilding at the arrival
        // size. The edit is applied to S (D105), so S is re-confirmed first: a script edit then acts on S's elements,
        // not on ones the rebuild replaces, and the arrival key's after-fingerprint is taken on S, as its before was.
        // This is not a confirmation of S for D123: the arrival capture after the round trip is still re-checked.
        await editHooks.reconfirm(ReconfirmAfter.Resize);
        if (!(await applyEdit(editHooks))) break states;
      }
      for (const [index, { viewport, text_size_px }] of keys.entries()) {
        await setTextSize(text_size_px);
        await driver.setViewportSize(viewport);
        // NOTE A hover state is a pointer POSITION, not a document property: the resize reflows the
        // hovered target out from under the pointer and the browser delivers `mouseleave`, so the
        // narrower capture would snapshot the rest state under the hover label (SIS-1318: C13 hovered
        // read `subject-missing` at 375 only). Re-arrive by the same hover at every later viewport.
        // A text-size change reflows the page the same way, and every later key differs from the one
        // before it in viewport or size, so every later key re-arrives (SIS-1816 KTD10).
        // Click arrivals are NOT re-driven — a toggle (pin/unpin) re-clicked would leave the state.
        if ((index > 0 || viewport.w !== arrivalViewport.w || viewport.h !== arrivalViewport.h) && arrival?.action.kind === ActionKind.Hover && current !== undefined) {
          await driver.driveAction(arrival.action_id);
          await driver.awaitRequestedState(state);
          // ADR-0094:D105 — a hover re-arrival reaches S again, so the edit is applied again before this capture.
          if (editHooks !== undefined && !(await applyEdit(editHooks))) break states;
        }
        if (!source.ok) break;
        // The hold comes after this key's viewport and size changes and after any hover re-drive, whose reflow could
        // otherwise undo the scroll; a capture that cannot hold its offset fails alone (ADR-0094:D72).
        const held = await holdScroll(source.value.scroll_holds);
        if (!held.ok) {
          fail(state, text_size_px, UnverifiedReason.StateUnreachable, held.error);
          continue;
        }
        // Compare both pages at their first settled read. A confirmation retry can see a
        // remounted element missing from both first reads and must not replace just one print.
        let print: Result<string, string> | undefined;
        const read = editHooks?.fingerprint_on_ready;
        if (editHooks && !read) {
          print = await editHooks.fingerprint();
          if (!print.ok) {
            editReach = { kind: EditReachKind.Failed, error: print.error };
            break states;
          }
        }
        const captured = await driver.capture({ state_id: state, viewport, text_size_px, ...source.value,
          ...(read ? { on_ready: async (guard: JSHandle<CaptureGuard>) => {
            if (print !== undefined) return;
            const candidate = await read(guard);
            return (loadIdentity: number | undefined) => {
              if (loadIdentity === source.value.load_identity) print = candidate;
            };
          } } : {}),
        });
        // A failed capture can return before calling on_ready. Preserve the cell failure and
        // keep later widths. An edit with no comparable pair still fails closed in judgedOrBroken.
        if (editHooks && (print !== undefined || !captured.failure)) {
          if (!print?.ok) {
            editReach = { kind: EditReachKind.Failed, error: print?.error ?? captured.failure?.detail ?? "the page did not settle before its fingerprint" };
            break states;
          }
          const was = before.get(keyOf(viewport, text_size_px));
          if (was !== undefined) fingerprints.push({ viewport, text_size_px, before: was, after: print.value });
        }
        if (captured.failure !== undefined) {
          if (session) holdsSteps = true;
          fail(state, text_size_px, captured.failure.reason, captured.failure.detail);
          continue;
        }
        if (checkpoints.has(state)) checkpoint = { state, load: source.value.load_identity };
        captures.push({ state_id: state, viewport, text_size_px, wall_ms: captured.wall_ms });
      }
      if (editHooks !== undefined) editReach = { kind: EditReachKind.Applied, fingerprints };
      // KTD9 — every transition gets an independent source observation. State confirmations may
      // overlap (for example, an unfocused state predicate can still hold after focus moves), so
      // "the from state still holds" does not prove that a previous action left no residue. Reload
      // the same document, re-establish action-reachable source states, and count those loads apart
      // from the state matrix. The final confirmed result remains live for a dependent state chain
      // (for example, a reveal transition can expose the nested toggle used by the next state).
      if (isolated) continue;
      const plannedTransitions = plan.transitions.filter((t) => t.transition.from === state);
      for (const planned of plannedTransitions) {
        const transition = planned.transition;
        const key = `${state}|${transition.action_id}`;
        if (current === undefined) {
          fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, `transition ${transition.action_id} starts from "${state}", which has no document to re-establish`);
          continue;
        }
        // SIS-1502: prove the interaction at its declared viewport. Reset and
        // source-state arrival must not inherit the previous capture's layout —
        // nor its text size: the source state is re-established at 16, as every state is reached.
        await setTextSize(DEFAULT_TEXT_SIZE_PX);
        await driver.setViewportSize(planned.viewport);
        await goto(current, state);
        page_loads.transition_resets += 1;
        if (entry) {
          const reset = await prepare(entry.route, atWidth(entry.route, planned.viewport.w));
          if (!reset.ok) {
            fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, reset.error);
            continue;
          }
        }
        const arrival = plan.binding.actions.find((action) => action.expected_after_state === state);
        // SIS-1818 / ADR-0094:D70 — a stepped source state is reached by its arrival and then its steps, so a clean
        // load is not expected to hold it before they run.
        const stepped = pageStepsOf(plan.binding, state).length > 0;
        // NOTE SIS-1322 — a load-held source state (one no action reaches) settles asynchronously: the
        // document arrives, then its widgets mount. `detectStates` answers as soon as ANY declared
        // confirmation holds, and an editor that autofocuses on load satisfies a `:focus` state before
        // the widgets exist — so a clean load was judged "does not hold canvas-rest" by a race, not by
        // the page. Give a load-held state its own readiness window first; a state with an arrival is
        // driven as before.
        if (arrival === undefined && !stepped) await driver.awaitRequestedState(state);
        const held = await driver.detectStates();
        const conflict = witnessError(held);
        if (conflict) {
          fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, conflict);
          continue;
        }
        if (!held.includes(state)) {
          if (arrival === undefined && !stepped) {
            fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, `transition ${transition.action_id} starts from "${state}", which a clean load does not hold and no action re-establishes`);
            continue;
          }
          if (arrival !== undefined) await driver.driveAction(arrival.action_id);
        }
        const source = await runSteps(state);
        if (!source.ok) {
          fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, `transition ${transition.action_id} starts from "${state}", whose steps did not re-establish after reset: ${source.error}`);
          continue;
        }
        await driver.awaitRequestedState(state);
        const reestablished = await driver.detectStates();
        if (!reestablished.includes(state)) {
          fail(key, planned.text_size_px, UnverifiedReason.StateUnreachable, `transition ${transition.action_id} starts from "${state}", which was not confirmed after reset`);
          continue;
        }
        // A transition planned at another text size is driven at that size from the re-established source state;
        // a hover source is re-arrived after the size's reflow, as a later capture's is.
        if (planned.text_size_px !== textSize) {
          await setTextSize(planned.text_size_px);
          if (arrival?.action.kind === ActionKind.Hover) {
            await driver.driveAction(arrival.action_id);
            await driver.awaitRequestedState(state);
          }
        }
        // ADR-0094:D105 — a transition from S re-established S after its reset: the edit is applied again before the
        // transition is captured, so its before snapshot is of the edited page.
        if (editHooks !== undefined && !(await applyEdit(editHooks))) break states;
        await captureAction(planned, source.value);
      }
    }
  } catch (e) {
    return err({ code: "page-unreachable", message: String(e).split("\n")[0] ?? String(e) });
  }
  return ok({ captures, page_loads, collection_failures: failures, ...(editReach === undefined ? {} : { edit: editReach }) });
}

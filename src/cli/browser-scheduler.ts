import { type SetupInstruction } from "../core/dvl/setup";
import { withinDeadline } from "../browser/deadline";
import { viewportClassOf } from "../core/evaluate/evaluate";
import { SetupStepKind } from "../core/schema/binding-schema";
import { DEFAULT_TEXT_SIZE_PX } from "../core/scope/scope";
import { availableParallelism } from "node:os";
import { type Viewport, type MatrixDriver, type MatrixPlan } from "./matrix";

/** Split only explicit, independently navigable fixture states. Stateful pages, fault witnesses,
 * timed interactions, text resizing and setup chains retain their original ordered driver. */
export function fixtureJobs(plan: MatrixPlan): MatrixPlan[] | undefined {
  const { binding, states, transitions } = plan;
  const routes = new Map(plan.setup?.map(r => [r.state_id, r]));
  if (binding.state_entry || plan.document || binding.observed_assets?.length || binding.fault_triggers?.length || binding.actions.some(a => a.response)
    || states.some(s => {
      const setup = binding.states.find(b => b.state_id === s.state_id)?.setup;
      const route = routes.get(s.state_id);
      if (route && route.mode !== "isolated") return true;
      if (setup?.[0]?.kind !== SetupStepKind.Navigate) return true;
      return setup.slice(1).some(step => route?.mode !== "isolated" || (step.kind !== SetupStepKind.Harness && step.kind !== SetupStepKind.Scroll))
        || s.captures.some(k => k.text_size_px !== DEFAULT_TEXT_SIZE_PX);
    }) || transitions.some(t => t.text_size_px !== DEFAULT_TEXT_SIZE_PX || !states.some(s => s.state_id === t.transition.from))) return undefined;

  const arrival = plan.arrival_viewport ?? [...plan.viewports].sort((a, b) => b.w - a.w || b.h - a.h)[0]!;
  const jobs: MatrixPlan[] = [];
  for (const state of states) {
    if (!state.captures.length) continue;
    // Use the same wide-to-narrow path on correct and edited pages. Responsive
    // components can retain layout changes made at an intermediate width.
    jobs.push({ ...plan, states: [state], transitions: [], viewports: plan.viewports, arrival_viewport: arrival });
  }
  // Screenshots can reset scrolling or resize the page. An action always starts fresh.
  for (const t of transitions)
    jobs.push({ ...plan, states: [{ state_id: t.transition.from, captures: [] }], transitions: [t], viewports: [t.viewport], arrival_viewport: t.viewport });
  return jobs.length ? jobs : undefined;
}

// All edits share the same queue. An edit with many widths cannot multiply the browser limit.
export function browserQueue(limit: number | (() => number)) {
  let active = 0;
  const long: (() => void)[] = [];
  const short: (() => void)[] = [];
  const startNext = () => {
    if (active >= (typeof limit === "number" ? limit : limit())) return;
    const next = long.shift() ?? short.shift();
    if (next) {
      active++;
      next();
    }
  };
  return async function schedule<T>(work: () => Promise<T>, prioritize = false): Promise<T> {
    // Admit a batch together so later edits can start their multi-width work early.
    await new Promise<void>(start => {
      (prioritize ? long : short).push(start);
      queueMicrotask(startNext);
    });
    try {
      return await work();
    } finally {
      active--;
      // The admission ceiling can have increased during this task.
      startNext();
      if (typeof limit === "function") startNext();
    }
  };
}

export async function drain<T>(jobs: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(jobs);
  return results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

/** Two isolated viewport-class lanes; each preserves the complete state/action sequence.
 * Same-class widths stay serial because their evidence uses the same screenshot filename.
 */
export function matrixGroups(plan: MatrixPlan, workers: 1 | 2): MatrixPlan[] {
  // Serial bindings share a single fault receipt across resizes. Per-layout
  // entry has a separate receipt for each independent browser context.
  const hasFaultSetup = plan.binding.states.some((state) => plan.states.some((planned) => planned.state_id === state.state_id) && state.setup.some((step) => step.kind === SetupStepKind.Fault));
  const independent = plan.binding.state_entry === "per-layout";
  if (!independent && (workers === 1 || hasFaultSetup)) return [plan];
  const classes = [...new Set([...plan.viewports].sort((a, b) => b.w - a.w).map(classLabel))];
  return classes.map(cls => {
    const viewports = plan.viewports.filter(v => classLabel(v) === cls);
    const transitions = plan.transitions.filter(t => classLabel(t.viewport) === cls);
    // A responsive remount can discard input state. For opt-in bindings
    // enter each layout directly, retaining the order of its setup chain.
    const states = independent ? plan.states.filter(s =>
      s.captures.some(k => classLabel(k.viewport) === cls) || transitions.some(t => t.transition.from === s.state_id),
    ) : plan.states;
    const widest = (sizes: readonly Viewport[]) => [...sizes].sort((a, b) => b.w - a.w || b.h - a.h)[0]!;
    const arrival_viewport = independent ? widest(viewports) : plan.arrival_viewport ?? widest(plan.viewports);
    return { ...plan, states, viewports, transitions, arrival_viewport };
  });
}

/** Specialize by layout first. Only an explicitly isolated navigation can
 * start a new context. Later dependent steps and all their actions stay
 * together until another such entry point. These jobs use the ordered driver. */
export function layoutJobs(plan: MatrixPlan): MatrixPlan[] | undefined {
  const { binding } = plan;
  if (binding.state_entry !== "per-layout" || plan.document || binding.observed_assets?.length ||
    binding.fault_triggers?.length || binding.actions.some(a => a.response)) return undefined;
  const isolated = new Set(plan.setup?.filter(route => route.mode === "isolated").map(route => route.state_id));
  if (!isolated.size) return undefined;
  const lanes = matrixGroups(plan, 2);
  const jobs = lanes.flatMap(lane => {
    const blocks: string[][] = [];
    for (const { state_id } of lane.states) {
      const setup = binding.states.find(s => s.state_id === state_id)?.setup;
      const split = isolated.has(state_id) && setup?.[0]?.kind === SetupStepKind.Navigate &&
        setup.slice(1).every(s => s.kind === SetupStepKind.Harness || s.kind === SetupStepKind.Scroll);
      if (split || !blocks.length) blocks.push([]);
      blocks.at(-1)!.push(state_id);
    }
    return blocks.map(block => ({
      ...lane, states: lane.states.filter(s => block.includes(s.state_id)),
      transitions: lane.transitions.filter(t => block.includes(t.transition.from)),
    }));
  });
  if (jobs.length <= lanes.length || jobs.reduce((n,j) => n + j.transitions.length, 0) !== plan.transitions.length) return undefined;
  return jobs;
}

/** At most two lanes. Failure is reported only after every active lane releases its context. */
export async function collectMatrixGroups<T>(plan: MatrixPlan, workers: 1 | 2, collect: (plan: MatrixPlan) => Promise<T>): Promise<T[]> {
  const groups = matrixGroups(plan, workers);
  if (workers === 1) {
    const results: T[] = [];
    for (const group of groups) results.push(await collect(group));
    return results;
  }
  const completed = await Promise.allSettled(groups.map(collect));
  const failed = completed.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  return completed.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
}

/** Abort a timed-out matrix and discard its page in the CLI's finally path.
 * Composite captures allow for confirmation, collection and screenshot deadlines.
 */
export function withDriverDeadlines(driver: MatrixDriver, timeoutMs: number, completionMs = 0,
  queues: Partial<Record<"navigate" | "startDocument" | "interact" | "measure", ReturnType<typeof browserQueue>>> = {}): MatrixDriver {
  const immediate: ReturnType<typeof browserQueue> = work => work();
  const { navigate = immediate, startDocument = immediate, interact = immediate, measure = immediate } = queues;
  const bounded = <T>(phase: string, operation: () => Promise<T>, stages = 1, extraMs = 0) =>
    withinDeadline(phase, stages * (timeoutMs + 1000) + extraMs, operation);
  return {
    newContext: () => bounded("matrix setup", () => driver.newContext()),
    // Start the deadline only after admission. A timed-out queued navigation could
    // otherwise start after the caller had already discarded its page.
    async goto(target, state) {
      // Wait for the host before reserving capacity. A slow acknowledgement
      // can lower the limit while another document is still transferring.
      const { ready } = await startDocument(async () => {
        const loaded = Promise.withResolvers<void>();
        const ready = navigate(async () => {
          await bounded("navigation and harness", () => driver.goto(target, state), 3);
          // Let the next document transfer overlap this page's hydration.
          loaded.resolve();
          if (driver.acknowledgeLoad)
            await bounded("application acknowledgement", () => driver.acknowledgeLoad!(target, state), 2);
        });
        // A failed transfer must release both queues and reach the caller.
        await Promise.race([loaded.promise, ready]);
        return { ready };
      });
      await ready;
      // Always release the hydration slot before driving user actions. Those
      // still count towards the run budget and have a separate setup deadline.
      if (target.harness_id !== null && driver.afterLoad) {
        // A sequence of actions may also need a bounded diagnostic read
        // after a failed wait. This budget starts after the load measurement.
        await interact(() => bounded("post-load harness", () => driver.afterLoad!(target), 2));
      }
    },
    ...(driver.prepare && { prepare: (steps: readonly SetupInstruction[]) => interact(() => bounded("declarative setup", () => driver.prepare!(steps))) }),
    ...(driver.remember && { remember: (state: string) => bounded("setup checkpoint", () => driver.remember!(state)) }),
    ...(driver.canResume && { canResume: (state: string) => bounded("setup confirmation", () => driver.canResume!(state)) }),
    setViewportSize: (viewport) => bounded("viewport", () => driver.setViewportSize(viewport)),
    setTextSize: (text_size_px) => bounded("text size", () => driver.setTextSize(text_size_px)),
    detectStates: () => bounded("state detection", () => driver.detectStates()),
    // Discovery, app readiness and dispatch have separate operational budgets.
    // The browser response ceiling is still 150ms; this envelope cannot grant a pass.
    driveAction: (action) => interact(() => bounded("state action", () => driver.driveAction(action), 3, completionMs + 1150)),
    awaitRequestedState: (state) => bounded("state confirmation", () => driver.awaitRequestedState(state)),
    // Six stages: settle + collect + screenshot, and ADR-0094:D101's re-confirmation wait + second settle and collect.
    capture: (cell) => measure(() => bounded("capture", () => driver.capture(cell), 6)),
    captureTransition: (transition, source) => measure(() => bounded("transition", () => driver.captureTransition(transition, source), 8, completionMs + 1150)),
    // A data-change waits on the page's own transaction, and a scroll on two settle frames; one stage each.
    runStep: (step) => interact(() => bounded("setup step", () => driver.runStep(step))),
    loadIdentity: () => bounded("load identity", () => driver.loadIdentity()),
    holdScroll: (holds) => bounded("scroll hold", () => driver.holdScroll(holds)),
  };
}

const classLabel = (viewport: Viewport) => viewportClassOf(viewport.w);

/** Each edit owns a browser context. Keep live URLs serial and reserve cores for the fixture server. */
export function defaultEditWorkers(url?: string): number {
  return url !== undefined ? 1 : editSlots(availableParallelism());
}

function editSlots(cpu: number): number {
  return Math.max(1, Math.min(6, Math.floor(cpu / 2)));
}

/** Each job owns one page. App-backed fixtures also account for hydration during navigation. */
type BrowserPolicy = { cpu: number; mounts: boolean; usesLocators: boolean; independent: boolean };
export function browserLimits({ cpu, mounts, usesLocators, independent }: BrowserPolicy) {
  const edits = editSlots(cpu);
  // Isolated edits can queue blank tabs and wait on UI actions independently
  // of active measurements. Navigation has its own admission limit.
  const pages = mounts ? 1 + edits + (independent && cpu > edits + 1 ? 1 : 0)
    : usesLocators ? Math.min(12, cpu) : Math.min(24, cpu * 2);
  // A capture holds its slot through the entire stability window. The isolated
  // page pool already bounds this work. Keep the tighter locator limit during
  // application hydration and for ordered runs with explicit worker overrides.
  const throttle = mounts || (usesLocators && !independent);
  return { pages, measure: throttle ? edits : pages };
}

/** Start cold. Increase admission only on consecutive acknowledgements with
 * headroom. A slow load immediately closes additional slots for queued work.
 * A timeout or an over-budget load is never retried or removed from the report. */
export function browserQueues(policy: BrowserPolicy & { loadLimit?: number }) {
  const { cpu, mounts, independent, usesLocators, loadLimit } = policy;
  const { pages, measure } = browserLimits(policy);
  let capacity = 1;
  let cheap = 0;
  // Only independent pages with native selectors may graduate to the
  // lightweight pool. Ordered lanes can revisit warm documents and so
  // their acknowledgements do not predict cold hydration cost.
  const light = mounts && independent && !usesLocators;
  const expanded = () => light && capacity >= 3;
  const pool = browserLimits({ ...policy, mounts: false });
  const ceiling = light ? Math.min(6, Math.floor(cpu / 3)) : Math.min(4, Math.floor(cpu / 4));
  // Each admitted edit creates a context before it can navigate. Extra
  // renderers compete with startup even with just one navigation in flight.
  // Keep the measurement slots busy but only pre-open more tabs on cheap loads.
  // A batch of moderate cold starts can sustain a prepared tab behind each
  // of two staggered loads without admitting a third hydration.
  let steady = 0;
  const activePages = () => {
    if (expanded()) return pool.pages;
    if (mounts && independent && capacity < 3 && steady < measure) return measure;
    return pages;
  };
  // Serial navigation alone cannot reserve CPU for a heavy mount. Tabs
  // already measuring or running actions compete with SQLite and rendering.
  // Restrict new admissions only. Never cancel or repeat a measurement.
  let editLimit = Infinity;
  let recovered = 0;
  const schedule = browserQueue(() => Math.min(activePages(), editLimit));
  // Keep clean locator pages conservative until consecutive cold loads
  // demonstrate headroom. Without a load budget, retain the normal pool.
  const baseline = mounts ? browserQueue(() => {
    if (expanded()) return pool.pages;
    return Math.min(pages, usesLocators && loadLimit !== undefined && capacity < 3 ? 2 : 4);
  }) : schedule;
  const navigate = browserQueue(mounts ? () => capacity : Math.max(1, Math.floor(cpu / 3)));
  const nextTab = browserQueue(1);
  // An ordered edit may follow a clean run of isolated jobs. Give these
  // edits at most one of the shared navigation slots, even after growth.
  const ordered = browserQueue(1);
  const orderedEdit = mounts ? <T>(work: () => Promise<T>) => ordered(() => navigate(work)) : navigate;
  const driver = {
    ...(mounts && !light && { startDocument: browserQueue(1) }),
    interact: browserQueue(() => Math.min(activePages(), Math.max(2, Math.floor(cpu / 2)))),
    measure: browserQueue(() => expanded() ? pool.measure : measure),
  };
  const observe = (ms: number, cold: boolean) => {
    if (!mounts || loadLimit === undefined) return;
    if (!independent) {
      // Ordered contexts still hydrate one at a time. Only a new context
      // can establish headroom for another page, never an in-page reset.
      if (ms >= loadLimit * 0.6) {
        editLimit = 3;
        recovered = 0;
      } else if (cold && editLimit < pages && ++recovered >= 4) {
        editLimit++;
        recovered = 0;
      }
      return;
    }
    if (ms >= loadLimit * 0.6) steady = 0;
    else if (cold && capacity === 2 && usesLocators) steady++;
    if (ms >= loadLimit * 0.86) {
      recovered = 0;
      editLimit = Math.min(editLimit, ms >= loadLimit * 0.92 ? 3 : 4);
    } else if (ms >= loadLimit * 0.6 && editLimit >= measure) {
      recovered = 0;
    } else if (cold && editLimit < pages && ++recovered >= 4) {
      // Admit only one additional context at a time after a slowdown.
      editLimit++;
      recovered = 0;
    }
    // On heavy fixtures document transfers are already serialized. Avoid
    // reducing both pools at once for an isolated slow acknowledgement:
    // narrow navigation first, then restrict tabs if pressure persists.
    const threshold = capacity > 1 ? 0.38 : 0.78;
    if (ms >= loadLimit * threshold) {
      cheap = 0;
      if (ms >= loadLimit * 0.8) capacity = 1;
      else if (ms >= loadLimit * 0.6) capacity = Math.min(2, capacity);
    } else if (cold && ++cheap >= 3) {
      capacity = Math.min(capacity + 1, Math.max(1, ceiling));
      cheap = 0;
    }
  };
  return {
    schedule, baseline,
    forPage(mode: "clean" | "isolated-edit" | "ordered-edit") {
      // Never use an ordered lane to grow a pool of independent navigations.
      // In an all-ordered run its first load can restore tab capacity only.
      let cold = !independent || mode !== "ordered-edit";
      return {
        ...driver,
        navigate: mode === "ordered-edit" ? orderedEdit : navigate,
        observeLoad(ms: number) {
          observe(ms, cold);
          cold = false;
        },
        // During heavy hydration only one edit tab can start at a time.
        provision: <T>(create: () => Promise<T>) => mounts && !expanded() ? (mode === "clean" ? navigate : nextTab)(create) : create(),
      };
    },
  };
}
